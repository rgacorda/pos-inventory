import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Records what each delivery and supplier return did to stock, and when.
 * Undoing one then leaves alone units that never reached stock because the
 * product was unlimited, and units that were counted since. Earlier records
 * keep no value; it is worked out when needed.
 */
export class StockMoved1798243200000 implements MigrationInterface {
  name = 'StockMoved1798243200000';

  async up(query: QueryRunner): Promise<void> {
    await query.query(
      `ALTER TABLE IF EXISTS "inventory_deliveries" ADD COLUMN IF NOT EXISTS "stockAdded" jsonb`,
    );
    await query.query(
      `ALTER TABLE IF EXISTS "inventory_returns" ADD COLUMN IF NOT EXISTS "stockTaken" jsonb, ADD COLUMN IF NOT EXISTS "stockAdded" jsonb`,
    );
  }

  async down(query: QueryRunner): Promise<void> {
    await query.query(
      `ALTER TABLE IF EXISTS "inventory_returns" DROP COLUMN IF EXISTS "stockTaken", DROP COLUMN IF EXISTS "stockAdded"`,
    );
    await query.query(
      `ALTER TABLE IF EXISTS "inventory_deliveries" DROP COLUMN IF EXISTS "stockAdded"`,
    );
  }
}
