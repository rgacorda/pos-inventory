import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, EntityManager, Repository } from 'typeorm';
import { InventoryShortage } from '../../entities/inventory-shortage.entity';
import { InventoryVarianceCount } from '../../entities/inventory-variance-count.entity';
import type { ProductEntity } from '../../entities/product.entity';
import { requireOrganizationId } from '../../common/organization-scope';
import {
  baselineCorrection,
  countTime,
  lockProduct,
  settleShortagesByCount,
  shortageActivity,
  StockActor,
} from '../../common/sale-stock';
import { adjustTrackedStock } from '../../common/stock-quantity';
import {
  ListShortagesDto,
  ResolveShortageDto,
} from './dto/inventory-shortage.dto';

type RequestUser = StockActor & {
  organizationId?: string | null;
  role?: string;
};

@Injectable()
export class InventoryShortagesService {
  constructor(
    @InjectRepository(InventoryShortage)
    private readonly shortages: Repository<InventoryShortage>,
  ) {}

  async list(filters: ListShortagesDto, user: RequestUser) {
    const organizationId = requireOrganizationId(user);
    const page = filters.page ?? 1;
    const limit = filters.limit ?? 20;

    const query = this.shortages
      .createQueryBuilder('shortage')
      .where('shortage.organizationId = :organizationId', { organizationId });
    if (filters.status) {
      query.andWhere('shortage.status = :status', { status: filters.status });
    }
    if (filters.cashierId) {
      query.andWhere('shortage.cashierId = :cashierId', {
        cashierId: filters.cashierId,
      });
    }
    if (filters.startDate) {
      query.andWhere('shortage.soldAt >= :start', {
        start: new Date(filters.startDate),
      });
    }
    if (filters.endDate) {
      query.andWhere('shortage.soldAt <= :end', {
        end: new Date(filters.endDate),
      });
    }
    const search = filters.search?.trim();
    if (search) {
      const term = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
      query.andWhere(
        new Brackets((where) =>
          where
            .where('shortage.productName ILIKE :term', { term })
            .orWhere('shortage.sku ILIKE :term', { term })
            .orWhere('shortage.barcode ILIKE :term', { term })
            .orWhere('shortage.orderNumber ILIKE :term', { term }),
        ),
      );
    }

    const [totals, data, cashiers] = await Promise.all([
      query
        .clone()
        .select('COUNT(*)::int', 'records')
        .addSelect(
          'COALESCE(SUM(shortage.shortageQuantity), 0)::int',
          'shortageUnits',
        )
        .addSelect('COALESCE(SUM(shortage.openQuantity), 0)::int', 'openUnits')
        .getRawOne<{
          records: number;
          shortageUnits: number;
          openUnits: number;
        }>(),
      query
        .clone()
        .orderBy('shortage.soldAt', 'DESC')
        .addOrderBy('shortage.id', 'ASC')
        .skip((page - 1) * limit)
        .take(limit)
        .getMany(),
      this.shortages
        .createQueryBuilder('shortage')
        .select('shortage.cashierId', 'id')
        .addSelect('MAX(shortage.cashierName)', 'name')
        .where('shortage.organizationId = :organizationId', { organizationId })
        .andWhere('shortage.cashierId IS NOT NULL')
        .groupBy('shortage.cashierId')
        .orderBy('name', 'ASC')
        .getRawMany<{ id: string; name: string | null }>(),
    ]);

    return {
      data,
      page,
      limit,
      total: totals?.records ?? 0,
      shortageUnits: totals?.shortageUnits ?? 0,
      openUnits: totals?.openUnits ?? 0,
      cashiers,
    };
  }

  async pendingCount(user: RequestUser) {
    const count = await this.shortages.count({
      where: { organizationId: requireOrganizationId(user), status: 'PENDING' },
    });
    return { count };
  }

  acknowledge(id: string, note: string | undefined, user: RequestUser) {
    return this.change(id, user, (shortage) => {
      if (shortage.status !== 'PENDING') {
        throw new BadRequestException(
          'Only a pending shortage can be acknowledged',
        );
      }
      shortage.status = 'ACKNOWLEDGED';
      return shortageActivity(user, 'Acknowledged', note);
    });
  }

  addNote(id: string, note: string, user: RequestUser) {
    if (!note.trim()) throw new BadRequestException('Enter a note');
    return this.change(id, user, () => shortageActivity(user, 'Note', note));
  }

  dismiss(id: string, note: string | undefined, user: RequestUser) {
    return this.change(id, user, async (shortage, manager) => {
      this.assertOpen(shortage);
      // A waiting count takes these units off when it is applied. Dismissing
      // them first would leave stock that much too high.
      if (shortage.openQuantity > 0) {
        await this.assertNoWaitingCount(manager, shortage);
      }
      shortage.status = 'DISMISSED';
      shortage.openQuantity = 0;
      return shortageActivity(user, 'Dismissed', note);
    });
  }

  /**
   * Resolving alone never changes stock. `deductStock` is the reviewer
   * saying the short units came out of stock recorded later, such as a
   * delivery entered after the sale. An admin can also enter what is on the
   * shelf, and stock is corrected to that.
   */
  resolve(id: string, dto: ResolveShortageDto, user: RequestUser) {
    const counting = dto.countedQuantity != null;
    if (counting && user.role !== 'ADMIN') {
      throw new ForbiddenException('Only an admin can enter a stock count');
    }
    return this.change(id, user, async (shortage, manager, product) => {
      this.assertOpen(shortage);
      const units = shortage.openQuantity;
      if (units > 0 || counting) {
        await this.assertNoWaitingCount(manager, shortage);
      }
      if (dto.deductStock) {
        if (units === 0) {
          throw new BadRequestException(
            'These units are already accounted for, so there is nothing to deduct',
          );
        }
      }
      if (counting) {
        return this.applyCount(manager, shortage, product, dto, user);
      }
      if (dto.deductStock) {
        const moved = await adjustTrackedStock(
          manager,
          shortage.productId,
          -units,
          shortage.organizationId,
        );
        if (moved === 0) {
          throw new BadRequestException(
            'This product no longer tracks stock. Resolve it without deducting.',
          );
        }
      }
      shortage.status = 'RESOLVED';
      shortage.resolution = dto.deductStock ? 'DEDUCTED' : 'VERIFIED';
      shortage.openQuantity = 0;
      return shortageActivity(
        user,
        dto.deductStock
          ? `Resolved and deducted ${units} from stock`
          : 'Resolved',
        dto.note,
      );
    });
  }

  /**
   * Corrects stock to what an admin counted. Sales and deliveries since the
   * screen read the stock are kept. It is recorded like any other count, so
   * a sale made before it but uploaded later is not taken off again.
   *
   * With `deductStock` the units of this sale come off the counted number,
   * for a count that was made before the sale.
   */
  private async applyCount(
    manager: EntityManager,
    shortage: InventoryShortage,
    product: ProductEntity | null,
    dto: ResolveShortageDto,
    user: RequestUser,
  ) {
    if (!product || product.deletedAt || product.infiniteStock) {
      throw new BadRequestException(
        'This product no longer tracks stock. Resolve it without a count.',
      );
    }
    const typed = dto.countedQuantity!;
    const units = dto.deductStock ? shortage.openQuantity : 0;
    const counted = typed - units;
    if (counted < 0) {
      throw new BadRequestException(
        `You counted ${typed}, so ${units} cannot be deducted from it`,
      );
    }
    const [{ now }] = await manager.query(`SELECT clock_timestamp() AS now`);
    const countedAt = countTime(now, dto);

    shortage.status = 'RESOLVED';
    shortage.resolution = dto.deductStock ? 'DEDUCTED' : 'COUNTED';
    shortage.openQuantity = 0;
    await manager.save(shortage);

    // What is on the shelf now covers every earlier shortage of the product.
    // A count from before this sale does not, so the others stay open.
    const shortSinceCount = dto.deductStock
      ? 0
      : await settleShortagesByCount(
          manager,
          shortage.organizationId,
          product.id,
          countedAt,
          user,
        );
    const systemQuantity =
      dto.systemQuantity! +
      (dto.deductStock
        ? 0
        : await baselineCorrection(
            manager,
            shortage.organizationId,
            product.id,
            countedAt,
          ));
    const before = product.stockQuantity;
    const after = before + counted - systemQuantity - shortSinceCount;
    if (after < 0) {
      throw new BadRequestException(
        `More ${product.name} was sold since you opened this. Count it again.`,
      );
    }
    await adjustTrackedStock(
      manager,
      product.id,
      after - before,
      shortage.organizationId,
    );
    const actorId = (user.id || user.userId)!;
    await manager.save(
      manager.create(InventoryVarianceCount, {
        organizationId: shortage.organizationId,
        productId: product.id,
        countedQuantity: counted,
        systemQuantity,
        countedAt,
        status: 'APPLIED',
        countedByUserId: actorId,
        appliedByUserId: actorId,
        appliedAt: new Date(),
      }),
    );
    return shortageActivity(
      user,
      `Resolved with a count of ${typed}${
        units > 0 ? `, less ${units} from this sale` : ''
      }: stock changed from ${before} to ${after}`,
      dto.note,
    );
  }

  private assertOpen(shortage: InventoryShortage) {
    if (shortage.status === 'RESOLVED' || shortage.status === 'DISMISSED') {
      throw new BadRequestException(
        `This shortage is already ${shortage.status.toLowerCase()}`,
      );
    }
  }

  private async assertNoWaitingCount(
    manager: EntityManager,
    shortage: InventoryShortage,
  ) {
    const waiting = await manager.exists(InventoryVarianceCount, {
      where: {
        organizationId: shortage.organizationId,
        productId: shortage.productId,
        status: 'PENDING',
      },
    });
    if (waiting) {
      throw new BadRequestException(
        `${shortage.productName} has a saved count waiting in Variance Inventory. Apply or clear it first.`,
      );
    }
  }

  /** Locks the product, then the shortage: the order sales and voids use. */
  private async change(
    id: string,
    user: RequestUser,
    apply: (
      shortage: InventoryShortage,
      manager: EntityManager,
      product: ProductEntity | null,
    ) =>
      | ReturnType<typeof shortageActivity>
      | Promise<ReturnType<typeof shortageActivity>>,
  ) {
    const organizationId = requireOrganizationId(user);
    return this.shortages.manager.transaction(async (manager) => {
      const found = await manager.findOne(InventoryShortage, {
        where: { id, organizationId },
        select: { id: true, productId: true },
      });
      if (!found) throw new NotFoundException('Shortage not found');
      const product = await lockProduct(
        manager,
        found.productId,
        organizationId,
      );
      const shortage = await manager.findOne(InventoryShortage, {
        where: { id, organizationId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!shortage) throw new NotFoundException('Shortage not found');
      const entry = await apply(shortage, manager, product);
      shortage.activity = [...shortage.activity, entry];
      return manager.save(shortage);
    });
  }
}
