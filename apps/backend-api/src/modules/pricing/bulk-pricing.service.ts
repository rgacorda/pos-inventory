import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  adjustmentError,
  adjustPrice,
  categoryKey,
  formatPricing,
  PriceFormat,
  priceFormatGroup,
  ProductSales,
} from '@pos/shared-utils';
import { EntityManager, Repository } from 'typeorm';
import { requireOrganizationId } from '../../common/organization-scope';
import {
  insertPriceChanges,
  priceChangeRows,
  pricingOf,
} from '../../common/price-history';
import {
  exchangedAtNaiveSql,
  FROZEN_RETURN_UNIT_COST_SQL,
} from '../../common/sale-cost';
import { StockActor } from '../../common/sale-stock';
import { SALE_STATUS_SQL } from '../../common/sale-status';
import { PriceAdjustmentEntity } from '../../entities/price-adjustment.entity';
import { ProductEntity } from '../../entities/product.entity';
import { ApplyAdjustmentDto, BulkProductDto } from './dto/bulk-pricing.dto';
import { priceEdit } from './price-edit';

type RequestUser = StockActor & { organizationId?: string | null };

/** Products named in a refusal. The rest are only counted. */
const NAMED = 5;

@Injectable()
export class BulkPricingService {
  constructor(
    @InjectRepository(ProductEntity)
    private readonly products: Repository<ProductEntity>,
  ) {}

  /**
   * Saves a confirmed preview, all of it or none. Every product is locked and
   * the new prices are worked out again, so anything that no longer matches
   * what was confirmed refuses the whole adjustment.
   */
  async apply(dto: ApplyAdjustmentDto, user: RequestUser) {
    const organizationId = requireOrganizationId(user);
    const invalid = adjustmentError(dto);
    if (invalid) throw new BadRequestException(invalid);
    const ids = dto.products.map((item) => item.productId);
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException('Each product can only be listed once');
    }

    return this.products.manager.transaction(async (manager) => {
      // In id order like every sale, so the two cannot block each other.
      const locked = await manager
        .createQueryBuilder(ProductEntity, 'product')
        .setLock('pessimistic_write')
        .where('product.id = ANY(:ids)', { ids })
        .andWhere('product.organizationId = :organizationId', {
          organizationId,
        })
        .orderBy('product.id', 'ASC')
        .getMany();

      // Checked under the lock: a repeat of the same confirmation waits for
      // the first one and then finds it here.
      const saved = await manager.findOneBy(PriceAdjustmentEntity, {
        id: dto.id,
        organizationId,
      });
      if (saved) return this.summary(saved);

      const byId = new Map(locked.map((product) => [product.id, product]));
      const problems: string[] = [];
      for (const item of dto.products) {
        const product = byId.get(item.productId);
        const problem = this.problem(dto, item, product);
        if (problem) {
          problems.push(`${product?.name ?? 'A product'} (${problem})`);
        }
      }
      if (problems.length > 0) {
        const more = problems.length - NAMED;
        throw new ConflictException(
          `No prices were changed, because these no longer match the preview: ${problems
            .slice(0, NAMED)
            .join(', ')}${more > 0 ? `, and ${more} more` : ''}. Check the new preview and confirm again.`,
        );
      }

      const changes: ReturnType<typeof priceChangeRows> = [];
      for (const item of dto.products) {
        const product = byId.get(item.productId)!;
        const before = pricingOf(product);
        const { patch } = priceEdit(
          product,
          new Map<PriceFormat, number>(
            item.prices.map((price) => [price.format, price.newPrice]),
          ),
        );
        Object.assign(product, patch);
        changes.push(
          ...priceChangeRows(before, product, {
            method: 'BULK',
            batchId: dto.id,
            actor: user,
            note: dto.note,
          }),
        );
      }

      const adjustment = manager.create(PriceAdjustmentEntity, {
        id: dto.id,
        organizationId,
        category: dto.category.trim() || null,
        type: dto.type,
        value: dto.value,
        formats: dto.formats,
        productCount: locked.length,
        priceCount: changes.length,
        overriddenProducts: dto.products
          .map((item) => byId.get(item.productId)!)
          .filter((product) => product.bulkPricing === 'EXCLUDED')
          .map(({ id, name }) => ({ id, name })),
        note: dto.note?.trim() || null,
        changedByUserId: user.id || user.userId || null,
        changedByName: user.name || user.email || 'Unknown user',
      });
      await manager.insert(PriceAdjustmentEntity, adjustment);
      await insertPriceChanges(manager, changes);
      await this.writePrices(manager, locked);
      return this.summary(adjustment);
    });
  }

  /** Why a product cannot be saved as confirmed, or null when it can. */
  private problem(
    dto: ApplyAdjustmentDto,
    item: BulkProductDto,
    product: ProductEntity | undefined,
  ): string | null {
    if (!product || product.deletedAt) return 'no longer available';
    if (product.bulkPricing === 'PROTECTED') return 'price is protected';
    if (product.bulkPricing === 'EXCLUDED' && !item.overrideExclusion) {
      return 'excluded from bulk changes';
    }
    if (categoryKey(product.category) !== categoryKey(dto.category)) {
      return 'moved to another category';
    }
    for (const price of item.prices) {
      const current = formatPricing(product, price.format);
      if (!current || !dto.formats.includes(priceFormatGroup(price.format))) {
        return 'selling format changed';
      }
      if (current.price !== price.expectedPrice) return 'price changed';
      if (current.cost !== price.expectedCost) return 'cost changed';
      const next = adjustPrice(current, dto);
      if (next.outcome === 'BELOW_COST') return 'would be below cost';
      if (next.outcome !== 'CHANGE' || next.price !== price.newPrice) {
        return 'new price is different';
      }
    }
    return null;
  }

  /**
   * One statement for all products, so sales wait for as short as possible.
   * Only prices and markups are listed: stock and cost cannot be touched.
   */
  private async writePrices(manager: EntityManager, products: ProductEntity[]) {
    await manager.query(
      `UPDATE "products" p
       SET "price" = c."price",
           "markupPercentage" = c."markupPercentage",
           "markupFixed" = c."markupFixed",
           "packPrice" = c."packPrice",
           "packMarkupPercentage" = c."packMarkupPercentage",
           "packMarkupFixed" = c."packMarkupFixed",
           "halfPackPrice" = c."halfPackPrice",
           "halfPackMarkupPercentage" = c."halfPackMarkupPercentage",
           "halfPackMarkupFixed" = c."halfPackMarkupFixed",
           "bundles" = c."bundles",
           -- Not now(): that is when the transaction began, and a register
           -- may have downloaded the catalog since then.
           "updatedAt" = clock_timestamp()
       FROM jsonb_to_recordset($1::jsonb) AS c(
         "id" uuid,
         "price" numeric, "markupPercentage" numeric, "markupFixed" numeric,
         "packPrice" numeric, "packMarkupPercentage" numeric, "packMarkupFixed" numeric,
         "halfPackPrice" numeric, "halfPackMarkupPercentage" numeric, "halfPackMarkupFixed" numeric,
         "bundles" jsonb
       )
       WHERE p."id" = c."id"`,
      [
        JSON.stringify(
          products.map((product) => ({
            id: product.id,
            price: product.price,
            markupPercentage: product.markupPercentage,
            markupFixed: product.markupFixed,
            packPrice: product.packPrice,
            packMarkupPercentage: product.packMarkupPercentage,
            packMarkupFixed: product.packMarkupFixed,
            halfPackPrice: product.halfPackPrice,
            halfPackMarkupPercentage: product.halfPackMarkupPercentage,
            halfPackMarkupFixed: product.halfPackMarkupFixed,
            bundles: product.bundles,
          })),
        ),
      ],
    );
  }

  private summary({ id, productCount, priceCount }: PriceAdjustmentEntity) {
    return { id, productCount, priceCount };
  }

  /**
   * What each product sold for and cost over the last days, less exchanged
   * items. Uses the prices and costs saved on the sales. Lines without a
   * saved cost are kept apart: counting them would make the margin look
   * higher than it is. Order-wide credits and points are not split by product.
   */
  async sales(days: number, user: RequestUser): Promise<ProductSales[]> {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const quantity = `(CASE WHEN elem->>'quantity' ~ '^[0-9]+(\\.[0-9]+)?$'
      THEN (elem->>'quantity')::numeric ELSE 0 END)`;
    const rows: Array<Record<string, string>> = await this.products.query(
      `WITH period AS (
         SELECT (now() AT TIME ZONE $2) - make_interval(days => $3) AS start
       ), lines AS (
         SELECT i."productId" AS id,
                i."subtotal" AS revenue,
                i."quantity" * i."unitCost" AS cost
         FROM "order_items" i
         JOIN "orders" o ON o."id" = i."orderId"
         WHERE o."organizationId" = $1
           AND o."status"::text IN (${SALE_STATUS_SQL})
           AND COALESCE(o."completedAt", o."createdAt") >= (SELECT start FROM period)
         UNION ALL
         SELECT elem->>'productId',
                -${quantity} * COALESCE(original.price, 0),
                CASE WHEN original.costed
                  THEN -${quantity} * ${FROZEN_RETURN_UNIT_COST_SQL} END
         FROM "orders" o
         CROSS JOIN LATERAL jsonb_array_elements(COALESCE(o."returnedItems", '[]'::jsonb)) AS elem
         CROSS JOIN LATERAL (
           SELECT SUM(i."subtotal") / NULLIF(SUM(i."quantity"), 0) AS price,
                  COALESCE(BOOL_AND(i."unitCost" IS NOT NULL), false) AS costed
           FROM "order_items" i
           WHERE i."orderId" = o."id" AND i."productId" = elem->>'productId'
         ) AS original
         WHERE o."organizationId" = $1
           AND o."status"::text <> 'VOID'
           AND ${exchangedAtNaiveSql('$2')} >= (SELECT start FROM period)
       )
       SELECT id AS "productId",
              COALESCE(SUM(revenue) FILTER (WHERE cost IS NOT NULL), 0) AS revenue,
              COALESCE(SUM(cost), 0) AS cost,
              COALESCE(SUM(revenue) FILTER (WHERE cost IS NULL), 0) AS "uncostedRevenue"
       FROM lines
       WHERE id <> '' AND id NOT LIKE 'manual-%'
       GROUP BY id`,
      [requireOrganizationId(user), zone, days],
    );
    return rows.map((row) => ({
      productId: row.productId,
      revenue: Number(row.revenue),
      cost: Number(row.cost),
      uncostedRevenue: Number(row.uncostedRevenue),
    }));
  }
}
