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

  /** What a count screen shows, with the time the server read it. */
  const look = async (
    id: string,
  ): Promise<{ stockQuantity: number; readAt: string }> =>
    (await as('ADMIN').get(`/inventory-variances/stock/${id}`).expect(200))
      .body;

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
      ALTER TABLE orders DROP COLUMN "soldAt";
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

    it('refuses a payment that does not say which sale it belongs to', async () => {
      const order = sale([[await addProduct(5), 1]]);
      const payment = {
        posLocalId: randomUUID(),
        orderPosLocalId: order.posLocalId,
        terminalId: 'T-TEST',
        method: 'CASH',
        amount: 15,
        processedAt: new Date(),
      };
      const pay = async (extra: object) =>
        (
          await as('CASHIER')
            .post('/pos/sync', {
              terminalId: 'T-TEST',
              orders: [],
              payments: [{ ...payment, ...extra }],
              sentAt: new Date(),
            })
            .expect(200)
        ).body.results.payments[0];
      const saved = () =>
        db.query(
          `SELECT o."posLocalId" AS sale, p.amount::float AS amount
           FROM payments p JOIN orders o ON o.id = p."orderId"`,
        );
      await db.query('DELETE FROM payments');
      await sync(order);
      for (const missing of [
        { orderPosLocalId: undefined },
        { orderPosLocalId: null },
        { orderPosLocalId: '' },
      ]) {
        const result = await pay(missing);
        expect(result).toMatchObject({
          posLocalId: payment.posLocalId,
          status: 'ERROR',
        });
        // "WAITING" would make the register keep trying.
        expect(result.message).not.toContain('WAITING');
      }
      expect(await saved()).toEqual([]);
      expect((await pay({})).status).toBe('SUCCESS');
      // Without its own number it would pass for the payment saved above.
      expect((await pay({ posLocalId: undefined })).status).toBe('ERROR');
      expect((await pay({})).status).toBe('DUPLICATE');
      expect(await saved()).toEqual([{ sale: order.posLocalId, amount: 15 }]);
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

    const exchangeOf = (
      original: { posLocalId: string },
      returned: Array<[string, number]>,
      extra: object = {},
    ) =>
      sale([], {
        exchangeRef: original.posLocalId,
        originalPosLocalId: original.posLocalId,
        returnedItems: returned.map(([productId, quantity]) => ({
          productId,
          quantity,
        })),
        ...extra,
      });

    it('puts back what a second exchange returns, but no unit twice', async () => {
      const [a, b] = [await addProduct(5), await addProduct(5)];
      const original = sale([
        [a, 2],
        [b, 2],
      ]);
      const [{ serverId }] = await sync(original);
      await sync(exchangeOf(original, [[a, 1]]));
      // Another register returns the same unit again, and one more product.
      const second = exchangeOf(original, [
        [a, 2],
        [b, 1],
      ]);
      expect((await sync(second))[0].status).toBe('SUCCESS');
      expect([await stockOf(a), await stockOf(b)]).toEqual([5, 4]);
      await sync(second);
      expect((await sync(exchangeOf(original, [[a, 1]])))[0].status).toBe(
        'SUCCESS',
      );
      expect([await stockOf(a), await stockOf(b)]).toEqual([5, 4]);
      const exchanges = await db.query(
        `SELECT id FROM orders WHERE "exchangeRef" = (SELECT "orderNumber" FROM orders WHERE id = $1)`,
        [serverId],
      );
      expect(exchanges).toHaveLength(3);
      for (const { id } of [...exchanges, { id: serverId }]) {
        await as('ADMIN').post(`/orders/${id}/void`).expect(201);
      }
      expect([await stockOf(a), await stockOf(b)]).toEqual([5, 5]);
    });

    it.each([true, false])(
      'puts units back once when an exchange is reported directly and then uploaded (named: %s)',
      async (named) => {
        const id = await addProduct(10);
        const original = sale([[id, 5]]);
        const [{ serverId }] = await sync(original);
        const exchange = exchangeOf(original, [[id, 2]]);
        await as('CASHIER')
          .post(`/orders/${serverId}/exchange`, {
            newOrderPosLocalId: exchange.posLocalId,
            creditAmount: 30,
            returnedItems: [
              {
                productId: id,
                name: 'X',
                quantity: 2,
                unitPrice: 15,
                total: 30,
              },
            ],
          })
          .expect(201);
        if (!named) {
          // As saved by the version before returns named their exchange.
          await db.query(
            `UPDATE orders SET "returnedItems" = jsonb_build_array(("returnedItems"->0) - 'exchangePosLocalId') WHERE id = $1`,
            [serverId],
          );
        }
        await sync(exchange);
        expect(await stockOf(id)).toBe(7);
        await sync(exchangeOf(original, [[id, 1]]));
        expect(await stockOf(id)).toBe(8);
      },
    );

    describe('voiding an exchange', () => {
      const orderRow = async (posLocalId: string): Promise<any> =>
        (
          await db.query(`SELECT * FROM orders WHERE "posLocalId" = $1`, [
            posLocalId,
          ])
        )[0];
      const open = async (id: string) =>
        (await shortagesOf(id)).reduce(
          (sum: number, row) => sum + row.openQuantity,
          0,
        );
      const voidOrder = (id: string) =>
        as('ADMIN').post(`/orders/${id}/void`).expect(201);

      /** Sells units of `a`, then exchanges `back` of them for units of `b`. */
      async function exchanged(
        a: string,
        units: number,
        back: number,
        b: Array<[string, number]> = [],
      ) {
        const original = sale([[a, units]]);
        const [{ serverId: originalId }] = await sync(original);
        const exchange = {
          ...exchangeOf(original, [[a, back]]),
          items: sale(b).items,
        };
        const [{ serverId: exchangeId }] = await sync(exchange);
        return { original, originalId, exchange, exchangeId };
      }

      it('reopens the original sale, which can then be exchanged again', async () => {
        const [a, b] = [await addProduct(10), await addProduct(10)];
        const { original, originalId, exchange, exchangeId } = await exchanged(
          a,
          2,
          2,
          [[b, 1]],
        );
        expect([await stockOf(a), await stockOf(b)]).toEqual([10, 9]);

        await voidOrder(exchangeId);
        expect([await stockOf(a), await stockOf(b)]).toEqual([8, 10]);
        const reopened = await orderRow(original.posLocalId);
        expect(reopened).toMatchObject({
          status: 'SYNCED',
          exchangedAt: null,
          returnedItems: null,
        });
        const { body: found } = await as('CASHIER')
          .get('/orders/lookup')
          .query({ orderNumber: reopened.orderNumber })
          .expect(200);
        expect(found).toMatchObject({
          exchangedAt: null,
          exchangeChildOrderNumber: null,
          voidedExchangePosLocalIds: [exchange.posLocalId],
        });
        const { body: detail } = await as('ADMIN')
          .get(`/orders/${originalId}`)
          .expect(200);
        expect(detail.exchangeChild).toBeNull();

        const again = exchangeOf(original, [[a, 1]]);
        expect((await sync(again))[0].status).toBe('SUCCESS');
        expect(await stockOf(a)).toBe(9);
        const { body: after } = await as('CASHIER')
          .get('/orders/lookup')
          .query({ orderNumber: reopened.orderNumber })
          .expect(200);
        expect(after.exchangedAt).toBeTruthy();
        expect(after.exchangeChildOrderNumber).toBe(
          (await orderRow(again.posLocalId)).orderNumber,
        );
      });

      it('leaves stock and payments settled when the original is voided too', async () => {
        const [a, b] = [await addProduct(10), await addProduct(10)];
        const { original, originalId, exchangeId } = await exchanged(a, 3, 1, [
          [b, 2],
        ]);
        await voidOrder(exchangeId);
        expect([await stockOf(a), await stockOf(b)]).toEqual([7, 10]);
        await voidOrder(originalId);
        expect([await stockOf(a), await stockOf(b)]).toEqual([10, 10]);
        expect((await orderRow(original.posLocalId)).status).toBe('VOID');
      });

      it('records units that were sold in the meantime as short', async () => {
        const a = await addProduct(3);
        const { originalId, exchangeId } = await exchanged(a, 3, 3);
        expect(await stockOf(a)).toBe(3);
        await sell([[a, 2]]);

        await voidOrder(exchangeId);
        expect(await stockOf(a)).toBe(0);
        const [row] = await shortagesOf(a);
        expect(row).toMatchObject({
          orderId: originalId,
          quantitySold: 3,
          stockBefore: 1,
          shortageQuantity: 2,
          openQuantity: 2,
          status: 'PENDING',
          terminalName: 'Counter 1',
        });
        await voidOrder(originalId);
        expect([await stockOf(a), await open(a)]).toEqual([1, 0]);
      });

      it('opens the shortage of the original sale again', async () => {
        const a = await addProduct(2);
        const { exchangeId } = await exchanged(a, 5, 4);
        expect([await stockOf(a), await open(a)]).toEqual([1, 0]);
        await voidOrder(exchangeId);
        expect([await stockOf(a), await open(a)]).toEqual([0, 3]);
        expect((await shortagesOf(a))[0]).toMatchObject({
          quantitySold: 5,
          shortageQuantity: 3,
          status: 'PENDING',
          resolution: null,
        });
      });

      it.each([true, false])(
        'keeps a count right that was made before the void (saved before it: %s)',
        async (savedBefore) => {
          // The shelf had 5 when the system said 2. All were sold, 4 came back.
          const a = await addProduct(2);
          const { originalId, exchangeId } = await exchanged(a, 5, 4);
          const { stockQuantity, readAt } = await look(a);
          const saveCount = () =>
            as('ADMIN')
              .post('/inventory-variances', {
                items: [
                  {
                    productId: a,
                    countedQuantity: 4,
                    systemQuantity: stockQuantity,
                    stockReadAt: readAt,
                  },
                ],
              })
              .expect(201);
          if (savedBefore) await saveCount();
          await voidOrder(exchangeId);
          if (!savedBefore) await saveCount();
          await as('ADMIN')
            .post('/inventory-variances/apply', { productIds: [a] })
            .expect(201);
          expect([await stockOf(a), await open(a)]).toEqual([0, 0]);
          await voidOrder(originalId);
          expect(await stockOf(a)).toBe(5);
        },
      );

      it('undoes only its own part when a sale was exchanged twice', async () => {
        const [a, b] = [await addProduct(5), await addProduct(5)];
        const original = sale([
          [a, 2],
          [b, 2],
        ]);
        await sync(original);
        const [{ serverId: first }] = await sync(
          exchangeOf(original, [[a, 1]]),
        );
        const later = exchangeOf(original, [[b, 2]]);
        const [{ serverId: second }] = await sync(later);
        expect([await stockOf(a), await stockOf(b)]).toEqual([4, 5]);

        await voidOrder(first);
        expect([await stockOf(a), await stockOf(b)]).toEqual([3, 5]);
        const between = await orderRow(original.posLocalId);
        expect(between.exchangedAt).toBeTruthy();
        expect(between.returnedItems).toMatchObject([
          { productId: b, exchangePosLocalId: later.posLocalId },
        ]);
        await voidOrder(second);
        expect([await stockOf(a), await stockOf(b)]).toEqual([3, 3]);
        expect((await orderRow(original.posLocalId)).exchangedAt).toBeNull();
      });

      it('comes before voiding the original, which would refund it twice', async () => {
        const [a, b] = [await addProduct(10), await addProduct(10)];
        const { originalId, exchangeId } = await exchanged(a, 2, 2, [[b, 1]]);
        const { orderNumber } = (
          await db.query(`SELECT "orderNumber" FROM orders WHERE id = $1`, [
            exchangeId,
          ])
        )[0];
        const { body } = await as('ADMIN')
          .post(`/orders/${originalId}/void`)
          .expect(400);
        expect(body.message).toContain(orderNumber);
        expect([await stockOf(a), await stockOf(b)]).toEqual([10, 9]);
        await voidOrder(exchangeId);
        await voidOrder(originalId);
        expect([await stockOf(a), await stockOf(b)]).toEqual([10, 10]);
      });

      it('leaves an original that was voided before alone', async () => {
        const [a, b] = [await addProduct(10), await addProduct(10)];
        const original = sale([[a, 2]]);
        const [{ serverId: originalId }] = await sync(original);
        await voidOrder(originalId);
        // The register was offline and exchanged it in the meantime.
        const [{ serverId: exchangeId }] = await sync({
          ...exchangeOf(original, [[a, 1]]),
          items: sale([[b, 1]]).items,
        });
        await voidOrder(exchangeId);
        expect([await stockOf(a), await stockOf(b)]).toEqual([10, 10]);
        expect((await orderRow(original.posLocalId)).status).toBe('VOID');
      });

      it('handles exchanges saved before returns named theirs', async () => {
        const a = await addProduct(10);
        const { original, exchangeId } = await exchanged(a, 3, 2);
        await db.query(
          `UPDATE orders SET "returnedItems" = jsonb_build_array(("returnedItems"->0) - 'exchangePosLocalId') WHERE "posLocalId" = $1`,
          [original.posLocalId],
        );
        await voidOrder(exchangeId);
        expect(await stockOf(a)).toBe(7);
        expect((await orderRow(original.posLocalId)).exchangedAt).toBeNull();
      });

      it('ignores a late report of the voided exchange', async () => {
        const a = await addProduct(10);
        const { original, originalId, exchange, exchangeId } = await exchanged(
          a,
          3,
          2,
        );
        await voidOrder(exchangeId);
        await as('CASHIER')
          .post(`/orders/${originalId}/exchange`, {
            newOrderPosLocalId: exchange.posLocalId,
            creditAmount: 30,
            returnedItems: [
              {
                productId: a,
                name: 'X',
                quantity: 2,
                unitPrice: 15,
                total: 30,
              },
            ],
          })
          .expect(400);
        expect((await sync(exchange))[0].status).toBe('DUPLICATE');
        expect(await stockOf(a)).toBe(7);
        expect((await orderRow(original.posLocalId)).exchangedAt).toBeNull();
      });

      it('moves nothing for a product that is unlimited', async () => {
        const a = await addProduct(0, { infinite: true });
        const { original, exchangeId } = await exchanged(a, 3, 2);
        await voidOrder(exchangeId);
        expect([await stockOf(a), await open(a)]).toEqual([0, 0]);
        expect((await orderRow(original.posLocalId)).exchangedAt).toBeNull();
      });

      it('stays right when both sales are voided at once, repeatedly', async () => {
        for (let round = 0; round < 6; round++) {
          const [a, b] = [await addProduct(10), await addProduct(10)];
          const { originalId, exchangeId } = await exchanged(a, 3, 2, [[b, 1]]);
          const results = await Promise.all(
            [exchangeId, originalId, exchangeId, originalId].map((id) =>
              as('ADMIN').post(`/orders/${id}/void`),
            ),
          );
          const voided = results.filter(({ status }) => status === 201).length;
          expect(results.map(({ status }) => status)).not.toContain(500);
          // The original may have been refused while its exchange stood.
          if (voided === 1) await voidOrder(originalId);
          else expect(voided).toBe(2);
          expect([await stockOf(a), await stockOf(b)]).toEqual([10, 10]);
        }
      });
    });

    describe('receipt numbers', () => {
      let next = Date.now() * 1000;
      const printed = () => `ORD-${next++}`;
      const lookup = (orderNumber: string, extra: object = {}) =>
        as('CASHIER')
          .get('/orders/lookup')
          .query({ orderNumber, ...extra });

      it('finds a sale by the number printed on its receipt', async () => {
        const id = await addProduct(10);
        const order = sale([[id, 2]], { orderNumber: printed() });
        const [{ serverId }] = await sync(order);
        const { body } = await lookup(order.orderNumber).expect(200);
        expect(body).toMatchObject({
          id: serverId,
          orderNumber: order.orderNumber,
          posLocalId: order.posLocalId,
          exchangeChildOrderNumber: null,
        });
        expect(body.items).toHaveLength(1);
      });

      it('shows an exchange made on another register', async () => {
        const id = await addProduct(10);
        const order = sale([[id, 2]], { orderNumber: printed() });
        await sync(order);
        const exchange = exchangeOf(order, [[id, 1]], {
          orderNumber: printed(),
        });
        await sync(exchange);
        const { body } = await lookup(order.orderNumber).expect(200);
        expect(body.exchangedAt).toBeTruthy();
        expect(body.exchangeChildOrderNumber).toBe(exchange.orderNumber);
      });

      it('saves both sales when two registers print the same number', async () => {
        const id = await addProduct(10);
        const orderNumber = printed();
        const first = sale([[id, 1]], { orderNumber });
        const second = sale([[id, 2]], { orderNumber });
        const saved = await Promise.all([sync(first), sync(second)]);
        expect(saved.map(([result]) => result.status)).toEqual([
          'SUCCESS',
          'SUCCESS',
        ]);
        expect(await stockOf(id)).toBe(7);
        // Each register still finds its own sale, whoever got the number.
        for (const order of [first, second]) {
          const { posLocalId } = order;
          const { body } = await lookup(orderNumber, { posLocalId });
          expect(body.posLocalId).toBe(posLocalId);
        }
        // An exchange belongs to the sale it names, not to the shared number.
        const exchange = exchangeOf(second, [[id, 2]], {
          exchangeRef: orderNumber,
        });
        await sync(exchange);
        const { body } = await lookup(orderNumber, {
          posLocalId: second.posLocalId,
        });
        expect(body.exchangedAt).toBeTruthy();
        expect(await stockOf(id)).toBe(9);
      });

      it('saves one sale when it is uploaded several times at once', async () => {
        const id = await addProduct(10);
        const order = sale([[id, 2]], { orderNumber: printed() });
        const results = await Promise.all(
          Array.from({ length: 6 }, () => sync(order)),
        );
        expect(new Set(results.map(([result]) => result.serverId)).size).toBe(
          1,
        );
        expect(await stockOf(id)).toBe(8);
        const { body } = await lookup(order.orderNumber).expect(200);
        expect(body.posLocalId).toBe(order.posLocalId);
      });

      it.each([undefined, 'LOCAL', 'ORD-1', "ORD-'; --", 42, null])(
        'gives the sale a number when the register sends %p',
        async (orderNumber) => {
          const id = await addProduct(10);
          const [result] = await sync(sale([[id, 1]], { orderNumber }));
          expect(result.status).toBe('SUCCESS');
          const [row] = await db.query(
            `SELECT "orderNumber" FROM orders WHERE id = $1`,
            [result.serverId],
          );
          expect(row.orderNumber).toMatch(/^ORD-[0-9A-Z]{14}$/);
        },
      );

      it('finds receipts printed before registers sent their number', async () => {
        const id = await addProduct(10);
        // The old number was the moment of the sale in milliseconds.
        const at = Date.now() - 3 * 86_400_000;
        const order = sale([[id, 1]], {
          completedAt: new Date(at + 1).toISOString(),
        });
        await sync(order);
        const { body } = await lookup(`ORD-${at}`).expect(200);
        expect(body.posLocalId).toBe(order.posLocalId);
        await lookup(`ORD-${at - 60_000}`).expect(404);

        // Two sales that close together cannot be told apart.
        await sync(
          sale([[id, 1]], { completedAt: new Date(at + 2).toISOString() }),
        );
        await lookup(`ORD-${at}`).expect(404);
      });

      it('never opens a sale of another store', async () => {
        const [{ id: otherOrg }] = await db.query(
          `INSERT INTO organizations (name, slug) VALUES ('Other', $1) RETURNING id`,
          [randomUUID()],
        );
        const at = Date.now() - 5 * 86_400_000;
        const shared = printed();
        const theirs = randomUUID();
        for (const [number, posLocalId, completedAt] of [
          [shared, theirs, new Date()],
          ['ORD-THEIRS', randomUUID(), new Date(at)],
        ]) {
          await db.query(
            `INSERT INTO orders ("orderNumber", "posLocalId", "organizationId", subtotal, "taxAmount", "totalAmount", "completedAt")
             VALUES ($1, $2, $3, 1, 0, 1, $4)`,
            [number, posLocalId, otherOrg, completedAt],
          );
        }
        await lookup(shared).expect(404);
        await lookup(shared, { posLocalId: theirs }).expect(404);
        await lookup(`ORD-${at}`).expect(404);

        // The same number in this store opens this store's sale.
        const id = await addProduct(10);
        const order = sale([[id, 1]], { orderNumber: shared });
        await sync(order);
        const { body } = await lookup(shared).expect(200);
        expect(body.posLocalId).toBe(order.posLocalId);
      });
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
        const { stockQuantity, readAt } = await look(id);
        await sell([[id, 2]]);
        await resolve({
          countedQuantity: 8,
          systemQuantity: stockQuantity,
          stockReadAt: readAt,
        }).expect(201);
        expect(await stockOf(id)).toBe(6);
      });

      it('does the same for a page that only knows how long ago it opened', async () => {
        const { id, resolve } = await short(0, 3);
        const pause = () => new Promise((done) => setTimeout(done, 500));
        await pause();
        const opened = Date.now();
        // Such a page is only as exact as its request is fast.
        await pause();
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

      it('does not take off an older sale uploaded while counting', async () => {
        const { id, resolve } = await short(5, 6);
        await as('ADMIN')
          .post('/inventory-deliveries', delivery([[id, 20]]))
          .expect(201);
        const seen = await look(id);
        await sync(
          sale([[id, 2]], {
            completedAt: new Date(Date.now() - 300_000).toISOString(),
          }),
        );
        await resolve({
          countedQuantity: 17,
          systemQuantity: seen.stockQuantity,
          stockReadAt: seen.readAt,
        }).expect(201);
        expect(await stockOf(id)).toBe(17);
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

    it('will not dismiss units a waiting count still has to take off', async () => {
      const id = await addProduct(0);
      const { stockQuantity, readAt } = await look(id);
      await as('ADMIN')
        .post('/inventory-variances', {
          items: [
            {
              productId: id,
              countedQuantity: 10,
              systemQuantity: stockQuantity,
              stockReadAt: readAt,
            },
          ],
        })
        .expect(201);
      await sell([[id, 3]]);
      const [{ id: shortageId }] = await shortagesOf(id);
      const dismiss = () =>
        as('ADMIN').post(`/inventory-shortages/${shortageId}/dismiss`);

      const refused = await dismiss().expect(400);
      expect(refused.body.message).toMatch(/saved count waiting/);
      expect((await shortagesOf(id))[0]).toMatchObject({
        status: 'PENDING',
        openQuantity: 3,
      });

      await as('ADMIN')
        .post('/inventory-variances/apply', { productIds: [id] })
        .expect(201);
      expect(await stockOf(id)).toBe(7);
      await dismiss().expect(201);
      expect(await stockOf(id)).toBe(7);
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

    it.each(['void', 'exchange', 'uploaded exchange'])(
      'keeps units returned by a %s while a count is waiting',
      async (kind) => {
        const id = await addProduct(4);
        const original = sale([[id, 10]]);
        const [{ serverId }] = await sync(original);
        await count(id, 3, 0);
        if (kind === 'void') {
          await as('ADMIN').post(`/orders/${serverId}/void`).expect(201);
        } else if (kind === 'exchange') {
          await as('CASHIER')
            .post(`/orders/${serverId}/exchange`, {
              newOrderPosLocalId: randomUUID(),
              creditAmount: 150,
              returnedItems: [
                {
                  productId: id,
                  name: 'X',
                  quantity: 10,
                  unitPrice: 15,
                  total: 150,
                },
              ],
            })
            .expect(201);
        } else {
          await new Promise((done) => setTimeout(done, 50));
          await sync(
            sale([], {
              exchangeRef: original.posLocalId,
              originalPosLocalId: original.posLocalId,
              returnedItems: [{ productId: id, quantity: 10 }],
            }),
          );
        }
        // Until the count is applied, stock only has the units it gave.
        expect(await stockOf(id)).toBe(4);
        await applyCount(id);
        expect(await stockOf(id)).toBe(13);
      },
    );

    /** A count typed a while ago that only reaches the server now. */
    const saveLate = (
      id: string,
      countedQuantity: number,
      seen: { stockQuantity: number; readAt: string },
    ) =>
      as('ADMIN')
        .post('/inventory-variances', {
          items: [
            {
              productId: id,
              countedQuantity,
              systemQuantity: seen.stockQuantity,
              stockReadAt: seen.readAt,
            },
          ],
        })
        .expect(201);

    it('does not take off an offline sale that arrives before the count is saved', async () => {
      const id = await addProduct(10);
      const seen = await look(id);
      await sync(sale([[id, 2]], minutesAgo(5)));
      await sell([[id, 1]]);
      await saveLate(id, 8, seen);
      await applyCount(id);
      expect(await stockOf(id)).toBe(7);
    });

    it('does the same for a page that only knows how long ago it read stock', async () => {
      const id = await addProduct(10);
      const typedAt = Date.now();
      await new Promise((done) => setTimeout(done, 200));
      await sync(sale([[id, 2]], minutesAgo(5)));
      await as('ADMIN')
        .post('/inventory-variances', {
          items: [
            {
              productId: id,
              countedQuantity: 8,
              systemQuantity: 10,
              countedAgoMs: Date.now() - typedAt,
            },
          ],
        })
        .expect(201);
      await applyCount(id);
      expect(await stockOf(id)).toBe(8);
    });

    it('does the same for an offline sale that ran out of stock', async () => {
      const id = await addProduct(1);
      const seen = await look(id);
      await sync(sale([[id, 4]], minutesAgo(5)));
      await saveLate(id, 6, seen);
      await applyCount(id);
      expect(await stockOf(id)).toBe(6);
      expect((await shortagesOf(id))[0].openQuantity).toBe(0);
    });

    it('does the same for returns and voids that arrive before the count is saved', async () => {
      const id = await addProduct(2);
      const early = sale([[id, 5]], minutesAgo(10));
      const [, { serverId }] = await sync(
        early,
        sale([[id, 3]], minutesAgo(9)),
      );
      const seen = await look(id);
      // Back on the shelf before it was counted as 6, but uploaded since.
      await sync(
        sale([], {
          ...minutesAgo(5),
          exchangeRef: early.posLocalId,
          originalPosLocalId: early.posLocalId,
          returnedItems: [{ productId: id, quantity: 5 }],
        }),
      );
      // Brought back after it was counted.
      await as('ADMIN').post(`/orders/${serverId}/void`).expect(201);
      await saveLate(id, 6, seen);
      await applyCount(id);
      expect(await stockOf(id)).toBe(9);
    });

    it('leaves out a late sale that an applied count already took off', async () => {
      const id = await addProduct(10);
      await count(id, 8, 10);
      await applyCount(id);
      const seen = await look(id);
      await sync(sale([[id, 2]], minutesAgo(5)));
      await saveLate(id, 7, seen);
      await applyCount(id);
      expect(await stockOf(id)).toBe(7);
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

    it('does not take off an older sale uploaded after the PDF was printed', async () => {
      const id = await addProduct(12);
      const printedAt = await serverTime();
      await sync(sale([[id, 2]], minutesAgo(5)));
      await importPdf(id, 10, 12, printedAt);
      expect(await stockOf(id)).toBe(10);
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
        const exchanges: Array<{ local: string; of: (typeof sold)[number] }> =
          [];
        const mistyped: Array<{ path: string; units: number }> = [];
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
        const correct = async () => {
          const [wrong] = mistyped.splice(random(mistyped.length), 1);
          const items = delivery([[id, wrong.units]]).items;
          const response = await as('ADMIN').put(wrong.path, { items });
          // Refused while fewer are in stock. A count puts that right.
          if (response.status !== 200) mistyped.push(wrong);
          log.push(`correct to ${wrong.units}: ${response.status}`);
        };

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
            const exchange = sale([], {
              ...time,
              exchangeRef: back.local,
              originalPosLocalId: back.local,
              returnedItems: [{ productId: id, quantity: back.quantity }],
            });
            exchanges.push({ local: exchange.posLocalId, of: back });
            register.waiting.push(exchange);
            log.push(`exchange ${back.quantity}`);
          } else if (kind < 60) {
            const undone = exchanges.findIndex(
              ({ local, of }) => synced.has(local) && of.quantity <= shelf,
            );
            if (undone >= 0 && random(2) === 0) {
              // The customer takes the returned units again.
              const [{ local, of }] = exchanges.splice(undone, 1);
              shelf -= of.quantity;
              sold.push(of);
              await as('ADMIN')
                .post(`/orders/${synced.get(local)}/void`)
                .expect(201);
              log.push(`void exchange ${of.quantity}`);
              continue;
            }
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
            // Some are typed in too high and corrected later.
            const extra = random(2) * (1 + random(6));
            const { body } = await as('ADMIN')
              .post('/inventory-deliveries', delivery([[id, quantity + extra]]))
              .expect(201);
            const path = `/inventory-deliveries/${body.id}`;
            if (extra > 0) mistyped.push({ path, units: quantity });
            log.push(`deliver ${quantity}+${extra}`);
          } else if (kind < 82) {
            await count(id, shelf, await stockOf(id));
            counted = true;
            log.push(`count ${shelf}`);
          } else if (kind < 92 && kind >= 88 && mistyped.length > 0) {
            await correct();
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
        await pause();
        while (mistyped.length > 0) await correct();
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

    /**
     * The same idea where stock runs out often. Counts are saved a while
     * after they were typed, and there is no fresh count at the end to hide
     * an earlier mistake. Steps are far enough apart that a slow request does
     * not move a sale past a count. A count that works out below zero is saved as 0, so
     * these seeds are ones where that does not happen.
     */
    it('stays at the real shelf when stock keeps running out', async () => {
      const day = async (seed: number) => {
        let state = seed * 7919 + 13;
        const random = (n: number) => {
          state = (state * 1103515245 + 12345) % 2147483648;
          return Math.floor((state / 2147483648) * n);
        };
        const pause = () => new Promise((done) => setTimeout(done, 60));
        const system = random(4);
        const id = await addProduct(system);
        let shelf = system + 15 + random(20);
        const registers = [0, 1, 2].map(() => ({
          clock: (random(1200) - 600) * 1000,
          waiting: [] as Array<Record<string, any>>,
        }));
        const sold: Array<{ local: string; quantity: number }> = [];
        const exchanges: Array<{ local: string; of: (typeof sold)[number] }> =
          [];
        const mistyped: Array<{ path: string; units: number }> = [];
        const synced = new Map<string, string>();
        const log: string[] = [];
        let typed: {
          counted: number;
          seen: Awaited<ReturnType<typeof look>>;
        } | null = null;
        let waiting = false;
        let counted = false;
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
            if (row.status === 'SUCCESS')
              synced.set(row.posLocalId, row.serverId);
            else
              register.waiting.push(
                orders.find((order) => order.posLocalId === row.posLocalId)!,
              );
          }
          log.push(`upload ${orders.length}`);
        };
        const save = async () => {
          await saveLate(id, typed!.counted, typed!.seen);
          log.push(`save ${typed!.counted}`);
          typed = null;
          waiting = counted = true;
        };
        const apply = async () => {
          await applyCount(id);
          waiting = false;
          log.push('apply');
        };

        const correct = async () => {
          const [wrong] = mistyped.splice(random(mistyped.length), 1);
          const items = delivery([[id, wrong.units]]).items;
          const response = await as('ADMIN').put(wrong.path, { items });
          // Refused while fewer are in stock. A count puts that right.
          if (response.status !== 200) mistyped.push(wrong);
          log.push(`correct to ${wrong.units}: ${response.status}`);
        };

        for (let step = 0; step < 40; step++) {
          await pause();
          const register = registers[random(3)];
          const time = {
            completedAt: new Date(Date.now() + register.clock).toISOString(),
          };
          const kind = random(100);
          if (kind < 40 && shelf > 0) {
            const quantity = 1 + random(Math.min(4, shelf));
            shelf -= quantity;
            const order = sale([[id, quantity]], time);
            sold.push({ local: order.posLocalId, quantity });
            register.waiting.push(order);
            log.push(`sell ${quantity}`);
            if (random(2) === 0) await upload(register);
          } else if (kind < 50 && sold.length > 0) {
            const [back] = sold.splice(random(sold.length), 1);
            shelf += back.quantity;
            const exchange = sale([], {
              ...time,
              exchangeRef: back.local,
              originalPosLocalId: back.local,
              returnedItems: [{ productId: id, quantity: back.quantity }],
            });
            exchanges.push({ local: exchange.posLocalId, of: back });
            register.waiting.push(exchange);
            log.push(`exchange ${back.quantity}`);
          } else if (kind < 60) {
            const undone = exchanges.findIndex(
              ({ local, of }) => synced.has(local) && of.quantity <= shelf,
            );
            if (undone >= 0 && random(2) === 0) {
              // The customer takes the returned units again.
              const [{ local, of }] = exchanges.splice(undone, 1);
              shelf -= of.quantity;
              sold.push(of);
              await as('ADMIN')
                .post(`/orders/${synced.get(local)}/void`)
                .expect(201);
              log.push(`void exchange ${of.quantity}`);
              continue;
            }
            const index = sold.findIndex((entry) => synced.has(entry.local));
            if (index < 0) continue;
            const [back] = sold.splice(index, 1);
            shelf += back.quantity;
            await as('ADMIN')
              .post(`/orders/${synced.get(back.local)}/void`)
              .expect(201);
            log.push(`void ${back.quantity}`);
          } else if (kind < 66) {
            const quantity = 1 + random(8);
            shelf += quantity;
            // Some are typed in too high and corrected later.
            const extra = random(2) * (1 + random(6));
            const { body } = await as('ADMIN')
              .post('/inventory-deliveries', delivery([[id, quantity + extra]]))
              .expect(201);
            const path = `/inventory-deliveries/${body.id}`;
            if (extra > 0) mistyped.push({ path, units: quantity });
            log.push(`deliver ${quantity}+${extra}`);
          } else if (kind < 82) {
            if (typed) {
              await save();
            } else {
              typed = { counted: shelf, seen: await look(id) };
              log.push(`type ${shelf}`);
            }
          } else if (kind >= 94 && mistyped.length > 0 && !typed) {
            await correct();
          } else if (kind < 90 && waiting && !typed) {
            await apply();
          } else {
            await upload(register);
          }
        }
        if (typed) await save();
        for (let round = 0; round < 3; round++) {
          for (const register of registers) await upload(register);
        }
        if (waiting) await apply();
        for (let left = mistyped.length; left > 0; left--) await correct();
        // One that is still refused adds units the shelf never had.
        if (!counted || mistyped.length > 0) return null;
        const open = (await shortagesOf(id)).reduce(
          (sum, row) => sum + row.openQuantity,
          0,
        );
        const difference = (await stockOf(id)) - open - shelf;
        return difference === 0 ? null : { seed, difference, log };
      };

      const wrong: unknown[] = [];
      for (let seed = 1; seed <= 32; seed += 8) {
        const days = Array.from({ length: 8 }, (_, i) => day(seed + i));
        wrong.push(...(await Promise.all(days)).filter(Boolean));
      }
      expect(wrong).toEqual([]);
    }, 120000);
  });

  describe('back office', () => {
    const receive = async (id: string, units: number, extra = {}) =>
      (
        await as('ADMIN')
          .post('/inventory-deliveries', delivery([[id, units]], extra))
          .expect(201)
      ).body.id as string;
    const change = (deliveryId: string, body: object) =>
      as('ADMIN').put(`/inventory-deliveries/${deliveryId}`, body);
    async function remove(kind: string, recordId: string) {
      await as('ADMIN').del(`/${kind}/${recordId}`).expect(200);
      await as('ADMIN').del(`/${kind}/${recordId}/permanent`).expect(200);
    }
    const giveBack = async (id: string, quantity: number) =>
      (
        await as('ADMIN')
          .post('/inventory-returns', {
            supplierId,
            returnedItems: [
              {
                productId: id,
                productName: 'X',
                quantity,
                unitCost: 10,
                totalCost: quantity * 10,
              },
            ],
          })
          .expect(201)
      ).body.id as string;
    async function countShelf(id: string, counted: number, apply = true) {
      const { stockQuantity, readAt } = await look(id);
      await as('ADMIN')
        .post('/inventory-variances', {
          items: [
            {
              productId: id,
              countedQuantity: counted,
              systemQuantity: stockQuantity,
              stockReadAt: readAt,
            },
          ],
        })
        .expect(201);
      if (apply) await applyCount(id);
    }
    const applyCount = (id: string) =>
      as('ADMIN')
        .post('/inventory-variances/apply', { productIds: [id] })
        .expect(201);

    describe('undoing a delivery or return that was counted since', () => {
      it.each(['applied', 'waiting'])(
        'keeps the counted stock when a delivery is deleted (count %s)',
        async (state) => {
          const id = await addProduct(20);
          const deliveryId = await receive(id, 10);
          await countShelf(id, 25, state === 'applied');
          await remove('inventory-deliveries', deliveryId);
          if (state === 'waiting') {
            expect(await stockOf(id)).toBe(20);
            await applyCount(id);
          }
          expect(await stockOf(id)).toBe(25);
        },
      );

      it('takes the units off when the waiting count is cleared', async () => {
        const id = await addProduct(20);
        const deliveryId = await receive(id, 10);
        await countShelf(id, 25, false);
        await change(deliveryId, { status: 'PENDING' }).expect(200);
        const [{ id: countId }] = await db.query(
          `SELECT id FROM inventory_variance_counts WHERE "productId" = $1`,
          [id],
        );
        await as('ADMIN').del(`/inventory-variances/${countId}`).expect(204);
        expect(await stockOf(id)).toBe(20);
        await change(deliveryId, { status: 'RECEIVED' }).expect(200);
        expect(await stockOf(id)).toBe(30);
      });

      it.each(['applied', 'waiting', 'applied in between'])(
        'moves nothing when a delivery is changed and changed back (count %s)',
        async (state) => {
          const id = await addProduct(20);
          const deliveryId = await receive(id, 10);
          await countShelf(id, 25, state === 'applied');
          const items = (units: number) => ({
            items: delivery([[id, units]]).items,
          });
          for (const [there, back] of [
            [{ status: 'PENDING' }, { status: 'RECEIVED' }],
            [items(4), items(10)],
          ]) {
            await change(deliveryId, there).expect(200);
            if (state === 'applied in between') {
              await as('ADMIN').post('/inventory-variances/apply', {
                productIds: [id],
              });
            }
            await change(deliveryId, back).expect(200);
          }
          if (state === 'waiting') await applyCount(id);
          expect(await stockOf(id)).toBe(25);
        },
      );

      it('still moves what came in after the count', async () => {
        const id = await addProduct(20);
        const deliveryId = await receive(id, 10);
        await countShelf(id, 25);
        const later = await receive(id, 6);
        const save = (units: number) =>
          change(deliveryId, { items: delivery([[id, units]]).items }).expect(
            200,
          );
        await save(13);
        expect(await stockOf(id)).toBe(34);
        await save(11);
        expect(await stockOf(id)).toBe(32);
        await save(8);
        expect(await stockOf(id)).toBe(31);
        await remove('inventory-deliveries', later);
        expect(await stockOf(id)).toBe(25);
        await remove('inventory-deliveries', deliveryId);
        expect(await stockOf(id)).toBe(25);
      });

      it('adds a delivery that was not there yet when it was counted', async () => {
        const id = await addProduct(20);
        const deliveryId = await receive(id, 10);
        await change(deliveryId, { status: 'PENDING' }).expect(200);
        await countShelf(id, 25);
        await change(deliveryId, { status: 'RECEIVED' }).expect(200);
        expect(await stockOf(id)).toBe(35);
      });

      it('does the same for supplier returns and their replacements', async () => {
        const id = await addProduct(20);
        const returnId = await giveBack(id, 6);
        await as('ADMIN')
          .put(`/inventory-returns/${returnId}/resolve`, {
            resolutionType: 'REPLACEMENT',
            replacementItems: [
              {
                productId: id,
                productName: 'X',
                quantity: 4,
                unitCost: 10,
                totalCost: 40,
              },
            ],
          })
          .expect(200);
        const settled = await giveBack(id, 3);
        const settling = await receive(id, 1, {
          returnResolutions: [
            {
              returnId: settled,
              action: 'FULFILL',
              replacementItems: [
                {
                  productId: id,
                  productName: 'X',
                  quantity: 3,
                  unitCost: 10,
                  totalCost: 30,
                },
              ],
            },
          ],
        });
        await countShelf(id, 25);
        await remove('inventory-deliveries', settling);
        expect(await stockOf(id)).toBe(25);
        await as('ADMIN')
          .put(`/inventory-returns/${returnId}/unresolve`)
          .expect(200);
        expect(await stockOf(id)).toBe(25);
        for (const record of [returnId, settled]) {
          await remove('inventory-returns', record);
          expect(await stockOf(id)).toBe(25);
        }
      });

      it('does it for records saved before this was written down', async () => {
        const id = await addProduct(20);
        const before = await receive(id, 10);
        await countShelf(id, 25);
        const after = await receive(id, 5);
        await db.query(
          `UPDATE inventory_deliveries SET "stockAdded" = NULL WHERE id = ANY($1)`,
          [[before, after]],
        );
        await remove('inventory-deliveries', before);
        expect(await stockOf(id)).toBe(30);
        await remove('inventory-deliveries', after);
        expect(await stockOf(id)).toBe(25);
      });
    });

    describe('products that were unlimited for a while', () => {
      const setUnlimited = (id: string, infiniteStock: boolean) =>
        as('ADMIN').put(`/products/${id}`, { infiniteStock }).expect(200);
      /** Starts tracking again, with a count of what is on the shelf. */
      async function track(id: string, counted: number) {
        await setUnlimited(id, false);
        await countShelf(id, counted);
        expect(await stockOf(id)).toBe(counted);
      }
      it('does not subtract a delivery that never added stock', async () => {
        const id = await addProduct(0, { infinite: true });
        const deliveryId = await receive(id, 10);
        await track(id, 50);
        await remove('inventory-deliveries', deliveryId);
        expect(await stockOf(id)).toBe(50);
      });

      it.each([
        ['a smaller quantity', { items: 4 }],
        ['the product removed', { items: 0 }],
        ['a new note', { notes: 'x' }],
        ['another status', { status: 'PENDING' }],
      ])('leaves stock alone when it is saved with %s', async (_, edit) => {
        const id = await addProduct(0, { infinite: true });
        const other = await addProduct(0);
        const deliveryId = await receive(id, 10);
        await track(id, 50);
        const body =
          'items' in edit
            ? {
                items: delivery([[edit.items ? id : other, edit.items || 1]])
                  .items,
              }
            : edit;
        await change(deliveryId, body).expect(200);
        expect(await stockOf(id)).toBe(50);
        await remove('inventory-deliveries', deliveryId);
        expect([await stockOf(id), await stockOf(other)]).toEqual([50, 0]);
      });

      it('takes back only the units that were added after tracking started', async () => {
        const id = await addProduct(0, { infinite: true });
        const deliveryId = await receive(id, 10);
        await track(id, 50);
        const save = (units: number) =>
          change(deliveryId, { items: delivery([[id, units]]).items }).expect(
            200,
          );
        await save(12);
        expect(await stockOf(id)).toBe(52);
        await save(5);
        expect(await stockOf(id)).toBe(50);
        // The same units again: the count had them.
        await save(10);
        expect(await stockOf(id)).toBe(50);
        await save(12);
        expect(await stockOf(id)).toBe(52);
        await remove('inventory-deliveries', deliveryId);
        expect(await stockOf(id)).toBe(50);
      });

      it('still reverses a delivery received while it was tracked', async () => {
        const id = await addProduct(20);
        const deliveryId = await receive(id, 10);
        await setUnlimited(id, true);
        await receive(id, 7);
        await setUnlimited(id, false);
        expect(await stockOf(id)).toBe(30);
        await remove('inventory-deliveries', deliveryId);
        expect(await stockOf(id)).toBe(20);
      });

      it('adds a delivery once when it was reopened while unlimited', async () => {
        const id = await addProduct(20);
        const deliveryId = await receive(id, 10);
        await setUnlimited(id, true);
        await change(deliveryId, { status: 'PENDING' }).expect(200);
        await track(id, 20);
        await change(deliveryId, { status: 'RECEIVED' }).expect(200);
        expect(await stockOf(id)).toBe(30);
        await remove('inventory-deliveries', deliveryId);
        expect(await stockOf(id)).toBe(20);
      });

      it('does the same for supplier returns and their replacements', async () => {
        const id = await addProduct(0, { infinite: true });
        const made = await giveBack(id, 6);
        const replaced = await giveBack(id, 5);
        const items = [
          { productId: id, productName: 'X', quantity: 5, unitCost: 10 },
        ];
        await as('ADMIN')
          .put(`/inventory-returns/${replaced}/resolve`, {
            resolutionType: 'REPLACEMENT',
            replacementItems: items.map((item) => ({ ...item, totalCost: 50 })),
          })
          .expect(200);
        const settled = await giveBack(id, 3);
        const settling = await receive(id, 1, {
          returnResolutions: [
            {
              returnId: settled,
              action: 'FULFILL',
              replacementItems: [{ ...items[0], quantity: 3, totalCost: 30 }],
            },
          ],
        });
        await track(id, 50);

        await as('ADMIN')
          .put(`/inventory-returns/${replaced}/unresolve`)
          .expect(200);
        expect(await stockOf(id)).toBe(50);
        await remove('inventory-deliveries', settling);
        expect(await stockOf(id)).toBe(50);
        for (const returnId of [made, replaced, settled]) {
          await remove('inventory-returns', returnId);
          expect(await stockOf(id)).toBe(50);
        }
      });

      it('works out what records saved before this moved', async () => {
        const id = await addProduct(0, { infinite: true });
        const unlimited = await receive(id, 10);
        const returned = await giveBack(id, 6);
        await track(id, 50);
        const tracked = await receive(id, 8);
        const returnedLater = await giveBack(id, 2);
        expect(await stockOf(id)).toBe(56);
        await db.query(
          `UPDATE inventory_deliveries SET "stockAdded" = NULL WHERE id = ANY($1)`,
          [[unlimited, tracked]],
        );
        await db.query(
          `UPDATE inventory_returns SET "stockTaken" = NULL, "stockAdded" = NULL WHERE id = ANY($1)`,
          [[returned, returnedLater]],
        );
        await remove('inventory-deliveries', unlimited);
        await remove('inventory-returns', returned);
        expect(await stockOf(id)).toBe(56);
        await remove('inventory-returns', returnedLater);
        expect(await stockOf(id)).toBe(58);
        await remove('inventory-deliveries', tracked);
        expect(await stockOf(id)).toBe(50);
      });

      it('does not let a request say what a delivery added', async () => {
        const id = await addProduct(5);
        const deliveryId = await receive(id, 10, { stockAdded: { [id]: 1 } });
        await change(deliveryId, { stockAdded: {}, notes: 'x' }).expect(200);
        await remove('inventory-deliveries', deliveryId);
        expect(await stockOf(id)).toBe(5);
      });
    });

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

    it.each(['FULFILL', 'CREDIT'])(
      'only lets the delivery undo a return it settled (%s)',
      async (action) => {
        const id = await addProduct(20);
        const other = await addProduct(0);
        const { body: returned } = await as('ADMIN')
          .post('/inventory-returns', {
            supplierId,
            returnedItems: [
              { productId: id, productName: 'X', quantity: 5, unitCost: 10 },
            ],
          })
          .expect(201);
        const { body: settled } = await as('ADMIN')
          .post(
            '/inventory-deliveries',
            delivery([[other, 10]], {
              returnResolutions: [{ returnId: returned.id, action }],
            }),
          )
          .expect(201);
        const after = action === 'FULFILL' ? 20 : 15;
        expect(await stockOf(id)).toBe(after);

        const unresolve = () =>
          as('ADMIN').put(`/inventory-returns/${returned.id}/unresolve`);
        const refused = await unresolve().expect(400);
        expect(refused.body.message).toContain('Edit that delivery');
        await as('ADMIN')
          .del(`/inventory-deliveries/${settled.id}`)
          .expect(200);
        const archived = await unresolve().expect(400);
        expect(archived.body.message).toContain('Restore that delivery');
        await as('ADMIN')
          .post(`/inventory-deliveries/${settled.id}/restore`)
          .expect(201);
        await as('ADMIN')
          .put(`/inventory-deliveries/${settled.id}`, { notes: 'checked' })
          .expect(200);
        expect(await stockOf(id)).toBe(after);

        await as('ADMIN')
          .put(`/inventory-deliveries/${settled.id}`, { returnResolutions: [] })
          .expect(200);
        expect(await stockOf(id)).toBe(15);
        const [row] = await db.query(
          `SELECT r.status, d."returnCreditAmount"::float AS credit
             FROM inventory_returns r, inventory_deliveries d
            WHERE r.id = $1 AND d.id = $2`,
          [returned.id, settled.id],
        );
        expect(row).toEqual({ status: 'NOT_RESOLVED', credit: 0 });
      },
    );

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
