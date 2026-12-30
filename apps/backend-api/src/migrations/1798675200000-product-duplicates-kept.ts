import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Lets a pair of products stay listed as possible duplicates after one of
 * their group was archived or edited. Every pair saved before this one stays
 * marked as not duplicates.
 */
export class ProductDuplicatesKept1798675200000 implements MigrationInterface {
  name = 'ProductDuplicatesKept1798675200000';

  async up(query: QueryRunner): Promise<void> {
    await query.query(
      `ALTER TABLE IF EXISTS "product_duplicate_dismissals" ADD COLUMN IF NOT EXISTS "keepTogether" boolean NOT NULL DEFAULT false`,
    );
  }

  async down(query: QueryRunner): Promise<void> {
    // Without the column they would all read as not duplicates.
    await query.query(
      `DELETE FROM "product_duplicate_dismissals" WHERE "keepTogether"`,
    );
    await query.query(
      `ALTER TABLE "product_duplicate_dismissals" DROP COLUMN "keepTogether"`,
    );
  }
}
