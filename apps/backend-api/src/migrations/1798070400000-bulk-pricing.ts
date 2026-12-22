import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds the bulk pricing rule of each product and the record of each bulk
 * adjustment. Every product starts as included. No price is touched.
 */
export class BulkPricing1798070400000 implements MigrationInterface {
  name = 'BulkPricing1798070400000';

  async up(query: QueryRunner): Promise<void> {
    const [found] = await query.query(
      `SELECT to_regclass('products') AS products`,
    );
    // On an empty database `synchronize` creates every table.
    if (!found?.products) return;
    await query.query(
      `ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "bulkPricing" varchar(10) NOT NULL DEFAULT 'INCLUDED'`,
    );
    await query.query(`
      CREATE TABLE IF NOT EXISTS "price_adjustments" (
        "id" uuid NOT NULL,
        "organizationId" uuid NOT NULL,
        "category" varchar,
        "type" varchar(20) NOT NULL,
        "value" numeric(10,2) NOT NULL,
        "formats" jsonb NOT NULL,
        "productCount" integer NOT NULL,
        "priceCount" integer NOT NULL,
        "overriddenProducts" jsonb NOT NULL DEFAULT '[]',
        "note" text,
        "changedByUserId" uuid,
        "changedByName" varchar NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_price_adjustments" PRIMARY KEY ("id")
      )
    `);
    await query.query(
      `CREATE INDEX IF NOT EXISTS "IDX_price_adjustments_org_created" ON "price_adjustments" ("organizationId", "createdAt")`,
    );
  }

  async down(query: QueryRunner): Promise<void> {
    await query.query(`DROP TABLE IF EXISTS "price_adjustments"`);
    await query.query(
      `ALTER TABLE "products" DROP COLUMN IF EXISTS "bulkPricing"`,
    );
  }
}
