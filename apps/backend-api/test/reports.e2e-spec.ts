import { randomUUID } from 'crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { UserRole } from '@pos/shared-types';
import request from 'supertest';
import { DataSource } from 'typeorm';

/**
 * The Reports page. The database is wiped, so it needs its own URL:
 *
 *   TEST_DATABASE_URL=postgresql://…/pos_test npm run test:e2e -- reports
 */
const url = process.env.TEST_DATABASE_URL ?? '';
const usable = /\/[^/?]*test[^/?]*(\?|$)/.test(url);
const suite = usable ? describe : describe.skip;

suite('reports (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;
  const tokens: Record<string, string> = {};
  let thinIds: { atCost: string; cents: string };
  let lastAtCostOrder: string;

  /** Noon in the shop, this many days ago. */
  const noon = (daysAgo: number) => new Date(`${day(daysAgo)}T12:00:00+08:00`);
  const day = (daysAgo: number) =>
    new Date(Date.now() + (8 - daysAgo * 24) * 3600000)
      .toISOString()
      .slice(0, 10);
  /** Two whole weeks, so today does not get in the way. */
  const range = { startDate: day(14), endDate: day(1) };

  const read = async (path: string, who = 'admin', status = 200) =>
    (
      await request(app.getHttpServer())
        .get(`/financials/${path}`)
        .query(range)
        .set('Authorization', `Bearer ${tokens[who]}`)
        .expect(status)
    ).body;
  const insert = async (sql: string, values: unknown[] = []) =>
    (await db.query(`INSERT INTO ${sql} RETURNING id`, values))[0].id as string;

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
    await app.init();
    db = app.get(DataSource);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AuthService } = require('../src/auth/auth.service');

    const shop = async (name: string) => {
      const org = await insert(`organizations (name, slug) VALUES ($1, $1)`, [
        name,
      ]);
      const user = async (role: UserRole) => {
        const id = await insert(
          `users (email, name, password, role, "organizationId") VALUES ($1, $1, 'x', $2, $3)`,
          [`${name}-${role}`, role, org],
        );
        const { accessToken } = await app.get(AuthService).issueSession(id);
        return { id, accessToken };
      };
      const product = (sku: string, stock: number, price = 15, cost = 10) =>
        insert(
          `products (sku, name, price, cost, "stockQuantity", "organizationId", "createdAt") VALUES ($1, $1, $4, $5, $2, $3, now() - interval '1 year')`,
          [sku, stock, org, price, cost],
        );
      const sell = async (
        daysAgo: number,
        lines: Array<
          [id: string, quantity: number, cost: number | null, price?: number]
        >,
        { status = 'SYNCED', cashier = null as string | null } = {},
      ) => {
        const total = lines.reduce(
          (sum, [, quantity, , price = 15]) => sum + quantity * price,
          0,
        );
        const order = await insert(
          `orders ("orderNumber", "posLocalId", "organizationId", "cashierId", subtotal, "taxAmount", "totalAmount", status, "completedAt") VALUES ($1, $1, $2, $3, $4, 0, $4, $5, $6)`,
          [randomUUID(), org, cashier, total, status, noon(daysAgo)],
        );
        for (const [id, quantity, cost, price = 15] of lines) {
          await insert(
            `order_items ("orderId", "productId", sku, name, quantity, "unitPrice", "unitCost", "taxRate", subtotal, total) VALUES ($1, $2, 'X', 'X', $3, $6, $4, 0, $5, $5)`,
            [order, id, quantity, cost, quantity * price, price],
          );
        }
        return order;
      };
      return { org, user, product, sell };
    };

    const main = await shop('main');
    const { id: cashier, accessToken } = await main.user(UserRole.CASHIER);
    tokens.cashier = accessToken;
    tokens.admin = (await main.user(UserRole.ADMIN)).accessToken;
    const other = await shop('other');
    tokens.other = (await other.user(UserRole.ADMIN)).accessToken;
    await other.sell(5, [[await other.product('THEIRS', 5), 100, 10]]);

    // Sold at cost, next to sales that look like it and are not.
    const thin = await shop('thin');
    tokens.thin = (await thin.user(UserRole.ADMIN)).accessToken;
    const atCost = await thin.product('AT-COST', 50, 10, 10);
    const cents = await thin.product('CENTS', 50, 9.83, 9.83);
    const candy = await thin.product('CANDY', 50, 2, 1.5);
    const markedUp = await thin.product('MARKED-UP', 50);
    thinIds = { atCost, cents };
    await thin.sell(20, [[atCost, 100, 10, 10]]);
    await thin.sell(5, [[atCost, 2, 10, 10]]);
    lastAtCostOrder = await thin.sell(4, [
      [atCost, 3, 10, 10],
      [markedUp, 1, 10],
      ['manual-1', 1, 10, 10],
    ]);
    await thin.sell(3, [[atCost, 40, 10, 10]], { status: 'VOID' });
    // Three at 9.83 come to 29.49, which the register rounds up to 30.
    await thin.sell(3, [[cents, 3, 9.83, 10]]);
    await thin.sell(3, [[candy, 1, 1.5, 2]]);
    await thin.sell(3, [[markedUp, 1, 10, 8]]);
    await thin.sell(3, [
      [markedUp, 1, null, 10],
      [markedUp, 1, 0, 0],
    ]);

    const steady = await main.product('STEADY', 6);
    const soldOut = await main.product('SOLD-OUT', 0);
    const uncosted = await main.product('UNCOSTED', 50);
    await main.product('UNSOLD', 9);

    // Opened 60 days ago. Two a day before the period, and three a day in it.
    for (let daysAgo = 60; daysAgo >= 1; daysAgo -= 1) {
      await main.sell(daysAgo, [[steady, daysAgo > 14 ? 2 : 3, 10]], {
        cashier,
      });
    }
    // Sold 28 units until it ran out 14 days ago.
    await main.sell(14, [[soldOut, 28, 10]]);
    await main.sell(3, [[uncosted, 4, null]]);
    await main.sell(2, [[steady, 7, 10]], { status: 'VOID', cashier });
    // One of three came back the same day.
    const returned = await main.sell(6, [[steady, 3, 10]]);
    await db.query(
      `UPDATE orders SET "exchangedAt" = $1, "returnedItems" = $2 WHERE id = $3`,
      [noon(6), JSON.stringify([{ productId: steady, quantity: 1 }]), returned],
    );
    for (const [status, quantity] of [
      ['RECEIVED', 40],
      ['PENDING', 12],
    ] as const) {
      await insert(
        `inventory_deliveries ("organizationId", supplier, "deliveryDate", "totalCost", "discountAmount", items, status) VALUES ($1, 'S', $2, $3, 20, $4, $5)`,
        [
          main.org,
          noon(4),
          quantity * 10 - 20,
          JSON.stringify([{ productId: soldOut, quantity }]),
          status,
        ],
      );
    }
    await insert(
      `expenses ("organizationId", type, amount, "expenseDate") VALUES ($1, 'RENT', 100, $2)`,
      [main.org, noon(7)],
    );
  }, 60000);

  afterAll(async () => {
    await app?.close();
  });

  it('compares the period with the one before it', async () => {
    const { current, previous, previousPeriod } = await read('report');
    // 42 steady, 28 sold out, 4 with no cost, and 3 of which 1 came back.
    expect(current).toMatchObject({
      orders: 17,
      revenue: 77 * 15,
      cogs: {
        unitsSold: 77,
        unitsReturned: 1,
        total: 720,
        missingCostCount: 1,
        lineCount: 17,
      },
      grossProfit: 435,
      expenses: { total: 100, byType: { RENT: 100 } },
      netProfit: 335,
      purchases: {
        total: 380,
        goodsValue: 400,
        discount: 20,
        deliveriesCount: 1,
      },
    });
    expect(previousPeriod).toEqual({ startDay: day(28), endDay: day(15) });
    expect(previous).toMatchObject({
      orders: 14,
      revenue: 28 * 15,
      grossProfit: 140,
      netProfit: 140,
    });
  });

  it('averages the seven days up to each point', async () => {
    const { series } = await read('report');
    expect(series).toMatchObject({ bucket: 'day', averageDays: 7 });
    expect(series.points).toHaveLength(14);
    // The day before the period sold 2 a day, so 6 × 30 and one of 465.
    expect(series.points[0]).toMatchObject({
      from: day(14),
      revenue: 465,
      average: { revenue: 92.14 },
      previousAverage: { revenue: 30 },
    });
    expect(series.points[13].previousAverage.revenue).toBe(30);
  });

  it('works out what each product earned and how long it lasts', async () => {
    const { products, comparable } = await read('products');
    expect(comparable).toBe(true);
    const find = (sku: string) => products.find((row: any) => row.sku === sku);
    // 28 days: 14 × 2, 14 × 3, and 3 less the 1 returned.
    expect(find('STEADY')).toMatchObject({
      current: { units: 44, sales: 660, profit: 220, margin: 33.33 },
      previous: { units: 28, sales: 420, profit: 140 },
      dailyRate: 2.57,
      daysLeft: 2.3,
      lastSoldDay: day(1),
    });
    // 28 units over the 15 days it was on the shelf, not over 28.
    expect(find('SOLD-OUT')).toMatchObject({
      stock: 0,
      incoming: 12,
      dailyRate: 1.87,
      daysLeft: 0,
      lastSoldDay: day(14),
      lastReceivedDay: day(4),
    });
    expect(find('UNCOSTED').current).toMatchObject({
      sales: 60,
      profit: null,
      margin: null,
      uncostedUnits: 4,
    });
    expect(find('UNSOLD')).toMatchObject({
      current: { units: 0, sales: 0, profit: 0 },
      dailyRate: 0,
      daysLeft: null,
      lastSoldDay: null,
    });
    expect(find('THEIRS')).toBeUndefined();
  });

  it('counts orders by hour and by cashier, with voids apart', async () => {
    const { hours, weekdayCounts, cashiers } = await read('activity');
    expect(weekdayCounts).toEqual([2, 2, 2, 2, 2, 2, 2]);
    expect(hours.every((slot: any) => slot.hour === 12)).toBe(true);
    expect(hours.reduce((sum: number, slot: any) => sum + slot.orders, 0)).toBe(
      17,
    );
    expect(
      cashiers.find((row: any) => row.name === 'main-CASHIER'),
    ).toMatchObject({
      orders: 14,
      revenue: 630,
      units: 42,
      voids: 1,
      voidAmount: 105,
    });
  });

  it('lists the products sold without any markup', async () => {
    const { atCost, belowCost } = await read('problems', 'thin');
    expect(atCost).toEqual([
      expect.objectContaining({
        productId: thinIds.atCost,
        quantity: 5,
        orders: 2,
        unitCost: 10,
        collected: 50,
        lastOrderId: lastAtCostOrder,
      }),
      expect.objectContaining({
        productId: thinIds.cents,
        quantity: 3,
        orders: 1,
        unitCost: 9.83,
        collected: 30,
      }),
    ]);
    expect(belowCost).toHaveLength(1);
    expect((await read('problems')).atCost).toEqual([]);
  });

  it('keeps shops apart and cashiers out', async () => {
    const { current } = await read('report', 'other');
    expect(current.revenue).toBe(1500);
    const { products } = await read('products', 'other');
    expect(products.map((row: any) => row.sku)).toEqual(['THEIRS']);
    for (const path of ['report', 'products', 'activity', 'problems']) {
      await read(path, 'cashier', 403);
    }
  });
});
