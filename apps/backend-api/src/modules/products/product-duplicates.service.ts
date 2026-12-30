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
    const [products, dismissals] = await Promise.all([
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
        .getMany(),
      this.dismissals.find({
        where: { organizationId },
        order: { createdAt: 'DESC' },
      }),
    ]);

    const groups = findDuplicates(
      products,
      new Set(
        dismissals.map((pair) => pairKey(pair.productId, pair.otherProductId)),
      ),
    );
    const lastSold = await this.lastSold(
      organizationId,
      groups.flatMap((group) => group.products.map(({ id }) => id)),
    );
    const byId = new Map(products.map((product) => [product.id, product]));
    return {
      groups: groups.map((group) => ({
        reasons: group.reasons,
        products: group.products.map((product) => ({
          ...product,
          lastSoldAt: lastSold.get(product.id) ?? null,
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
    await this.dismissals.query(
      `INSERT INTO "product_duplicate_dismissals"
         ("productId", "otherProductId", "organizationId", "dismissedByUserId", "dismissedByName")
       SELECT a."id", b."id", $1, $4, $5
       FROM "products" a
       JOIN "products" b ON a."id" < b."id"
       WHERE a."organizationId" = $1
         AND b."organizationId" = $1
         AND a."id" = ANY($2::uuid[])
         AND b."id" = ANY($2::uuid[])
         AND ($3::uuid IS NULL OR $3::uuid IN (a."id", b."id"))
       ON CONFLICT DO NOTHING`,
      [
        requireOrganizationId(user),
        dto.productIds,
        dto.productId ?? null,
        user.id || user.userId || null,
        user.name || user.email || 'Unknown user',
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
}
