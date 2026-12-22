import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  adjustmentLabel,
  BulkPricingRule,
  DEFAULT_MARGIN_THRESHOLDS,
  formatPricing,
  FormatPricing,
  grossMargin,
  MarginThresholds,
  PriceFormat,
  pricingUnitCost,
} from '@pos/shared-utils';
import { Brackets, EntityManager, In, Repository } from 'typeorm';
import { requireOrganizationId } from '../../common/organization-scope';
import { pricingOf, recordPriceChanges } from '../../common/price-history';
import { lockProduct, StockActor } from '../../common/sale-stock';
import { OrganizationEntity } from '../../entities/organization.entity';
import { PriceAdjustmentEntity } from '../../entities/price-adjustment.entity';
import {
  PriceChange,
  PriceChangeMethod,
} from '../../entities/price-change.entity';
import { ProductEntity } from '../../entities/product.entity';
import {
  ChangePricesDto,
  ListPriceChangesDto,
  MarginThresholdsDto,
  RestorePriceDto,
} from './dto/pricing.dto';
import { formatLabel, peso, priceEdit } from './price-edit';

type RequestUser = StockActor & { organizationId?: string | null };

const RULE_LABELS: Record<BulkPricingRule, string> = {
  INCLUDED: 'Included',
  EXCLUDED: 'Excluded',
  PROTECTED: 'Price protected',
};

@Injectable()
export class PricingService {
  constructor(
    @InjectRepository(ProductEntity)
    private readonly productRows: Repository<ProductEntity>,
    @InjectRepository(PriceChange)
    private readonly priceChanges: Repository<PriceChange>,
    @InjectRepository(OrganizationEntity)
    private readonly organizations: Repository<OrganizationEntity>,
  ) {}

  /** Every product that is not archived, with only what pricing needs. */
  async products(user: RequestUser) {
    return this.productRows
      .createQueryBuilder('product')
      .leftJoin('product.supplier', 'supplier')
      .select([
        'product.id',
        'product.name',
        'product.sku',
        'product.barcode',
        'product.category',
        'product.status',
        'product.cost',
        'product.price',
        'product.packQuantity',
        'product.packPrice',
        'product.halfPackQuantity',
        'product.halfPackPrice',
        'product.bulkPricing',
        'supplier.id',
        'supplier.name',
      ])
      .where('product.organizationId = :organizationId', {
        organizationId: requireOrganizationId(user),
      })
      .andWhere('product.deletedAt IS NULL')
      .orderBy('product.name', 'ASC')
      .getMany();
  }

  async changePrices(id: string, dto: ChangePricesDto, user: RequestUser) {
    const formats = dto.changes.map((change) => change.format);
    if (new Set(formats).size !== formats.length) {
      throw new BadRequestException('Each price can only be changed once');
    }
    const organizationId = requireOrganizationId(user);
    return this.productRows.manager.transaction(async (manager) => {
      const product = await this.lockEditable(manager, id, organizationId);
      if (pricingUnitCost(Number(product.cost)) !== dto.expectedCost) {
        throw new ConflictException(
          `The cost of ${product.name} changed to ${peso(product.cost)} while you were editing. Check the new margin and save again.`,
        );
      }
      const prices = new Map<PriceFormat, number>();
      for (const change of dto.changes) {
        this.assertCurrentPrice(product, change.format, change.expectedPrice);
        prices.set(change.format, change.newPrice);
      }
      return this.applyPrices(manager, product, prices, user, {
        method: 'MANUAL',
        note: dto.note,
      });
    });
  }

  async restore(id: string, dto: RestorePriceDto, user: RequestUser) {
    const organizationId = requireOrganizationId(user);
    const change = await this.priceChanges.findOne({
      where: { id, organizationId },
    });
    if (!change) throw new NotFoundException('Price change not found');
    const previousPrice = Number(change.previousPrice);
    if (!previousPrice) {
      throw new BadRequestException('There was no price before this change');
    }
    return this.productRows.manager.transaction(async (manager) => {
      const product = await this.lockEditable(
        manager,
        change.productId,
        organizationId,
      );
      const current = this.assertCurrentPrice(
        product,
        change.format,
        dto.expectedPrice,
      );
      if (current.quantity !== change.previousQuantity) {
        throw new BadRequestException(
          `That price was for ${change.previousQuantity} pieces. The ${formatLabel(change.format)} now has ${current.quantity}, so it cannot be restored.`,
        );
      }
      return this.applyPrices(
        manager,
        product,
        new Map([[change.format, previousPrice]]),
        user,
        { method: 'RESTORE', note: dto.note, restoredFromId: change.id },
      );
    });
  }

  /**
   * Writes the new prices, the markup that belongs to them, and the history.
   * The caller holds the product lock. Cost is never written here.
   */
  private async applyPrices(
    manager: EntityManager,
    product: ProductEntity,
    prices: Map<PriceFormat, number>,
    user: RequestUser,
    details: {
      method: PriceChangeMethod;
      note?: string;
      restoredFromId?: string;
    },
  ) {
    const before = pricingOf(product);
    const { patch, edits } = priceEdit(product, prices);
    if (Object.keys(patch).length === 0) {
      throw new BadRequestException('That is already the current price');
    }

    const update = {
      ...patch,
      editHistory: this.withEdit(product, edits, user),
    };
    await manager.update(ProductEntity, { id: product.id }, update);
    Object.assign(product, update);
    await recordPriceChanges(manager, before, product, {
      ...details,
      actor: user,
    });
    return { id: product.id, ...pricingOf(product) };
  }

  private withEdit(
    product: ProductEntity,
    changes: Array<{ label: string; from: string; to: string }>,
    user: RequestUser,
  ) {
    return [
      ...(product.editHistory || []),
      {
        editedAt: new Date().toISOString(),
        editedByUserId: user.id || user.userId || null,
        editedByName: user.name || user.email || 'Unknown user',
        changes,
      },
    ];
  }

  /** Includes, excludes, or protects a product from bulk adjustments. */
  async setBulkRule(id: string, rule: BulkPricingRule, user: RequestUser) {
    const organizationId = requireOrganizationId(user);
    return this.productRows.manager.transaction(async (manager) => {
      const product = await this.lockEditable(manager, id, organizationId);
      if (product.bulkPricing !== rule) {
        await manager.update(
          ProductEntity,
          { id },
          {
            bulkPricing: rule,
            editHistory: this.withEdit(
              product,
              [
                {
                  label: 'Bulk price changes',
                  from: RULE_LABELS[product.bulkPricing],
                  to: RULE_LABELS[rule],
                },
              ],
              user,
            ),
          },
        );
      }
      return { id, bulkPricing: rule };
    });
  }

  private async lockEditable(
    manager: EntityManager,
    id: string,
    organizationId: string,
  ) {
    const product = await lockProduct(manager, id, organizationId);
    if (!product) throw new NotFoundException('Product not found');
    if (product.deletedAt) {
      throw new BadRequestException(
        'Archived products cannot be edited. Restore the product first.',
      );
    }
    return product;
  }

  private assertCurrentPrice(
    product: ProductEntity,
    format: PriceFormat,
    expected: number,
  ): FormatPricing {
    const current = formatPricing(product, format);
    if (!current) {
      throw new BadRequestException(
        `${product.name} is not sold by the ${formatLabel(format)}`,
      );
    }
    if (current.price !== expected) {
      throw new ConflictException(
        `The ${formatLabel(format)} price of ${product.name} was changed to ${peso(current.price)} by someone else. Check it and try again.`,
      );
    }
    return current;
  }

  async thresholds(user: RequestUser): Promise<MarginThresholds> {
    const organization = await this.organizations.findOne({
      where: { id: requireOrganizationId(user) },
    });
    return (
      organization?.settings?.marginThresholds ?? DEFAULT_MARGIN_THRESHOLDS
    );
  }

  async saveThresholds(dto: MarginThresholdsDto, user: RequestUser) {
    if (!(dto.critical < dto.low && dto.low < dto.good)) {
      throw new BadRequestException(
        'Critical must be lower than low, and low must be lower than good',
      );
    }
    const marginThresholds: MarginThresholds = {
      critical: dto.critical,
      low: dto.low,
      good: dto.good,
    };
    await this.organizations.manager.transaction(async (manager) => {
      const organization = await manager.findOne(OrganizationEntity, {
        where: { id: requireOrganizationId(user) },
        lock: { mode: 'pessimistic_write' },
      });
      if (!organization) throw new NotFoundException('Organization not found');
      organization.settings = {
        ...(organization.settings ?? {}),
        marginThresholds,
      };
      await manager.save(organization);
    });
    return marginThresholds;
  }

  async history(filters: ListPriceChangesDto, user: RequestUser) {
    const organizationId = requireOrganizationId(user);
    const page = filters.page ?? 1;
    const limit = filters.limit ?? 20;
    const query = this.priceChanges
      .createQueryBuilder('change')
      .where('change.organizationId = :organizationId', { organizationId });
    if (filters.productId) {
      query.andWhere('change.productId = :productId', {
        productId: filters.productId,
      });
    }
    if (filters.batchId) {
      query.andWhere('change.batchId = :batchId', { batchId: filters.batchId });
    }
    if (filters.method) {
      query.andWhere('change.method = :method', { method: filters.method });
    }
    if (filters.format) {
      query.andWhere('change.format = :format', { format: filters.format });
    }
    if (filters.startDate) {
      query.andWhere('change.createdAt >= :start', {
        start: new Date(filters.startDate),
      });
    }
    if (filters.endDate) {
      query.andWhere('change.createdAt <= :end', {
        end: new Date(filters.endDate),
      });
    }
    const search = filters.search?.trim();
    if (search) {
      const term = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
      query.andWhere(
        new Brackets((where) =>
          where
            .where('change.productName ILIKE :term', { term })
            .orWhere('change.sku ILIKE :term', { term })
            .orWhere('change.category ILIKE :term', { term })
            .orWhere('change.changedByName ILIKE :term', { term }),
        ),
      );
    }
    const [rows, total] = await query
      .orderBy('change.createdAt', 'DESC')
      .addOrderBy('change.id', 'ASC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    const products = rows.length
      ? await this.productRows.find({
          where: {
            organizationId,
            id: In([...new Set(rows.map((row) => row.productId))]),
          },
        })
      : [];
    const byId = new Map(products.map((product) => [product.id, product]));
    const bulkIds = rows
      .filter((row) => row.method === 'BULK')
      .map((row) => row.batchId);
    const adjustments = bulkIds.length
      ? await this.priceChanges.manager.findBy(PriceAdjustmentEntity, {
          organizationId,
          id: In([...new Set(bulkIds)]),
        })
      : [];
    const adjustmentById = new Map(adjustments.map((row) => [row.id, row]));
    return {
      data: rows.map((row) => {
        const product = byId.get(row.productId);
        const current =
          product && !product.deletedAt
            ? formatPricing(product, row.format)
            : null;
        const adjustment = adjustmentById.get(row.batchId);
        const money = (value: number | null) =>
          value == null ? null : Number(value);
        const previousPrice = money(row.previousPrice);
        const newPrice = money(row.newPrice);
        const previousCost = money(row.previousCost);
        const newCost = money(row.newCost);
        return {
          ...row,
          previousPrice,
          newPrice,
          previousCost,
          newCost,
          previousMargin: grossMargin(previousPrice ?? 0, previousCost),
          newMargin: grossMargin(newPrice ?? 0, newCost),
          adjustment: adjustment
            ? {
                label: adjustmentLabel({
                  type: adjustment.type,
                  value: Number(adjustment.value),
                }),
                category: adjustment.category,
                priceCount: adjustment.priceCount,
                overridden: adjustment.overriddenProducts.some(
                  (entry) => entry.id === row.productId,
                ),
              }
            : null,
          currentPrice: current?.price ?? null,
          currentCost: current?.cost ?? null,
          restorable:
            current != null &&
            previousPrice != null &&
            current.price !== previousPrice &&
            current.quantity === row.previousQuantity,
        };
      }),
      page,
      limit,
      total,
    };
  }
}
