import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, EntityManager, Repository } from 'typeorm';
import { InventoryShortage } from '../../entities/inventory-shortage.entity';
import { InventoryVarianceCount } from '../../entities/inventory-variance-count.entity';
import { requireOrganizationId } from '../../common/organization-scope';
import {
  lockProduct,
  shortageActivity,
  StockActor,
} from '../../common/sale-stock';
import { adjustTrackedStock } from '../../common/stock-quantity';
import {
  ListShortagesDto,
  ResolveShortageDto,
} from './dto/inventory-shortage.dto';

type RequestUser = StockActor & { organizationId?: string | null };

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
    return this.change(id, user, (shortage) => {
      this.assertOpen(shortage);
      shortage.status = 'DISMISSED';
      shortage.openQuantity = 0;
      return shortageActivity(user, 'Dismissed', note);
    });
  }

  /**
   * Resolving alone never changes stock. `deductStock` is the reviewer
   * saying the short units came out of stock recorded later, such as a
   * delivery entered after the sale.
   */
  resolve(id: string, dto: ResolveShortageDto, user: RequestUser) {
    return this.change(id, user, async (shortage, manager) => {
      this.assertOpen(shortage);
      const units = shortage.openQuantity;
      if (units > 0) {
        const pendingCount = await manager.exists(InventoryVarianceCount, {
          where: {
            organizationId: shortage.organizationId,
            productId: shortage.productId,
            status: 'PENDING',
          },
        });
        if (pendingCount) {
          throw new BadRequestException(
            `${shortage.productName} has a saved count waiting in Variance Inventory. Apply or clear it first.`,
          );
        }
      }
      if (dto.deductStock) {
        if (units === 0) {
          throw new BadRequestException(
            'These units are already accounted for, so there is nothing to deduct',
          );
        }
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

  private assertOpen(shortage: InventoryShortage) {
    if (shortage.status === 'RESOLVED' || shortage.status === 'DISMISSED') {
      throw new BadRequestException(
        `This shortage is already ${shortage.status.toLowerCase()}`,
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
      await lockProduct(manager, found.productId, organizationId);
      const shortage = await manager.findOne(InventoryShortage, {
        where: { id, organizationId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!shortage) throw new NotFoundException('Shortage not found');
      const entry = await apply(shortage, manager);
      shortage.activity = [...shortage.activity, entry];
      return manager.save(shortage);
    });
  }
}
