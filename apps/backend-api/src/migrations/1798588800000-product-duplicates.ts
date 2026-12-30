import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds the pairs of products an admin said are not duplicates. No product is
 * touched.
 */
export class ProductDuplicates1798588800000 implements MigrationInterface {
  name = 'ProductDuplicates1798588800000';

  async up(query: QueryRunner): Promise<void> {
    const [found] = await query.query(
      `SELECT to_regclass('products') AS products`,
    );
    // On an empty database `synchronize` creates every table.
    if (!found?.products) return;
    await query.query(`
      CREATE TABLE IF NOT EXISTS "product_duplicate_dismissals" (
        "productId" uuid NOT NULL,
        "otherProductId" uuid NOT NULL,
        "organizationId" uuid NOT NULL,
        "dismissedByUserId" uuid,
        "dismissedByName" varchar NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_product_duplicate_dismissals" PRIMARY KEY ("productId", "otherProductId"),
        CONSTRAINT "FK_product_duplicate_dismissals_product" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_product_duplicate_dismissals_other" FOREIGN KEY ("otherProductId") REFERENCES "products"("id") ON DELETE CASCADE
      )
    `);
    await query.query(
      `CREATE INDEX IF NOT EXISTS "IDX_product_duplicate_dismissals_org" ON "product_duplicate_dismissals" ("organizationId")`,
    );
  }

  async down(query: QueryRunner): Promise<void> {
    await query.query(`DROP TABLE IF EXISTS "product_duplicate_dismissals"`);
  }
}
