-- Stock control, price history, and bulk pricing.
--
-- Back up first, and stop the backend while this runs:
--   docker compose stop backend
--   docker exec pos-postgres pg_dump -U pos_user -Fc pos_db > backups/before-upgrade.dump
--   docker exec -i pos-postgres psql -U pos_user -d pos_db < migration-stock-and-pricing.sql
--   docker compose up -d
--
-- If any line fails, nothing is changed. Running it twice is safe.
-- It makes the same changes as apps/backend-api/src/migrations and records them,
-- so the backend does not repeat them. No table, column, or row is deleted.

\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '30s';

-- The backend does not start while these duplicates exist.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM products GROUP BY "organizationId", sku HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Duplicate SKUs inside one organization. Nothing was changed.';
  END IF;
  IF EXISTS (SELECT 1 FROM orders GROUP BY "organizationId", "orderNumber" HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Duplicate order numbers inside one organization. Nothing was changed.';
  END IF;
  IF EXISTS (SELECT 1 FROM users GROUP BY "organizationId", email HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Duplicate emails inside one organization. Nothing was changed.';
  END IF;
END $$;

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. Stock cannot go below zero. Old negative quantities are kept.
LOCK TABLE "products" IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE IF NOT EXISTS "stock_negative_resets" (
  "productId" uuid PRIMARY KEY,
  "organizationId" uuid NOT NULL,
  "sku" varchar,
  "name" varchar,
  "previousQuantity" integer NOT NULL,
  "resetAt" timestamp NOT NULL DEFAULT now()
);

INSERT INTO "stock_negative_resets"
  ("productId", "organizationId", "sku", "name", "previousQuantity")
SELECT "id", "organizationId", "sku", "name", "stockQuantity"
FROM "products"
WHERE "stockQuantity" < 0
ON CONFLICT ("productId") DO NOTHING;

-- Pending counts keep the same difference after the reset.
UPDATE "inventory_variance_counts" c
SET "systemQuantity" = c."systemQuantity" - p."stockQuantity"
FROM "products" p
WHERE p."id" = c."productId"
  AND p."stockQuantity" < 0
  AND c."status" = 'PENDING';

UPDATE "products"
SET "stockQuantity" = 0, "updatedAt" = now()
WHERE "stockQuantity" < 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'CHK_products_stock_non_negative' AND conrelid = 'products'::regclass
  ) THEN
    ALTER TABLE "products"
    ADD CONSTRAINT "CHK_products_stock_non_negative" CHECK ("stockQuantity" >= 0);
  END IF;
END $$;

ALTER TABLE "order_items" ADD COLUMN IF NOT EXISTS "stockDeducted" integer;

CREATE TABLE IF NOT EXISTS "inventory_shortages" (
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
);
CREATE INDEX IF NOT EXISTS "IDX_inventory_shortages_org_status" ON "inventory_shortages" ("organizationId", "status");
CREATE INDEX IF NOT EXISTS "IDX_inventory_shortages_org_sold" ON "inventory_shortages" ("organizationId", "soldAt");
CREATE INDEX IF NOT EXISTS "IDX_inventory_shortages_product" ON "inventory_shortages" ("productId");

-- 2. The same delivery or return cannot be saved twice.
ALTER TABLE "inventory_deliveries" ADD COLUMN IF NOT EXISTS "clientRequestId" uuid;
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_inventory_deliveries_client_request" ON "inventory_deliveries" ("organizationId", "clientRequestId");
ALTER TABLE "inventory_returns" ADD COLUMN IF NOT EXISTS "clientRequestId" uuid;
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_inventory_returns_client_request" ON "inventory_returns" ("organizationId", "clientRequestId");

-- 3. When each inventory count was made.
ALTER TABLE "inventory_variance_counts" ADD COLUMN IF NOT EXISTS "countedAt" timestamptz;
UPDATE "inventory_variance_counts" SET "countedAt" = "createdAt" WHERE "countedAt" IS NULL;
ALTER TABLE "inventory_variance_counts"
  ALTER COLUMN "countedAt" SET DEFAULT now(),
  ALTER COLUMN "countedAt" SET NOT NULL;

-- 4. Price history.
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
);
CREATE INDEX IF NOT EXISTS "IDX_price_changes_org_created" ON "price_changes" ("organizationId", "createdAt");
CREATE INDEX IF NOT EXISTS "IDX_price_changes_product_created" ON "price_changes" ("productId", "createdAt");
CREATE INDEX IF NOT EXISTS "IDX_price_changes_batch" ON "price_changes" ("batchId");

-- 5. Bulk price changes.
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "bulkPricing" varchar(10) NOT NULL DEFAULT 'INCLUDED';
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
);
CREATE INDEX IF NOT EXISTS "IDX_price_adjustments_org_created" ON "price_adjustments" ("organizationId", "createdAt");

-- Tell the backend these are done.
CREATE TABLE IF NOT EXISTS "migrations" (
  "id" SERIAL NOT NULL,
  "timestamp" bigint NOT NULL,
  "name" character varying NOT NULL,
  CONSTRAINT "PK_8c82d7f526340ab734260ea46be" PRIMARY KEY ("id")
);
INSERT INTO "migrations" ("timestamp", "name")
SELECT v.ts, v.name
FROM (VALUES
  (1797897600000, 'NonNegativeStock1797897600000'),
  (1797897700000, 'ClientRequestIds1797897700000'),
  (1797897800000, 'CountTime1797897800000'),
  (1797984000000, 'PriceChanges1797984000000'),
  (1798070400000, 'BulkPricing1798070400000')
) AS v(ts, name)
WHERE NOT EXISTS (SELECT 1 FROM "migrations" m WHERE m."name" = v.name)
ORDER BY v.ts;

COMMIT;

SELECT 'MIGRATION OK' AS result,
       (SELECT count(*) FROM "migrations") AS changes_recorded,
       (SELECT count(*) FROM "stock_negative_resets") AS negative_stock_reset;
