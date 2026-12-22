import { MigrationInterface, QueryRunner } from 'typeorm';

/** Adds the price history. Product prices are not touched. */
export class PriceChanges1797984000000 implements MigrationInterface {
  name = 'PriceChanges1797984000000';

  async up(query: QueryRunner): Promise<void> {
    const [found] = await query.query(
      `SELECT to_regclass('products') AS products`,
    );
    // On an empty database `synchronize` creates every table.
    if (!found?.products) return;
    await query.query(`
      CREATE TABLE IF NOT EXISTS "price_changes" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organizationId" uuid NOT NULL,
        "productId" uuid NOT NULL,
        "productName" varchar NOT NULL,
        "sku" varchar,
        "category" varchar,
        "format" varchar(10) NOT NULL,
        "previousQuantity" integer NOT NULL,
        "newQuantity" integer NOT NULL,
        "previousPrice" numeric(10,2),
        "newPrice" numeric(10,2),
        "previousCost" numeric(14,2),
        "newCost" numeric(14,2),
        "method" varchar(20) NOT NULL,
        "note" text,
        "batchId" uuid NOT NULL,
        "deliveryId" uuid,
        "restoredFromId" uuid,
        "changedByUserId" uuid,
        "changedByName" varchar NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_price_changes" PRIMARY KEY ("id")
      )
    `);
    await query.query(
      `CREATE INDEX IF NOT EXISTS "IDX_price_changes_org_created" ON "price_changes" ("organizationId", "createdAt")`,
    );
    await query.query(
      `CREATE INDEX IF NOT EXISTS "IDX_price_changes_product_created" ON "price_changes" ("productId", "createdAt")`,
    );
    await query.query(
      `CREATE INDEX IF NOT EXISTS "IDX_price_changes_batch" ON "price_changes" ("batchId")`,
    );
  }

  async down(query: QueryRunner): Promise<void> {
    await query.query(`DROP TABLE IF EXISTS "price_changes"`);
  }
}
