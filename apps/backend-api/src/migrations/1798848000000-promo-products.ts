import { MigrationInterface, QueryRunner } from 'typeorm';

/** Temporary products that are archived when they sell out or their last day passes. */
export class PromoProducts1798848000000 implements MigrationInterface {
  name = 'PromoProducts1798848000000';

  async up(query: QueryRunner): Promise<void> {
    await query.query(
      `ALTER TABLE IF EXISTS "products"
         ADD COLUMN IF NOT EXISTS "isPromo" boolean NOT NULL DEFAULT false,
         ADD COLUMN IF NOT EXISTS "promoEndsOn" date`,
    );
  }

  async down(query: QueryRunner): Promise<void> {
    await query.query(
      `ALTER TABLE "products" DROP COLUMN "promoEndsOn", DROP COLUMN "isPromo"`,
    );
  }
}
