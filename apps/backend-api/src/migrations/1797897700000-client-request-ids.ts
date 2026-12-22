import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Lets the server recognise a delivery or supplier return that was already
 * saved, so sending the same form again cannot move stock a second time.
 * Existing rows keep NULL, which the unique index does not compare.
 */
export class ClientRequestIds1797897700000 implements MigrationInterface {
  name = 'ClientRequestIds1797897700000';

  async up(query: QueryRunner): Promise<void> {
    for (const table of ['inventory_deliveries', 'inventory_returns']) {
      const [found] = await query.query(`SELECT to_regclass($1) AS name`, [
        table,
      ]);
      if (!found?.name) continue;
      await query.query(
        `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "clientRequestId" uuid`,
      );
      await query.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_${table}_client_request" ON "${table}" ("organizationId", "clientRequestId")`,
      );
    }
  }

  async down(query: QueryRunner): Promise<void> {
    for (const table of ['inventory_deliveries', 'inventory_returns']) {
      await query.query(
        `ALTER TABLE IF EXISTS "${table}" DROP COLUMN IF EXISTS "clientRequestId"`,
      );
    }
  }
}
