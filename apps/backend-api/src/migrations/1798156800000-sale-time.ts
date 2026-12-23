import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Records when each sale happened by the server's clock. A count saved after
 * an offline sale arrived needs it to tell whether the shelf already showed
 * that sale. Earlier sales keep no value and are left alone.
 */
export class SaleTime1798156800000 implements MigrationInterface {
  name = 'SaleTime1798156800000';

  async up(query: QueryRunner): Promise<void> {
    await query.query(
      `ALTER TABLE IF EXISTS "orders" ADD COLUMN IF NOT EXISTS "soldAt" timestamptz`,
    );
  }

  async down(query: QueryRunner): Promise<void> {
    await query.query(
      `ALTER TABLE IF EXISTS "orders" DROP COLUMN IF EXISTS "soldAt"`,
    );
  }
}
