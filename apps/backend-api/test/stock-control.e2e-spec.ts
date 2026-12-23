import { randomUUID } from 'crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { UserRole } from '@pos/shared-types';
import request from 'supertest';
import { DataSource } from 'typeorm';

/**
 * Runs against a real Postgres, because the rules here depend on row locks,
 * constraints, and rollback. The database is wiped, so it needs its own URL:
 *
 *   TEST_DATABASE_URL=postgresql://…/pos_test npm run test:e2e -- stock-control
 */
const url = process.env.TEST_DATABASE_URL ?? '';
const usable = /\/[^/?]*test[^/?]*(\?|$)/.test(url);
const suite = usable ? describe : describe.skip;

suite('stock control (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;
  let orgId: string;
  let supplierId: string;
  const users: Record<string, { id: string; token: string }> = {};
  const legacyId = randomUUID();
  const healthyId = randomUUID();

  let address = '';
  const http = () => request(address);
  const as = (role: string) => ({
    get: (path: string) =>
      http().get(path).set('Authorization', `Bearer ${users[role].token}`),
    post: (path: string, body: object = {}) =>
      http()
        .post(path)
        .set('Authorization', `Bearer ${users[role].token}`)
        .send(body),
    put: (path: string, body: object = {}) =>
      http()
        .put(path)
        .set('Authorization', `Bearer ${users[role].token}`)
        .send(body),
    del: (path: string) =>
      http().delete(path).set('Authorization', `Bearer ${users[role].token}`),
  });

  async function boot() {
    // Loaded late so the config reads the test URL, never the one in .env.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AppModule } = require('../src/app.module');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const next = moduleRef.createNestApplication();
    next.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    await next.listen(0, '127.0.0.1');
    address = await next.getUrl();
    return next;
  }

  async function addProduct(
    stock: number,
    extra: { id?: string; infinite?: boolean } = {},
  ) {
    const id = extra.id ?? randomUUID();
    await db.query(
      `INSERT INTO products (id, sku, name, price, cost, "stockQuantity", "infiniteStock", "organizationId")
       VALUES ($1, $2, $3, 15, 10, $4, $5, $6)`,
      [
        id,
        `SKU-${id.slice(0, 8)}`,
        `Product ${id.slice(0, 8)}`,
        stock,
        extra.infinite ?? false,
        orgId,
      ],
    );
    return id;
  }

  const stockOf = async (id: string): Promise<number> =>
    (
      await db.query(`SELECT "stockQuantity" FROM products WHERE id = $1`, [id])
    )[0].stockQuantity;

  const shortagesOf = (productId: string): Promise<any[]> =>
    db.query(
      `SELECT * FROM inventory_shortages WHERE "productId" = $1 ORDER BY "createdAt"`,
      [productId],
    );

  function sale(
    lines: Array<[string, number]>,
    extra: Record<string, unknown> = {},
  ) {
    return {
      posLocalId: randomUUID(),
      orderNumber: 'LOCAL',
      terminalId: 'T-TEST',
      cashierId: users.CASHIER.id,
      subtotal: 15,
      taxAmount: 0,
      discountAmount: 0,
      totalAmount: 15,
      completedAt: new Date().toISOString(),
      items: lines.map(([productId, quantity]) => ({
        productId,
        sku: 'X',
        name: 'X',
        quantity,
        unitPrice: 15,
        taxRate: 0,
      })),
      ...extra,
    };
  }

  async function sync(...orders: object[]) {
    const response = await as('CASHIER')
      .post('/pos/sync', {
        terminalId: 'T-TEST',
        orders,
        payments: [],
        sentAt: new Date(),
      })
      .expect(200);
    return response.body.results.orders as Array<{
      status: string;
      serverId: string;
    }>;
  }

  async function sell(lines: Array<[string, number]>) {
    const [result] = await sync(sale(lines));
    expect(result.status).toBe('SUCCESS');
    return result.serverId;
  }

  function delivery(items: Array<[string, number]>, extra: object = {}) {
    return {
      supplierId,
      supplier: 'Supplier',
      deliveryDate: new Date().toISOString(),
      status: 'RECEIVED',
      items: items.map(([productId, quantity]) => ({
        productId,
        productName: 'X',
        quantity,
        unitCost: 10,
        totalCost: quantity * 10,
      })),
      totalCost: 0,
      ...extra,
    };
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.NODE_ENV = 'test';
    process.env.TYPEORM_SYNCHRONIZE = 'true';

    const admin = new DataSource({ type: 'postgres', url });
    await admin.initialize();
    await admin.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await admin.destroy();

    app = await boot();
    db = app.get(DataSource);

    [{ id: orgId }] = await db.query(
      `INSERT INTO organizations (name, slug) VALUES ('Test', 'test') RETURNING id`,
    );
    [{ id: supplierId }] = await db.query(
      `INSERT INTO suppliers (name, "organizationId") VALUES ('Supplier', $1) RETURNING id`,
      [orgId],
    );
    await db.query(
      `INSERT INTO terminals ("terminalId", name, location, "organizationId") VALUES ('T-TEST', 'Counter 1', 'Main', $1)`,
      [orgId],
    );
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AuthService } = require('../src/auth/auth.service');
    for (const role of [UserRole.ADMIN, UserRole.MANAGER, UserRole.CASHIER]) {
      const [{ id }] = await db.query(
        `INSERT INTO users (email, name, password, role, "organizationId") VALUES ($1, $2, 'x', $3, $4) RETURNING id`,
        [`${role}@test.local`, `${role} user`, role, orgId],
      );
      const session = await app.get(AuthService).issueSession(id);
      users[role] = { id, token: session.accessToken };
    }

    // Put the schema back to how it was before this change, with stock below
    // zero and a saved count, then start again so the migration really runs.
    await db.query(`
      ALTER TABLE products DROP CONSTRAINT "CHK_products_stock_non_negative";
      ALTER TABLE order_items DROP COLUMN "stockDeducted";
      DROP TABLE inventory_shortages;
      ALTER TABLE inventory_deliveries DROP COLUMN "clientRequestId";
      ALTER TABLE inventory_returns DROP COLUMN "clientRequestId";
      ALTER TABLE inventory_variance_counts DROP COLUMN "countedAt";
      DELETE FROM migrations;
    `);
    await addProduct(-3, { id: legacyId });
    await addProduct(7, { id: healthyId });
    await db.query(
      `INSERT INTO inventory_variance_counts
         ("organizationId", "productId", "countedQuantity", "systemQuantity", "countedByUserId")
       VALUES ($1, $2, 5, -3, $3)`,
      [orgId, legacyId, users.ADMIN.id],
    );
    await app.close();
    app = await boot();
    db = app.get(DataSource);
  }, 60000);

  afterAll(async () => {
    await app?.close();
  });

  describe('migration', () => {
    it('sets negative stock to 0, keeps the old value, and flags nothing', async () => {
      expect(await stockOf(legacyId)).toBe(0);
      expect(await stockOf(healthyId)).toBe(7);
      expect(await shortagesOf(legacyId)).toHaveLength(0);
      const kept = await db.query(
        `SELECT "productId", "previousQuantity" FROM stock_negative_resets`,
      );
      expect(kept).toEqual([{ productId: legacyId, previousQuantity: -3 }]);
    });

    it('keeps a count saved against the negative quantity correct', async () => {
      await as('ADMIN')
        .post('/inventory-variances/apply', { productIds: [legacyId] })
        .expect(201);
      expect(await stockOf(legacyId)).toBe(5);
    });

    it('leaves a schema that matches the entities', async () => {
      const log = await db.driver.createSchemaBuilder().log();
      const mine = log.upQueries
        .map((entry) => entry.query)
        .filter((sql) =>
          /inventory_shortages|stockDeducted|stock_non_negative|client_?request|countedAt/i.test(
            sql,
          ),
        );
      expect(mine).toEqual([]);
    });

    it('rejects negative stock in the database itself', async () => {
      await expect(
        db.query(`UPDATE products SET "stockQuantity" = -1 WHERE id = $1`, [
          healthyId,
        ]),
      ).rejects.toThrow(/CHK_products_stock_non_negative/);
    });
  });

  describe('sales', () => {
    it('takes stock normally when there is enough', async () => {
      const id = await addProduct(10);
      await sell([[id, 3]]);
      expect(await stockOf(id)).toBe(7);
      expect(await shortagesOf(id)).toHaveLength(0);
    });

    it('still accepts registers that have not updated yet, once per sale', async () => {
      const id = await addProduct(4);
      const order = sale([[id, 6]]);
      for (let attempt = 0; attempt < 2; attempt++) {
        // Older registers do not send their clock time.
        await as('CASHIER')
          .post('/pos/sync', {
            terminalId: 'T-TEST',
            orders: [order],
            payments: [],
          })
          .expect(200);
      }
      expect(await stockOf(id)).toBe(0);
      expect(await shortagesOf(id)).toMatchObject([
        { quantitySold: 6, quantityDeducted: 4, openQuantity: 2 },
      ]);
    });

    it('accepts a sale at zero stock and records the shortage', async () => {
      const id = await addProduct(0);
      const orderId = await sell([[id, 3]]);
      expect(await stockOf(id)).toBe(0);
      const [row] = await shortagesOf(id);
      expect(row).toMatchObject({
        orderId,
        quantitySold: 3,
        stockBefore: 0,
        quantityDeducted: 0,
        shortageQuantity: 3,
        openQuantity: 3,
        status: 'PENDING',
        terminalName: 'Counter 1',
        location: 'Main',
        cashierId: users.CASHIER.id,
        cashierName: 'CASHIER user',
      });
      const [line] = await db.query(
        `SELECT quantity, "stockDeducted" FROM order_items WHERE "orderId" = $1`,
        [orderId],
      );
      expect(line).toEqual({ quantity: 3, stockDeducted: 0 });
    });

    it('takes what is there and records the rest, across repeated lines', async () => {
      const id = await addProduct(4);
      const orderId = await sell([
        [id, 3],
        [id, 3],
      ]);
      expect(await stockOf(id)).toBe(0);
      const rows = await shortagesOf(id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        quantitySold: 6,
        stockBefore: 4,
        quantityDeducted: 4,
        shortageQuantity: 2,
      });
      const [sum] = await db.query(
        `SELECT SUM("stockDeducted")::int AS taken FROM order_items WHERE "orderId" = $1`,
        [orderId],
      );
      expect(sum.taken).toBe(4);
    });

    it('never flags unlimited products', async () => {
      const id = await addProduct(0, { infinite: true });
      await sell([[id, 3]]);
      expect(await shortagesOf(id)).toHaveLength(0);
    });

    it('counts every unit exactly once under concurrent sales', async () => {
      const id = await addProduct(10);
      const results = await Promise.all(
        Array.from({ length: 15 }, () => sync(sale([[id, 2]]))),
      );
      expect(results.flat().map((entry) => entry.status)).toEqual(
        Array(15).fill('SUCCESS'),
      );
      expect(await stockOf(id)).toBe(0);
      const rows = await shortagesOf(id);
      expect(rows.reduce((sum, row) => sum + row.shortageQuantity, 0)).toBe(20);
    });

    it('does not repeat a deduction or a shortage when a sale is resent', async () => {
      const id = await addProduct(1);
      const order = sale([[id, 3]]);
      const attempts = await Promise.all([
        sync(order),
        sync(order),
        sync(order),
      ]);
      await sync(order);
      const statuses = attempts.flat().map((entry) => entry.status);
      expect(statuses.filter((status) => status === 'SUCCESS')).toHaveLength(1);
      expect(statuses).not.toContain('ERROR');
      expect(await stockOf(id)).toBe(0);
      const rows = await shortagesOf(id);
      expect(rows).toHaveLength(1);
      expect(rows[0].shortageQuantity).toBe(2);
    });
  });

  describe('voids and exchanges', () => {
    it('returns only the units that left stock', async () => {
      const id = await addProduct(2);
      const orderId = await sell([[id, 5]]);
      await as('MANAGER').post(`/orders/${orderId}/void`).expect(201);
      expect(await stockOf(id)).toBe(2);
      expect((await shortagesOf(id))[0]).toMatchObject({
        openQuantity: 0,
        status: 'RESOLVED',
        resolution: 'SALE_REVERSED',
      });
    });

    it('cancels the shortage first on an exchange, then a void returns the rest', async () => {
      const id = await addProduct(2);
      const orderId = await sell([[id, 5]]);
      await as('CASHIER')
        .post(`/orders/${orderId}/exchange`, {
          newOrderPosLocalId: randomUUID(),
          creditAmount: 60,
          exchangedAt: new Date().toISOString(),
          returnedItems: [
            {
              productId: id,
              name: 'X',
              sku: 'X',
              quantity: 4,
              unitPrice: 15,
              total: 60,
            },
          ],
        })
        .expect(201);
      expect(await stockOf(id)).toBe(1);
      await as('ADMIN').post(`/orders/${orderId}/void`).expect(201);
      expect(await stockOf(id)).toBe(2);
    });

    it('does the same when the exchange arrives through sync', async () => {
      const id = await addProduct(2);
      const other = await addProduct(5);
      const original = sale([[id, 5]]);
      const [first] = await sync(original);
      expect(first.status).toBe('SUCCESS');
      const [exchange] = await sync(
        sale([[other, 1]], {
          exchangeRef: original.posLocalId,
          originalPosLocalId: original.posLocalId,
          returnedItems: [{ productId: id, quantity: 5 }],
        }),
      );
      expect(exchange.status).toBe('SUCCESS');
      expect(await stockOf(id)).toBe(2);
      expect(await stockOf(other)).toBe(4);
    });

    it('still returns the full quantity on sales made before this change', async () => {
      const id = await addProduct(10);
      const orderId = await sell([[id, 4]]);
      await db.query(
        `UPDATE order_items SET "stockDeducted" = NULL WHERE "orderId" = $1`,
        [orderId],
      );
      await as('ADMIN').post(`/orders/${orderId}/void`).expect(201);
      expect(await stockOf(id)).toBe(10);
    });
  });

  describe('review', () => {
    it('acknowledges, takes notes, and resolves without touching stock', async () => {
      const id = await addProduct(0);
      await sell([[id, 3]]);
      const [{ id: shortageId }] = await shortagesOf(id);
      const path = `/inventory-shortages/${shortageId}`;
      await as('MANAGER')
        .post(`${path}/acknowledge`, { note: 'Checking' })
        .expect(201);
      await as('MANAGER').post(`${path}/acknowledge`).expect(400);
      await as('MANAGER')
        .post(`${path}/notes`, { note: 'On shelf' })
        .expect(201);
      await as('MANAGER').post(`${path}/resolve`).expect(201);
      await as('MANAGER').post(`${path}/resolve`).expect(400);
      expect(await stockOf(id)).toBe(0);
      const [row] = await shortagesOf(id);
      expect(row).toMatchObject({
        status: 'RESOLVED',
        resolution: 'VERIFIED',
        openQuantity: 0,
        shortageQuantity: 3,
      });
      expect(row.activity.map((entry: any) => entry.action)).toEqual([
        'Acknowledged',
        'Note',
        'Resolved',
      ]);
      expect(row.activity[0]).toMatchObject({
        userName: 'MANAGER user',
        note: 'Checking',
      });
    });

    it('adds a full delivery, then deducts the shortage once when asked', async () => {
      const id = await addProduct(0);
      await sell([[id, 3]]);
      await as('ADMIN')
        .post('/inventory-deliveries', delivery([[id, 10]]))
        .expect(201);
      expect(await stockOf(id)).toBe(10);
      const [{ id: shortageId }] = await shortagesOf(id);
      const responses = await Promise.all(
        [1, 2].map(() =>
          as('MANAGER').post(`/inventory-shortages/${shortageId}/resolve`, {
            deductStock: true,
          }),
        ),
      );
      expect(responses.map((response) => response.status).sort()).toEqual([
        201, 400,
      ]);
      expect(await stockOf(id)).toBe(7);
    });

    it('will not deduct more than is in stock', async () => {
      const id = await addProduct(0);
      await sell([[id, 3]]);
      const [{ id: shortageId }] = await shortagesOf(id);
      const response = await as('ADMIN')
        .post(`/inventory-shortages/${shortageId}/resolve`, {
          deductStock: true,
        })
        .expect(400);
      expect(response.body.message).toContain('has only 0 in stock');
      expect((await shortagesOf(id))[0].status).toBe('PENDING');
    });

    describe('with a stock count', () => {
      const short = async (stock: number, quantity: number) => {
        const id = await addProduct(stock);
        await sell([[id, quantity]]);
        const [{ id: shortageId }] = await shortagesOf(id);
        const resolve = (
          body: Record<string, unknown>,
          role: UserRole = UserRole.ADMIN,
        ) => as(role).post(`/inventory-shortages/${shortageId}/resolve`, body);
        return { id, shortageId, resolve };
      };

      it('sets stock to the count and settles every open shortage', async () => {
        const { id, resolve } = await short(1, 3);
        await sell([[id, 2]]);
        await resolve({ countedQuantity: 12, systemQuantity: 0 }).expect(201);
        expect(await stockOf(id)).toBe(12);
        const [first, second] = await shortagesOf(id);
        expect(first).toMatchObject({
          status: 'RESOLVED',
          resolution: 'COUNTED',
          openQuantity: 0,
        });
        expect(first.activity.at(-1).action).toBe(
          'Resolved with a count of 12: stock changed from 0 to 12',
        );
        expect(second).toMatchObject({ status: 'PENDING', openQuantity: 0 });
        await as('ADMIN')
          .post(`/inventory-shortages/${second.id}/resolve`, {
            deductStock: true,
          })
          .expect(400);
        expect(await stockOf(id)).toBe(12);
      });

      it('deducts this sale from a count made before it, and only this sale', async () => {
        const { id, resolve } = await short(0, 3);
        await sell([[id, 2]]);
        await resolve({
          countedQuantity: 10,
          systemQuantity: 0,
          deductStock: true,
        }).expect(201);
        expect(await stockOf(id)).toBe(7);
        const [first, second] = await shortagesOf(id);
        expect(first.resolution).toBe('DEDUCTED');
        expect(second.openQuantity).toBe(2);
        await as('ADMIN')
          .post(`/inventory-shortages/${second.id}/resolve`, {
            deductStock: true,
          })
          .expect(201);
        expect(await stockOf(id)).toBe(5);
      });

      it('keeps sales and deliveries made while counting', async () => {
        const { id, resolve } = await short(0, 3);
        await as('ADMIN')
          .post('/inventory-deliveries', delivery([[id, 10]]))
          .expect(201);
        await sell([[id, 4]]);
        // The screen still showed 0 when 8 were counted.
        await resolve({ countedQuantity: 8, systemQuantity: 0 }).expect(201);
        expect(await stockOf(id)).toBe(14);
      });

      it('takes off units sold short while counting', async () => {
        const { id, resolve } = await short(0, 3);
        await new Promise((done) => setTimeout(done, 300));
        const opened = Date.now();
        await sell([[id, 2]]);
        await resolve({
          countedQuantity: 8,
          systemQuantity: 0,
          countedAgoMs: Date.now() - opened,
        }).expect(201);
        expect(await stockOf(id)).toBe(6);
      });

      it('does not take off a sale made before the count but uploaded later', async () => {
        const { id, resolve } = await short(0, 3);
        await resolve({ countedQuantity: 8, systemQuantity: 0 }).expect(201);
        const offline = {
          completedAt: new Date(Date.now() - 600_000).toISOString(),
        };
        const [result] = await sync(sale([[id, 2]], offline));
        expect(result.status).toBe('SUCCESS');
        expect(await stockOf(id)).toBe(8);
        await sell([[id, 1]]);
        expect(await stockOf(id)).toBe(7);
      });

      it('applies one of two counts sent at once', async () => {
        const { id, resolve } = await short(0, 3);
        const responses = await Promise.all(
          [8, 9].map((countedQuantity) =>
            resolve({ countedQuantity, systemQuantity: 0 }),
          ),
        );
        expect(responses.map(({ status }) => status).sort()).toEqual([
          201, 400,
        ]);
        const applied = responses[0].status === 201 ? 8 : 9;
        expect(await stockOf(id)).toBe(applied);
      });

      it('changes nothing when the count cannot be used', async () => {
        const { id, resolve } = await short(0, 3);
        await resolve(
          { countedQuantity: 5, systemQuantity: 0 },
          UserRole.MANAGER,
        ).expect(403);
        for (const body of [
          { countedQuantity: 2, systemQuantity: 0, deductStock: true },
          { countedQuantity: 5 },
          { countedQuantity: -1, systemQuantity: 0 },
          { countedQuantity: 1.5, systemQuantity: 0 },
          // More was sold while counting than was counted.
          { countedQuantity: 1, systemQuantity: 5 },
        ]) {
          await resolve(body).expect(400);
        }
        await as('ADMIN')
          .post('/inventory-variances', {
            items: [{ productId: id, countedQuantity: 4, systemQuantity: 0 }],
          })
          .expect(201);
        await resolve({ countedQuantity: 5, systemQuantity: 0 }).expect(400);
        expect(await stockOf(id)).toBe(0);
        expect((await shortagesOf(id))[0]).toMatchObject({
          status: 'PENDING',
          openQuantity: 3,
        });
      });
    });

    it('limits who can see and dismiss', async () => {
      const id = await addProduct(0);
      await sell([[id, 1]]);
      const [{ id: shortageId }] = await shortagesOf(id);
      await as('CASHIER').get('/inventory-shortages').expect(403);
      await as('MANAGER')
        .post(`/inventory-shortages/${shortageId}/dismiss`)
        .expect(403);
      await as('ADMIN')
        .post(`/inventory-shortages/${shortageId}/dismiss`)
        .expect(201);
      expect((await shortagesOf(id))[0].status).toBe('DISMISSED');
    });

    it('filters and totals', async () => {
      const id = await addProduct(1);
      await sell([[id, 3]]);
      await sell([[id, 4]]);
      const sku = `SKU-${id.slice(0, 8)}`;
      const { body } = await as('MANAGER')
        .get('/inventory-shortages')
        .query({
          search: sku,
          status: 'PENDING',
          cashierId: users.CASHIER.id,
          startDate: new Date(Date.now() - 60000).toISOString(),
          endDate: new Date(Date.now() + 60000).toISOString(),
          limit: 1,
        })
        .expect(200);
      expect(body).toMatchObject({ total: 2, shortageUnits: 6, openUnits: 6 });
      expect(body.data).toHaveLength(1);
      const none = await as('MANAGER')
        .get('/inventory-shortages')
        .query({ search: sku, endDate: '2020-01-01T00:00:00.000Z' })
        .expect(200);
      expect(none.body.total).toBe(0);
    });
  });

  describe('counts', () => {
    const count = (
      id: string,
      countedQuantity: number,
      systemQuantity: number,
    ) =>
      as('ADMIN')
        .post('/inventory-variances', {
          items: [{ productId: id, countedQuantity, systemQuantity }],
        })
        .expect(201);
    const applyCount = (id: string) =>
      as('ADMIN')
        .post('/inventory-variances/apply', { productIds: [id] })
        .expect(201);

    it('takes off units sold short after the count', async () => {
      const id = await addProduct(0);
      await count(id, 5, 0);
      await sell([[id, 3]]);
      const [{ id: shortageId }] = await shortagesOf(id);
      await as('ADMIN')
        .post(`/inventory-shortages/${shortageId}/resolve`)
        .expect(400);
      await applyCount(id);
      expect(await stockOf(id)).toBe(2);
      expect((await shortagesOf(id))[0].openQuantity).toBe(0);
    });

    it('does not take off shortages the count already saw', async () => {
      const id = await addProduct(0);
      await sell([[id, 3]]);
      await count(id, 4, 0);
      await applyCount(id);
      expect(await stockOf(id)).toBe(4);
      const [{ id: shortageId }] = await shortagesOf(id);
      await as('ADMIN')
        .post(`/inventory-shortages/${shortageId}/resolve`, {
          deductStock: true,
        })
        .expect(400);
      expect(await stockOf(id)).toBe(4);
    });

    it('stops at zero', async () => {
      const id = await addProduct(10);
      await count(id, 8, 10);
      await sell([[id, 10]]);
      await applyCount(id);
      expect(await stockOf(id)).toBe(0);
    });

    it('starts over when a product is counted again', async () => {
      const id = await addProduct(10);
      await count(id, 8, 10);
      await sell([[id, 2]]);
      await count(id, 6, 8);
      await applyCount(id);
      expect(await stockOf(id)).toBe(6);
    });

    const minutesAgo = (minutes: number) => ({
      completedAt: new Date(Date.now() - minutes * 60_000).toISOString(),
    });

    it('does not take off an offline sale made before the count', async () => {
      const id = await addProduct(10);
      const offline = sale([[id, 2]], minutesAgo(5));
      await count(id, 8, 10);
      const [{ serverId }] = await sync(offline);
      expect(await stockOf(id)).toBe(8);
      await applyCount(id);
      expect(await stockOf(id)).toBe(8);
      await as('ADMIN').post(`/orders/${serverId}/void`).expect(201);
      expect(await stockOf(id)).toBe(10);
    });

    it('does the same when the count was already applied', async () => {
      const id = await addProduct(10);
      const offline = sale([[id, 2]], minutesAgo(5));
      await count(id, 8, 10);
      await applyCount(id);
      const [{ serverId }] = await sync(offline);
      expect(await stockOf(id)).toBe(8);
      await as('ADMIN').post(`/orders/${serverId}/void`).expect(201);
      expect(await stockOf(id)).toBe(10);
    });

    it('still takes off sales from registers that send no clock', async () => {
      const id = await addProduct(10);
      await count(id, 10, 10);
      await as('CASHIER')
        .post('/pos/sync', {
          terminalId: 'T-TEST',
          orders: [sale([[id, 2]], minutesAgo(5))],
          payments: [],
        })
        .expect(200);
      await applyCount(id);
      expect(await stockOf(id)).toBe(8);
    });

    const serverTime = async (): Promise<string> =>
      (await as('ADMIN').get('/inventory-variances/window').expect(200)).body
        .serverTime;
    const importPdf = async (
      id: string,
      quantity: number,
      stockAtCount: number,
      printedAt: string,
    ) =>
      (
        await as('ADMIN')
          .post('/inventory-variances/summary-import', {
            items: [{ sku: `SKU-${id.slice(0, 8)}`, quantity, stockAtCount }],
            printedAt,
          })
          .expect(201)
      ).body;

    it('keeps sales and deliveries made after a PDF was printed, once', async () => {
      const id = await addProduct(12);
      await count(id, 10, 12);
      const printedAt = await serverTime();
      await sell([[id, 2]]);
      await as('ADMIN')
        .post('/inventory-deliveries', delivery([[id, 5]]))
        .expect(201);
      const results = await Promise.all(
        [1, 2, 3].map(() => importPdf(id, 10, 12, printedAt)),
      );
      expect(results.map((entry) => entry.updated).sort()).toEqual([0, 0, 1]);
      expect(await stockOf(id)).toBe(13);
    });

    it('works from the PDF alone when the saved count is gone', async () => {
      const id = await addProduct(12);
      const printedAt = await serverTime();
      await sell([[id, 2]]);
      await importPdf(id, 10, 12, printedAt);
      await importPdf(id, 10, 12, printedAt);
      expect(await stockOf(id)).toBe(8);
    });

    it('ignores a PDF whose count was applied or replaced', async () => {
      const id = await addProduct(12);
      await count(id, 10, 12);
      const printedAt = await serverTime();
      await applyCount(id);
      expect((await importPdf(id, 10, 12, printedAt)).skipped).toHaveLength(1);
      expect(await stockOf(id)).toBe(10);

      const second = await serverTime();
      await count(id, 7, 10);
      expect((await importPdf(id, 9, 10, second)).skipped).toHaveLength(1);
      await applyCount(id);
      expect(await stockOf(id)).toBe(7);
    });

    it('refuses an import from a page that does not send the print time', () =>
      as('ADMIN')
        .post('/inventory-variances/summary-import', {
          items: [{ sku: 'X', quantity: 1 }],
        })
        .expect(400));

    /**
     * Plays a trading day while tracking what is really on the shelf.
     * Registers go offline, their clocks are wrong, and uploads arrive late
     * and out of order. Once everything is uploaded and a count was applied,
     * stock less any open shortage has to equal the shelf.
     */
    it.each([1, 2, 3, 4, 5, 6])(
      'ends at the real shelf after a day of trading (seed %i)',
      async (seed) => {
        let state = seed * 7919;
        const random = (n: number) => {
          state = (state * 1103515245 + 12345) % 2147483648;
          return Math.floor((state / 2147483648) * n);
        };
        const pause = () => new Promise((done) => setTimeout(done, 25));
        const system = 20 + random(20);
        const id = await addProduct(system);
        let shelf = system + random(30) - 5;
        const registers = [0, 1, 2].map(() => ({
          clock: (random(1200) - 600) * 1000,
          waiting: [] as Array<Record<string, any>>,
        }));
        const sold: Array<{ local: string; quantity: number }> = [];
        const synced = new Map<string, string>();
        const log: string[] = [];
        const upload = async (register: (typeof registers)[number]) => {
          const orders = register.waiting.splice(0);
          if (orders.length === 0) return;
          const response = await as('CASHIER')
            .post('/pos/sync', {
              terminalId: 'T-TEST',
              orders,
              payments: [],
              sentAt: new Date(Date.now() + register.clock),
            })
            .expect(200);
          for (const row of response.body.results.orders) {
            if (row.status === 'SUCCESS') {
              synced.set(row.posLocalId, row.serverId);
            } else {
              const order = orders.find((o) => o.posLocalId === row.posLocalId);
              expect(row.message).toContain('WAITING');
              register.waiting.push(order!);
            }
          }
          log.push(`upload ${orders.length}`);
        };
        let counted = false;

        for (let step = 0; step < 60; step++) {
          await pause();
          const register = registers[random(3)];
          const time = {
            completedAt: new Date(Date.now() + register.clock).toISOString(),
          };
          const kind = random(100);
          if (kind < 45 && shelf > 0) {
            const quantity = 1 + random(Math.min(4, shelf));
            shelf -= quantity;
            const order = sale([[id, quantity]], time);
            sold.push({ local: order.posLocalId, quantity });
            register.waiting.push(order);
            log.push(`sell ${quantity}`);
            if (random(2) === 0) await upload(register);
          } else if (kind < 52 && sold.length > 0) {
            // Bring back the whole sale for nothing in return.
            const [back] = sold.splice(random(sold.length), 1);
            shelf += back.quantity;
            register.waiting.push(
              sale([], {
                ...time,
                exchangeRef: back.local,
                originalPosLocalId: back.local,
                returnedItems: [{ productId: id, quantity: back.quantity }],
              }),
            );
            log.push(`exchange ${back.quantity}`);
          } else if (kind < 60) {
            const index = sold.findIndex((entry) => synced.has(entry.local));
            if (index >= 0) {
              const [back] = sold.splice(index, 1);
              shelf += back.quantity;
              await as('ADMIN')
                .post(`/orders/${synced.get(back.local)}/void`)
                .expect(201);
              log.push(`void ${back.quantity}`);
            }
          } else if (kind < 70) {
            const quantity = 1 + random(15);
            shelf += quantity;
            await as('ADMIN')
              .post('/inventory-deliveries', delivery([[id, quantity]]))
              .expect(201);
            log.push(`deliver ${quantity}`);
          } else if (kind < 82) {
            await count(id, shelf, await stockOf(id));
            counted = true;
            log.push(`count ${shelf}`);
          } else if (kind < 88 && counted) {
            await as('ADMIN').post('/inventory-variances/apply', {
              productIds: [id],
            });
            log.push(`apply -> ${await stockOf(id)}, shelf ${shelf}`);
          } else {
            await upload(register);
          }
        }
        await pause();
        await count(id, shelf, await stockOf(id));
        log.push(`last count ${shelf}`);
        if (seed % 2 === 0) await applyCount(id);
        for (let round = 0; round < 3; round++) {
          for (const register of registers) await upload(register);
        }
        if (seed % 2 === 1) await applyCount(id);
        const open = (await shortagesOf(id)).reduce(
          (sum, row) => sum + row.openQuantity,
          0,
        );
        expect({ onHand: (await stockOf(id)) - open, log }).toEqual({
          onHand: shelf,
          log,
        });
      },
      30000,
    );
  });

  describe('back office', () => {
    it('blocks a supplier return larger than stock and saves nothing', async () => {
      const id = await addProduct(2);
      const body = (quantity: number) => ({
        supplierId,
        returnedItems: [
          { productId: id, productName: 'X', quantity, unitCost: 10 },
        ],
      });
      const response = await as('MANAGER')
        .post('/inventory-returns', body(3))
        .expect(400);
      expect(response.body.message).toContain('has only 2 in stock');
      const [{ count }] = await db.query(
        `SELECT COUNT(*)::int AS count FROM inventory_returns`,
      );
      expect(count).toBe(0);
      expect(await stockOf(id)).toBe(2);
      await as('MANAGER').post('/inventory-returns', body(2)).expect(201);
      expect(await stockOf(id)).toBe(0);
    });

    it('blocks undoing a delivery whose units were sold', async () => {
      const id = await addProduct(0);
      const { body } = await as('ADMIN')
        .post('/inventory-deliveries', delivery([[id, 10]]))
        .expect(201);
      await sell([[id, 6]]);
      await as('ADMIN').del(`/inventory-deliveries/${body.id}`);
      const response = await as('ADMIN').del(
        `/inventory-deliveries/${body.id}/permanent`,
      );
      expect(response.status).toBe(400);
      expect(await stockOf(id)).toBe(4);
    });

    it('checks only the net change when replacement units on a delivery are edited', async () => {
      const id = await addProduct(10);
      const filler = await addProduct(0);
      const { body: returned } = await as('ADMIN')
        .post('/inventory-returns', {
          supplierId,
          returnedItems: [
            { productId: id, productName: 'X', quantity: 10, unitCost: 10 },
          ],
        })
        .expect(201);
      const resolution = (quantity: number) => ({
        returnResolutions: [
          {
            returnId: returned.id,
            action: 'FULFILL',
            replacementItems: [
              { productId: id, productName: 'X', quantity, unitCost: 10 },
            ],
          },
        ],
      });
      const { body } = await as('ADMIN')
        .post('/inventory-deliveries', delivery([[filler, 1]], resolution(10)))
        .expect(201);
      await sell([[id, 8]]);
      expect(await stockOf(id)).toBe(2);
      await as('ADMIN')
        .put(`/inventory-deliveries/${body.id}`, resolution(12))
        .expect(200);
      expect(await stockOf(id)).toBe(4);
    });
  });

  describe('simultaneous use', () => {
    const line = (id: string, quantity: number) => ({
      productId: id,
      productName: 'X',
      quantity,
      unitCost: 10,
    });
    const newReturn = async (id: string, quantity: number) =>
      (
        await as('ADMIN')
          .post('/inventory-returns', {
            supplierId,
            returnedItems: [line(id, quantity)],
          })
          .expect(201)
      ).body.id as string;
    const statuses = async (calls: Array<PromiseLike<{ status: number }>>) =>
      (await Promise.all(calls)).map((response) => response.status).sort();

    it('adds replacement stock once when a return is resolved twice at once', async () => {
      for (let round = 0; round < 5; round++) {
        const id = await addProduct(10);
        const returnId = await newReturn(id, 4);
        await statuses(
          [1, 2, 3, 4].map(() =>
            as('ADMIN').put(`/inventory-returns/${returnId}/resolve`, {
              resolutionType: 'REPLACEMENT',
              replacementItems: [line(id, 4)],
            }),
          ),
        );
        expect(await stockOf(id)).toBe(10);
      }
    });

    it('takes replacement stock back once when unresolved twice at once', async () => {
      for (let round = 0; round < 5; round++) {
        const id = await addProduct(20);
        const returnId = await newReturn(id, 4);
        await as('ADMIN')
          .put(`/inventory-returns/${returnId}/resolve`, {
            resolutionType: 'REPLACEMENT',
            replacementItems: [line(id, 4)],
          })
          .expect(200);
        await statuses(
          [1, 2, 3, 4].map(() =>
            as('ADMIN').put(`/inventory-returns/${returnId}/unresolve`),
          ),
        );
        expect(await stockOf(id)).toBe(16);
      }
    });

    it('lets only one of two deliveries fulfil the same return', async () => {
      for (let round = 0; round < 5; round++) {
        const id = await addProduct(10);
        const filler = await addProduct(0);
        const returnId = await newReturn(id, 4);
        await statuses(
          [1, 2].map(() =>
            as('ADMIN').post(
              '/inventory-deliveries',
              delivery([[filler, 1]], {
                returnResolutions: [
                  {
                    returnId,
                    action: 'FULFILL',
                    replacementItems: [line(id, 4)],
                  },
                ],
              }),
            ),
          ),
        );
        expect(await stockOf(id)).toBe(10);
        expect(await stockOf(filler)).toBe(1);
      }
    });

    it('keeps a resolution made while the return notes or archive are saved', async () => {
      for (let round = 0; round < 8; round++) {
        const id = await addProduct(10);
        const returnId = await newReturn(id, 4);
        const [resolved] = await Promise.all([
          as('ADMIN').put(`/inventory-returns/${returnId}/resolve`, {
            resolutionType: 'REPLACEMENT',
            replacementItems: [line(id, 4)],
          }),
          as('ADMIN').put(`/inventory-returns/${returnId}`, { notes: 'n' }),
          as('ADMIN').del(`/inventory-returns/${returnId}`),
        ]);
        const [row] = await db.query(
          `SELECT status FROM inventory_returns WHERE id = $1`,
          [returnId],
        );
        const added = resolved.status === 200;
        expect(row.status).toBe(added ? 'RESOLVED' : 'NOT_RESOLVED');
        expect(await stockOf(id)).toBe(added ? 10 : 6);
      }
    });

    it('receives a delivery once, and keeps its record in step with stock', async () => {
      for (let round = 0; round < 8; round++) {
        const id = await addProduct(0);
        const { body } = await as('ADMIN')
          .post(
            '/inventory-deliveries',
            delivery([[id, 5]], { status: 'PENDING' }),
          )
          .expect(201);
        const path = `/inventory-deliveries/${body.id}`;
        await Promise.all([
          as('ADMIN').put(path, { status: 'RECEIVED' }),
          as('ADMIN').put(path, { status: 'RECEIVED' }),
          as('ADMIN').del(path),
          as('ADMIN').put(path, { notes: 'n' }),
        ]);
        const [row] = await db.query(
          `SELECT status FROM inventory_deliveries WHERE id = $1`,
          [body.id],
        );
        expect(await stockOf(id)).toBe(row.status === 'RECEIVED' ? 5 : 0);
      }
    });

    it('saves a delivery or return once when the same form is sent twice', async () => {
      const id = await addProduct(20);
      const key = randomUUID();
      const send = () =>
        as('ADMIN').post(
          '/inventory-deliveries',
          delivery([[id, 10]], { clientRequestId: key }),
        );
      const sent = await Promise.all([send(), send(), send()]);
      expect(new Set(sent.map((response) => response.body.id)).size).toBe(1);
      expect(await stockOf(id)).toBe(30);
      // Same form, but edited after the first save went through.
      await as('ADMIN')
        .post(
          '/inventory-deliveries',
          delivery([[id, 12]], { clientRequestId: key }),
        )
        .expect(409);

      const returnKey = randomUUID();
      const sendReturn = (quantity: number) =>
        as('ADMIN').post('/inventory-returns', {
          supplierId,
          clientRequestId: returnKey,
          returnedItems: [line(id, quantity)],
        });
      await Promise.all([sendReturn(5), sendReturn(5)]);
      expect(await stockOf(id)).toBe(25);
      await sendReturn(6).expect(409);
      expect(await stockOf(id)).toBe(25);
    });

    it('puts a sale back once when voided repeatedly, even through order updates', async () => {
      for (let round = 0; round < 5; round++) {
        const id = await addProduct(10);
        const orderId = await sell([[id, 4]]);
        await Promise.all([
          as('ADMIN').post(`/orders/${orderId}/void`),
          as('ADMIN').post(`/orders/${orderId}/void`),
          as('ADMIN').post(`/orders/${orderId}/sync`),
          as('ADMIN').put(`/orders/${orderId}`, { status: 'SYNCED' }),
        ]);
        await as('ADMIN').put(`/orders/${orderId}`, { status: 'SYNCED' });
        await as('ADMIN').post(`/orders/${orderId}/void`);
        expect(await stockOf(id)).toBe(10);
      }
    });

    it('does not let a sale be marked void without returning its stock', async () => {
      const id = await addProduct(10);
      const orderId = await sell([[id, 4]]);
      await as('ADMIN').put(`/orders/${orderId}`, { status: 'VOID' });
      const [row] = await db.query(`SELECT status FROM orders WHERE id = $1`, [
        orderId,
      ]);
      expect([row.status, await stockOf(id)]).toEqual(['SYNCED', 6]);
    });

    /**
     * Fires a random mix of every stock operation at a few products, then
     * rebuilds each quantity from the saved documents alone.
     */
    async function storm(options: {
      seed: number;
      stock: number;
      counts: boolean;
    }) {
      let state = options.seed;
      const random = (n: number) => {
        state = (state * 1103515245 + 12345) % 2147483648;
        return Math.floor((state / 2147483648) * n);
      };
      const pick = <T>(list: T[]) => list[random(list.length)];
      const products: string[] = [];
      for (let i = 0; i < 6; i++)
        products.push(await addProduct(options.stock));
      const orders: string[] = [];
      const deliveries: string[] = [];
      const returns: string[] = [];
      const failures: string[] = [];
      const lines = (): Array<[string, number]> =>
        Array.from({ length: 1 + random(4) }, () => [
          pick(products),
          1 + random(5),
        ]);

      const note = (name: string, response: { status: number; body: any }) => {
        if (response.status >= 500) {
          failures.push(`${name}: ${response.body.message}`);
        }
        return response;
      };
      const act = async () => {
        const admin = as('ADMIN');
        const kind = random(100);
        if (kind < 40 || orders.length === 0) {
          // Some were made offline a moment ago, before counts taken since.
          const order = sale(lines(), {
            completedAt: new Date(
              Date.now() - (random(3) === 0 ? random(800) : 0),
            ).toISOString(),
          });
          const [first] = await Promise.all(
            random(4) === 0 ? [sync(order), sync(order)] : [sync(order)],
          );
          if (first[0].status === 'ERROR') failures.push('sale');
          else orders.push(first[0].serverId);
        } else if (kind < 50) {
          note('void', await admin.post(`/orders/${pick(orders)}/void`));
        } else if (kind < 56) {
          const orderId = pick(orders);
          const [item] = await db.query(
            `SELECT i."productId", o."posLocalId" FROM order_items i JOIN orders o ON o.id = i."orderId" WHERE o.id = $1 LIMIT 1`,
            [orderId],
          );
          const returnedItems = [{ productId: item.productId, quantity: 2 }];
          const [result] = await sync(
            sale(lines(), {
              exchangeRef: item.posLocalId,
              originalPosLocalId: item.posLocalId,
              returnedItems,
            }),
          );
          if (result.status === 'ERROR') failures.push('exchange');
          else orders.push(result.serverId);
        } else if (kind < 68) {
          const response = note(
            'delivery',
            await admin.post(
              '/inventory-deliveries',
              delivery(
                lines(),
                returns.length > 0 && random(3) === 0
                  ? {
                      returnResolutions: [
                        {
                          returnId: pick(returns),
                          action: 'FULFILL',
                          replacementItems: [line(pick(products), 3)],
                        },
                      ],
                    }
                  : { status: random(3) === 0 ? 'PENDING' : 'RECEIVED' },
              ),
            ),
          );
          if (response.status === 201) deliveries.push(response.body.id);
        } else if (kind < 76 && deliveries.length > 0) {
          note(
            'delivery edit',
            await admin.put(
              `/inventory-deliveries/${pick(deliveries)}`,
              random(2) === 0
                ? { items: delivery(lines()).items }
                : { status: random(3) === 0 ? 'PENDING' : 'RECEIVED' },
            ),
          );
        } else if (kind < 80 && deliveries.length > 0) {
          const path = `/inventory-deliveries/${pick(deliveries)}`;
          note('delivery archive', await admin.del(path));
          note('delivery delete', await admin.del(`${path}/permanent`));
        } else if (kind < 87) {
          const response = note(
            'return',
            await admin.post('/inventory-returns', {
              supplierId,
              returnedItems: [line(pick(products), 1 + random(3))],
            }),
          );
          if (response.status === 201) returns.push(response.body.id);
        } else if (kind < 94 && returns.length > 0) {
          const path = `/inventory-returns/${pick(returns)}`;
          const step = random(4);
          if (step === 0)
            note('unresolve', await admin.put(`${path}/unresolve`));
          else if (step === 1) {
            note(
              'return edit',
              await admin.put(path, {
                returnedItems: [line(pick(products), 1 + random(3))],
              }),
            );
          } else if (step === 2) {
            note(
              'resolve',
              await admin.put(`${path}/resolve`, {
                resolutionType: 'REPLACEMENT',
                replacementItems: [line(pick(products), 1 + random(3))],
              }),
            );
          } else {
            note('return archive', await admin.del(path));
            note('return delete', await admin.del(`${path}/permanent`));
          }
        } else if (options.counts) {
          const productId = pick(products);
          const live = await stockOf(productId);
          note(
            'count',
            await admin.post('/inventory-variances', {
              items: [
                {
                  productId,
                  countedQuantity: live + random(7) - 3,
                  systemQuantity: live,
                },
              ],
            }),
          );
          if (random(3) > 0) {
            note(
              'count apply',
              await admin.post('/inventory-variances/apply', {
                productIds: [productId],
              }),
            );
          }
        } else {
          const [open] = await db.query(
            `SELECT id FROM inventory_shortages WHERE "openQuantity" > 0 AND "productId" = $1 LIMIT 1`,
            [pick(products)],
          );
          if (open) {
            note(
              'shortage',
              await admin.post(`/inventory-shortages/${open.id}/resolve`, {
                deductStock: true,
              }),
            );
          }
        }
      };
      const workers = 15;
      await Promise.all(
        Array.from({ length: workers }, async () => {
          for (let i = 0; i < 40; i++) await act();
        }),
      );

      const drift: string[] = [];
      for (const id of products) {
        const [row] = await db.query(
          `
          SELECT
            p."stockQuantity" AS stock,
            $2::int
            + (SELECT COALESCE(SUM((e->>'quantity')::int), 0) FROM inventory_deliveries d, jsonb_array_elements(d.items) e
               WHERE d.status = 'RECEIVED' AND e->>'productId' = $1)
            - (SELECT COALESCE(SUM((e->>'quantity')::int), 0) FROM inventory_returns r, jsonb_array_elements(r."returnedItems") e
               WHERE e->>'productId' = $1)
            + (SELECT COALESCE(SUM((e->>'quantity')::int), 0) FROM inventory_returns r, jsonb_array_elements(r."replacementItems") e
               WHERE r.status = 'RESOLVED' AND e->>'productId' = $1)
            - (SELECT COALESCE(SUM(i.quantity), 0) FROM order_items i JOIN orders o ON o.id = i."orderId"
               WHERE o.status <> 'VOID' AND i."productId" = $1)
            + (SELECT COALESCE(SUM((e->>'quantity')::int), 0) FROM orders o, jsonb_array_elements(o."returnedItems") e
               WHERE o."exchangedAt" IS NOT NULL AND o.status <> 'VOID' AND e->>'productId' = $1)
            + (SELECT COALESCE(SUM("openQuantity"), 0) FROM inventory_shortages WHERE "productId" = $1::uuid)
            + (SELECT COALESCE(SUM("countedQuantity" - "systemQuantity"), 0) FROM inventory_variance_counts
               WHERE status = 'APPLIED' AND "productId" = $1::uuid)
            AS expected
          FROM products p WHERE p.id = $1::uuid
          `,
          [id, options.stock],
        );
        if (Number(row.stock) !== Number(row.expected)) {
          drift.push(`stock ${row.stock}, documents say ${row.expected}`);
        }
      }
      return { drift, failures };
    }

    it.each([11, 12, 13])(
      'matches the documents after a storm on scarce stock (seed %i)',
      async (seed) => {
        expect(await storm({ seed, stock: 8, counts: false })).toEqual({
          drift: [],
          failures: [],
        });
      },
      60000,
    );

    it.each([21, 22, 23])(
      'matches the documents after a storm with counts (seed %i)',
      async (seed) => {
        expect(await storm({ seed, stock: 5000, counts: true })).toEqual({
          drift: [],
          failures: [],
        });
      },
      60000,
    );
  });
});
