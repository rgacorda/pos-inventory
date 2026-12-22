import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Records when each count was taken. A sale made before that moment but
 * uploaded after it is already missing from the shelf that was counted.
 * Existing counts used the time they were first saved.
 */
export class CountTime1797897800000 implements MigrationInterface {
  name = 'CountTime1797897800000';

  async up(query: QueryRunner): Promise<void> {
    const [found] = await query.query(
      `SELECT to_regclass('inventory_variance_counts') AS name`,
    );
    if (!found?.name) return;
    await query.query(
      `ALTER TABLE "inventory_variance_counts" ADD COLUMN IF NOT EXISTS "countedAt" timestamptz`,
    );
    await query.query(
      `UPDATE "inventory_variance_counts" SET "countedAt" = "createdAt" WHERE "countedAt" IS NULL`,
    );
    await query.query(`
      ALTER TABLE "inventory_variance_counts"
        ALTER COLUMN "countedAt" SET DEFAULT now(),
        ALTER COLUMN "countedAt" SET NOT NULL
    `);
  }

  async down(query: QueryRunner): Promise<void> {
    await query.query(
      `ALTER TABLE IF EXISTS "inventory_variance_counts" DROP COLUMN IF EXISTS "countedAt"`,
    );
  }
}
