import { MigrationInterface, QueryRunner } from 'typeorm';

/** Sizes a product is sold in besides the unit, the pack, and the half-pack. */
export class ProductBundles1798761600000 implements MigrationInterface {
  name = 'ProductBundles1798761600000';

  async up(query: QueryRunner): Promise<void> {
    await query.query(
      `ALTER TABLE IF EXISTS "products" ADD COLUMN IF NOT EXISTS "bundles" jsonb NOT NULL DEFAULT '[]'`,
    );
  }

  async down(query: QueryRunner): Promise<void> {
    await query.query(`ALTER TABLE "products" DROP COLUMN "bundles"`);
  }
}
