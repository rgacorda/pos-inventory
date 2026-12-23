import { randomUUID } from 'crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { UserRole } from '@pos/shared-types';
import request from 'supertest';
import { hashSync } from 'bcrypt';
import { DataSource } from 'typeorm';

/**
 * Stored times are the server's wall clock, so a filter can be right on a
 * server set to UTC and wrong on one set to the shop's own time. Run it with
 * both. The database is wiped, so it needs its own URL:
 *
 *   TZ=UTC TEST_DATABASE_URL=postgresql://…/pos_test npm run test:e2e -- date-filters
 *   TZ=Asia/Manila TEST_DATABASE_URL=postgresql://…/pos_test npm run test:e2e -- date-filters
 */
const url = process.env.TEST_DATABASE_URL ?? '';
const usable = /\/[^/?]*test[^/?]*(\?|$)/.test(url);
const suite = usable ? describe : describe.skip;

suite(`date filters (e2e, server in ${process.env.TZ ?? 'local time'})`, () => {
  let app: INestApplication;
  let token: string;
  let supplier: string;
  const at = (time: string) => new Date(`2026-12-${time}+08:00`).toISOString();
  const day = {
    startDate: at('20T00:00:00.000'),
    endDate: at('20T23:59:59.999'),
  };
  /** Just before the day, three times within it, and just after it. */
  const times = ['19T23:30', '20T00:30', '20T15:30', '20T23:30', '21T00:30'];

  const read = async (path: string, query: object = day): Promise<any> => {
    const { body } = await request(app.getHttpServer())
      .get(path)
      .query(query)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    return body;
  };
  const send = async (path: string, body: object, status = 201) =>
    (
      await request(app.getHttpServer())
        .post(path)
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(status)
    ).body;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.NODE_ENV = 'test';
    process.env.TYPEORM_SYNCHRONIZE = 'true';
    process.env.APP_TIMEZONE = 'Asia/Manila';
    const admin = new DataSource({ type: 'postgres', url });
    await admin.initialize();
    await admin.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await admin.destroy();

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AppModule } = require('../src/app.module');
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication();
    app.useLogger(false);
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();

    const db = app.get(DataSource);
    const insert = async (sql: string, values: unknown[] = []) =>
      (await db.query(`INSERT INTO ${sql} RETURNING id`, values))[0].id;
    const org = await insert(
      `organizations (name, slug) VALUES ('Test', 'test')`,
    );
    const supplierId = await insert(
      `suppliers (name, "organizationId") VALUES ('Supplier', $1)`,
      [org],
    );
    supplier = supplierId;
    await insert(
      `terminals ("terminalId", name, "organizationId") VALUES ('T-TEST', 'Counter', $1)`,
      [org],
    );
    const user = await insert(
      `users (email, name, password, role, "organizationId") VALUES ('a@test.local', 'A', 'x', $1, $2)`,
      [UserRole.ADMIN, org],
    );
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AuthService } = require('../src/auth/auth.service');
    token = (await app.get(AuthService).issueSession(user)).accessToken;
    const productId = await insert(
      `products (id, sku, name, price, cost, "stockQuantity", "organizationId") VALUES (gen_random_uuid(), 'X', 'X', 15, 10, 100, $1)`,
      [org],
    );

    const line = (unitPrice: number) => ({
      productId,
      sku: 'X',
      name: 'X',
      quantity: 1,
      unitPrice,
      taxRate: 0,
    });
    const sale = (completedAt: string, price: number, extra: object = {}) => ({
      posLocalId: randomUUID(),
      orderNumber: `ORD-${Date.now()}${Math.floor(Math.random() * 900) + 100}`,
      terminalId: 'T-TEST',
      cashierId: user,
      subtotal: price,
      taxAmount: 0,
      discountAmount: 0,
      totalAmount: price,
      completedAt,
      items: [line(price)],
      ...extra,
    });
    // The last sale of the day is below the cost of 10.
    const sales = times.map((time) =>
      sale(at(`${time}:00`), time === '20T23:30' ? 5 : 15),
    );
    const payments = sales.map((order) => ({
      posLocalId: randomUUID(),
      orderPosLocalId: order.posLocalId,
      terminalId: 'T-TEST',
      method: 'CASH',
      amount: order.totalAmount,
      status: 'COMPLETED',
      processedAt: order.completedAt,
    }));
    const upload = (orders: object[], paid: object[] = []) =>
      send(
        '/pos/sync',
        { terminalId: 'T-TEST', orders, payments: paid, sentAt: new Date() },
        200,
      );
    await upload(sales, payments);
    await upload([
      sale(at('20T23:40:00'), 0, {
        items: [line(0)],
        exchangeRef: sales[1].posLocalId,
        originalPosLocalId: sales[1].posLocalId,
        returnedItems: [{ productId, name: 'X', quantity: 1 }],
      }),
    ]);
    for (const time of times) {
      await send('/inventory-deliveries', {
        supplierId,
        supplier: 'Supplier',
        deliveryDate: at(`${time}:00`),
        status: 'RECEIVED',
        totalCost: 0,
        items: [
          {
            productId,
            productName: 'X',
            quantity: 1,
            unitCost: 10,
            totalCost: 10,
          },
        ],
      });
      await send('/expenses', {
        type: 'OTHER',
        description: 'X',
        amount: 5,
        expenseDate: at(`${time}:00`),
      });
    }
  }, 60000);

  afterAll(async () => {
    await app?.close();
  });

  it.each([{}, { page: 1, limit: 20 }])(
    'lists the orders of the whole day %j',
    async (paging) => {
      const body = await read('/orders', { ...day, ...paging });
      const found = (body.data ?? body)
        .map((order: any) => new Date(order.completedAt).toISOString())
        .sort();
      expect(found).toEqual(
        ['20T00:30', '20T15:30', '20T23:30', '20T23:40'].map((time) =>
          at(`${time}:00`),
        ),
      );
    },
  );

  it('adds up the payments of the whole day', async () => {
    expect(await read('/payments/method-stats')).toEqual([
      { method: 'CASH', amount: 35 },
    ]);
  });

  it.each([day, { startDate: '2026-12-20', endDate: '2026-12-20' }])(
    'reports the sales and profit of the whole day %j',
    async (range) => {
      const { current, series } = await read('/financials/report', range);
      // Four units sold and one returned, at a cost of 10 each.
      expect(current).toMatchObject({
        orders: 4,
        revenue: 35,
        cogs: { unitsSold: 4, unitsReturned: 1, total: 30 },
        purchases: { deliveriesCount: 3, total: 30 },
        expenses: { total: 15, byType: { OTHER: 15 } },
        grossProfit: 5,
        netProfit: -10,
      });
      expect(series.points).toEqual([
        expect.objectContaining({
          from: '2026-12-20',
          to: '2026-12-20',
          revenue: 35,
          orders: 4,
          cogs: 30,
          purchases: 30,
          expenses: 15,
        }),
      ]);

      const { products } = await read('/financials/products', range);
      // Sold for 35 in total. The one that came back had sold for 15.
      expect(products[0].current).toMatchObject({
        units: 3,
        sales: 20,
        profit: -10,
      });

      const { hours } = await read('/financials/activity', range);
      expect(
        hours.map((slot: any) => [slot.weekday, slot.hour, slot.orders]).sort(),
      ).toEqual([
        [6, 0, 1],
        [6, 15, 1],
        [6, 23, 2],
      ]);
    },
  );

  it('lists the sales below cost of the whole day', async () => {
    const body = await read('/financials/problems');
    expect(body.belowCost).toHaveLength(2);
    expect(body.lossOrders).toHaveLength(2);
  });

  it.each([
    [
      '/inventory-deliveries',
      'deliveryDate',
      { totalDeliveries: 3, totalCost: 30 },
    ],
    ['/expenses', 'expenseDate', { totalCount: 3, totalExpenses: 15 }],
  ])('lists and adds up the whole day in %s', async (path, date, totals) => {
    const rows = await read(path);
    expect(
      rows.map((row: any) => new Date(row[date]).toISOString()).sort(),
    ).toEqual(times.slice(1, 4).map((time) => at(`${time}:00`)));
    expect(await read(`${path}/stats`)).toMatchObject(totals);
  });

  it('lists a return under the hour it was made', async () => {
    const productId = (await read('/products', {}))[0]?.id;
    await send('/inventory-returns', {
      supplierId: supplier,
      returnedItems: [
        {
          productId,
          productName: 'X',
          quantity: 1,
          unitCost: 10,
          totalCost: 10,
        },
      ],
    });
    const hour = (from: number, to: number) => ({
      startDate: new Date(Date.now() + from * 3600000).toISOString(),
      endDate: new Date(Date.now() + to * 3600000).toISOString(),
    });
    expect(await read('/inventory-returns', hour(-1, 1))).toHaveLength(1);
    expect(await read('/inventory-returns', hour(-9, -1))).toHaveLength(0);
    expect(await read('/inventory-returns', hour(1, 9))).toHaveLength(0);
  });

  describe('customers on the registers', () => {
    let db: DataSource;
    let customerId: string;
    let points: number;

    const minutes = (count: number) =>
      new Date(Date.now() + count * 60000).toISOString();
    /** What a register gets when it last downloaded the list at this time. */
    const changesSince = async (since: string) =>
      (await read('/pos/sync/customers', { since, count: 1 })).customers;
    const buy = async (extra: object = {}) => {
      const product = (await read('/products', {}))[0];
      const { results } = await send(
        '/pos/sync',
        {
          terminalId: 'T-TEST',
          sentAt: new Date(),
          payments: [],
          orders: [
            {
              posLocalId: randomUUID(),
              orderNumber: 'LOCAL',
              terminalId: 'T-TEST',
              customerId,
              subtotal: 1000,
              taxAmount: 0,
              discountAmount: 0,
              totalAmount: 1000,
              completedAt: new Date().toISOString(),
              items: [
                {
                  productId: product.id,
                  sku: 'X',
                  name: 'X',
                  quantity: 1,
                  unitPrice: 1000,
                  taxRate: 0,
                },
              ],
              ...extra,
            },
          ],
        },
        200,
      );
      expect(results.orders[0].status).toBe('SUCCESS');
      return results.orders[0].serverId as string;
    };

    beforeAll(async () => {
      db = app.get(DataSource);
      customerId = (
        await send('/customers', { name: 'Ana', phone: '09170000001' })
      ).id;
      await db.query(`UPDATE users SET password = $1`, [
        hashSync('test1234', 4),
      ]);
    });

    beforeEach(async () => {
      points = 40;
      await db.query(
        `UPDATE customers SET "totalPoints" = $1, "updatedAt" = now() - interval '30 days'`,
        [points],
      );
      expect(await changesSince(minutes(-5))).toEqual([]);
    });

    it.each<[string, () => Promise<unknown>, object]>([
      ['a sale that earns points', () => buy(), { totalPoints: 42 }],
      [
        'a sale that uses points',
        () => buy({ pointsRedeemed: 10, totalAmount: 400 }),
        { totalPoints: 30 },
      ],
      [
        'a voided sale',
        async () => {
          const id = await buy();
          await db.query(
            `UPDATE customers SET "updatedAt" = now() - interval '30 days'`,
          );
          await send(`/orders/${id}/void`, {});
        },
        { totalPoints: 40 },
      ],
      [
        'a new name',
        () =>
          request(app.getHttpServer())
            .put(`/customers/${customerId}`)
            .set('Authorization', `Bearer ${token}`)
            .send({ name: 'Ana Cruz' })
            .expect(200),
        { name: 'Ana Cruz', totalPoints: 40 },
      ],
      [
        'points that expired',
        async () => {
          await db.query(
            `INSERT INTO customer_point_transactions ("customerId", "organizationId", type, points, "expiresAt")
             SELECT id, "organizationId", 'EARN', 15, now() - interval '3 days' FROM customers`,
          );
          await send('/customers/loyalty-settings/expire-now', {}, 200);
        },
        { totalPoints: 25 },
      ],
      [
        'a points reset',
        () =>
          send('/customers/reset-all-points', { password: 'test1234' }, 200),
        { totalPoints: 0 },
      ],
    ])('get %s', async (_name, change, expected) => {
      const before = minutes(0);
      await change();
      expect(await changesSince(before)).toEqual([
        expect.objectContaining(expected),
      ]);
      // Once downloaded, it is not sent again.
      expect(await changesSince(minutes(5))).toEqual([]);
    });

    it('get a change that was still being saved during the last download', async () => {
      await db.query(
        `UPDATE customers SET "totalPoints" = 7, "updatedAt" = now() - interval '20 seconds'`,
      );
      expect(await changesSince(minutes(0))).toEqual([
        expect.objectContaining({ totalPoints: 7 }),
      ]);
    });
  });
});
