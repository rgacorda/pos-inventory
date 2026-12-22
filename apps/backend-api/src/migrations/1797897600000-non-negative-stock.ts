import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Stock can no longer be negative, and shortages are recorded per sale.
 *
 * Quantities already below zero are set to 0. The old values are kept in
 * stock_negative_resets and are not sent to Review. Pending counts move by
 * the same amount, so applying one later gives the same result as before.
 *
 * Runs once at startup, before `synchronize`. On an empty database there is
 * nothing to change and `synchronize` creates the tables.
 */
export class NonNegativeStock1797897600000 implements MigrationInterface {
  name = 'NonNegativeStock1797897600000';

  async up(query: QueryRunner): Promise<void> {
    const [existing] = await query.query(
      `SELECT to_regclass('products') AS products,
              to_regclass('inventory_variance_counts') AS counts`,
    );
    if (!existing?.products) return;

    // No sale may change a quantity between the reset and the constraint.
    await query.query(`LOCK TABLE "products" IN SHARE ROW EXCLUSIVE MODE`);

    await query.query(`
      CREATE TABLE IF NOT EXISTS "stock_negative_resets" (
        "productId" uuid PRIMARY KEY,
        "organizationId" uuid NOT NULL,
        "sku" varchar,
        "name" varchar,
        "previousQuantity" integer NOT NULL,
        "resetAt" timestamp NOT NULL DEFAULT now()
      )
    `);
    await query.query(`
      INSERT INTO "stock_negative_resets"
        ("productId", "organizationId", "sku", "name", "previousQuantity")
      SELECT "id", "organizationId", "sku", "name", "stockQuantity"
      FROM "products"
      WHERE "stockQuantity" < 0
      ON CONFLICT ("productId") DO NOTHING
    `);
    if (existing.counts) {
      await query.query(`
        UPDATE "inventory_variance_counts" c
        SET "systemQuantity" = c."systemQuantity" - p."stockQuantity"
        FROM "products" p
        WHERE p."id" = c."productId"
          AND p."stockQuantity" < 0
          AND c."status" = 'PENDING'
      `);
    }
    // updatedAt moves so registers download the new quantity.
    await query.query(`
      UPDATE "products"
      SET "stockQuantity" = 0, "updatedAt" = now()
      WHERE "stockQuantity" < 0
    `);
    await query.query(`
      ALTER TABLE "products"
      ADD CONSTRAINT "CHK_products_stock_non_negative"
      CHECK ("stockQuantity" >= 0)
    `);

    await query.query(
      `ALTER TABLE "order_items" ADD COLUMN IF NOT EXISTS "stockDeducted" integer`,
    );

    await query.query(`
      CREATE TABLE "inventory_shortages" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organizationId" uuid NOT NULL,
        "orderId" uuid NOT NULL,
        "orderNumber" varchar NOT NULL,
        "productId" uuid NOT NULL,
        "productName" varchar NOT NULL,
        "sku" varchar,
        "barcode" varchar,
        "terminalName" varchar,
        "location" varchar,
        "cashierId" uuid,
        "cashierName" varchar,
        "soldAt" timestamp NOT NULL,
        "quantitySold" integer NOT NULL,
        "stockBefore" integer NOT NULL,
        "quantityDeducted" integer NOT NULL,
        "shortageQuantity" integer NOT NULL,
        "openQuantity" integer NOT NULL,
        "status" varchar(20) NOT NULL DEFAULT 'PENDING',
        "resolution" varchar(20),
        "activity" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "createdAt" timestamp NOT NULL DEFAULT now(),
        "updatedAt" timestamp NOT NULL DEFAULT now(),
        CONSTRAINT "PK_inventory_shortages" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_inventory_shortages_order_product"
          UNIQUE ("orderId", "productId"),
        CONSTRAINT "FK_inventory_shortages_order"
          FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE CASCADE
      )
    `);
    await query.query(
      `CREATE INDEX "IDX_inventory_shortages_org_status" ON "inventory_shortages" ("organizationId", "status")`,
    );
    await query.query(
      `CREATE INDEX "IDX_inventory_shortages_org_sold" ON "inventory_shortages" ("organizationId", "soldAt")`,
    );
    await query.query(
      `CREATE INDEX "IDX_inventory_shortages_product" ON "inventory_shortages" ("productId")`,
    );
  }

  /** Reset quantities stay at 0. The old values remain in stock_negative_resets. */
  async down(query: QueryRunner): Promise<void> {
    await query.query(
      `ALTER TABLE IF EXISTS "products" DROP CONSTRAINT IF EXISTS "CHK_products_stock_non_negative"`,
    );
    await query.query(
      `ALTER TABLE IF EXISTS "order_items" DROP COLUMN IF EXISTS "stockDeducted"`,
    );
    await query.query(`DROP TABLE IF EXISTS "inventory_shortages"`);
  }
}
