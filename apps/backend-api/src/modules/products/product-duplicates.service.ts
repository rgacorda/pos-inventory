import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { requireOrganizationId } from '../../common/organization-scope';
import { SALE_STATUS_SQL } from '../../common/sale-status';
import { StockActor } from '../../common/sale-stock';
import { ProductDuplicateDismissal } from '../../entities/product-duplicate-dismissal.entity';
import { ProductEntity } from '../../entities/product.entity';
import { DuplicateProductsDto } from './dto/product-duplicates.dto';
import { findDuplicates, pairKey } from './product-duplicates';

export interface LastDelivery {
  at: Date;
  isFree: boolean;
  /** Null for free goods, and when no cost was saved. */
  unitCost: number | null;
}

type RequestUser = StockActor & { organizationId?: string | null };

@Injectable()
export class ProductDuplicatesService {
  constructor(
    @InjectRepository(ProductEntity)
    private readonly products: Repository<ProductEntity>,
    @InjectRepository(ProductDuplicateDismissal)
    private readonly dismissals: Repository<ProductDuplicateDismissal>,
  ) {}

  /**
   * Products that look like the same one, and the pairs marked as different.
   * Worked out from the catalog every time, so a rename, a new product, or an
   * archived one shows at once.
   */
  async find(user: RequestUser) {
    const organizationId = requireOrganizationId(user);
    const [products, pairs] = await Promise.all([
      this.products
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
          'product.stockQuantity',
          'product.infiniteStock',
          'product.createdAt',
          'supplier.id',
          'supplier.name',
        ])
        .where('product.organizationId = :organizationId', { organizationId })
        .andWhere('product.deletedAt IS NULL')
        // A promo is often a second, temporary entry of a regular product.
        .andWhere('product.isPromo = false')
        .getMany(),
      this.dismissals.find({
        where: { organizationId },
        order: { createdAt: 'DESC' },
      }),
    ]);

    const kept = pairs.filter((pair) => pair.keepTogether);
    const dismissals = pairs.filter((pair) => !pair.keepTogether);
    const groups = findDuplicates(
      products,
      new Set(
        dismissals.map((pair) => pairKey(pair.productId, pair.otherProductId)),
      ),
      kept.map((pair) => [pair.productId, pair.otherProductId]),
    );
    const ids = groups.flatMap((group) => group.products.map(({ id }) => id));
    const [lastSold, lastDelivery] = await Promise.all([
      this.lastSold(organizationId, ids),
      this.lastDelivery(organizationId, ids),
    ]);
    const byId = new Map(products.map((product) => [product.id, product]));
    return {
      groups: groups.map((group) => ({
        reasons: group.reasons,
        products: group.products.map((product) => ({
          ...product,
          lastSoldAt: lastSold.get(product.id) ?? null,
          lastDelivery: lastDelivery.get(product.id) ?? null,
        })),
      })),
      // Pairs with an archived product come back when it is restored.
      different: dismissals.flatMap((pair) => {
        const both = [pair.productId, pair.otherProductId].flatMap((id) => {
          const product = byId.get(id);
          return product ? [{ id, name: product.name, sku: product.sku }] : [];
        });
        return both.length === 2
          ? [
              {
                products: both,
                markedByName: pair.dismissedByName,
                markedAt: pair.createdAt,
              },
            ]
          : [];
      }),
    };
  }

  /** Marks products as different from each other. Repeating it is harmless. */
  async markDifferent(dto: DuplicateProductsDto, user: RequestUser) {
    await this.savePairs(dto, user, false);
  }

  /**
   * Keeps a group listed while somebody works through it, although archiving
   * or editing one of them may leave the others with nothing in common. Pairs
   * already marked as different stay that way.
   */
  async keepTogether(dto: DuplicateProductsDto, user: RequestUser) {
    await this.savePairs(dto, user, true);
  }

  private async savePairs(
    dto: DuplicateProductsDto,
    user: RequestUser,
    keepTogether: boolean,
  ) {
    await this.dismissals.query(
      `INSERT INTO "product_duplicate_dismissals" AS pair
         ("productId", "otherProductId", "organizationId", "dismissedByUserId", "dismissedByName", "keepTogether")
       SELECT a."id", b."id", $1, $4, $5, $6::boolean
       FROM "products" a
       JOIN "products" b ON a."id" < b."id"
       WHERE a."organizationId" = $1
         AND b."organizationId" = $1
         AND a."id" = ANY($2::uuid[])
         AND b."id" = ANY($2::uuid[])
         AND ($3::uuid IS NULL OR $3::uuid IN (a."id", b."id"))
       ON CONFLICT ("productId", "otherProductId") DO UPDATE
         SET "keepTogether" = false,
             "dismissedByUserId" = EXCLUDED."dismissedByUserId",
             "dismissedByName" = EXCLUDED."dismissedByName",
             "createdAt" = now()
         WHERE pair."keepTogether" AND NOT EXCLUDED."keepTogether"`,
      [
        requireOrganizationId(user),
        dto.productIds,
        dto.productId ?? null,
        user.id || user.userId || null,
        user.name || user.email || 'Unknown user',
        keepTogether,
      ],
    );
  }

  /** Forgets that these products are different, so they are compared again. */
  async compareAgain(dto: DuplicateProductsDto, user: RequestUser) {
    await this.dismissals.query(
      `DELETE FROM "product_duplicate_dismissals"
       WHERE "organizationId" = $1
         AND "productId" = ANY($2::uuid[])
         AND "otherProductId" = ANY($2::uuid[])`,
      [requireOrganizationId(user), dto.productIds],
    );
  }

  /** Helps to pick the one to keep. */
  private async lastSold(organizationId: string, productIds: string[]) {
    if (productIds.length === 0) return new Map<string, Date>();
    const rows: Array<{ id: string; at: Date }> = await this.products.query(
      `SELECT i."productId" AS id,
              MAX(COALESCE(o."completedAt", o."createdAt")) AS at
       FROM "order_items" i
       INNER JOIN "orders" o ON o."id" = i."orderId"
       WHERE o."organizationId" = $1
         AND o."status"::text IN (${SALE_STATUS_SQL})
         AND i."productId" = ANY($2::varchar[])
       GROUP BY 1`,
      [organizationId, productIds],
    );
    return new Map(rows.map((row) => [row.id, row.at]));
  }

  /**
   * The last time each product was received, and what one piece cost then. Free
   * goods say nothing about the cost, so they only count when the product was
   * never paid for. With two lines in one delivery the last one sets the cost.
   */
  private async lastDelivery(organizationId: string, productIds: string[]) {
    if (productIds.length === 0) return new Map<string, LastDelivery>();
    const rows: Array<{
      id: string;
      at: Date;
      isFree: boolean;
      unitCost: string | null;
    }> = await this.products.query(
      `SELECT DISTINCT ON (line->>'productId')
              line->>'productId' AS id,
              d."deliveryDate" AS at,
              COALESCE(line->>'isFree', 'false') = 'true' AS "isFree",
              CASE WHEN jsonb_typeof(line->'unitCost') = 'number'
                   THEN line->>'unitCost' END AS "unitCost"
       FROM "inventory_deliveries" d
       CROSS JOIN LATERAL jsonb_array_elements(COALESCE(d."items", '[]'::jsonb))
         WITH ORDINALITY AS entry(line, place)
       WHERE d."organizationId" = $1
         AND d."status" = 'RECEIVED'
         AND d."deletedAt" IS NULL
         AND line->>'productId' = ANY($2::text[])
       ORDER BY 1, 3, d."deliveryDate" DESC, d."createdAt" DESC, place DESC`,
      [organizationId, productIds],
    );
    return new Map(
      rows.map(({ id, at, isFree, unitCost }): [string, LastDelivery] => [
        id,
        {
          at,
          isFree,
          unitCost: isFree || unitCost == null ? null : Number(unitCost),
        },
      ]),
    );
  }
}
