import { randomUUID } from 'crypto';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { UserRole } from '@pos/shared-types';
import {
  adjustPrice,
  AdjustmentType,
  PriceFormat,
  productPricing,
} from '@pos/shared-utils';
import request from 'supertest';
import { DataSource } from 'typeorm';

/**
 * Runs against a real Postgres, like pricing.e2e-spec. The database is wiped:
 *
 *   TEST_DATABASE_URL=postgresql://…/pos_test npm run test:e2e -- bulk-pricing
 */
const url = process.env.TEST_DATABASE_URL ?? '';
const usable = /\/[^/?]*test[^/?]*(\?|$)/.test(url);
const suite = usable ? describe : describe.skip;

suite('bulk pricing (e2e)', () => {
  let app: NestExpressApplication;
  let db: DataSource;
  let orgId: string;
  let address = '';
  let catalogService: any;
  const users: Record<string, { id: string; token: string }> = {};

  const call = (
    method: 'get' | 'post' | 'put',
    path: string,
    body?: object,
    role = 'ADMIN',
  ) =>
    request(address)
      [method](path)
      .set('Authorization', `Bearer ${users[role].token}`)
      .send(body);

  async function addProduct(extra: Record<string, unknown> = {}) {
    const id = randomUUID();
    const row: Record<string, unknown> = {
      id,
      sku: `SKU-${id.slice(0, 8)}`,
      name: `Product ${id.slice(0, 8)}`,
      price: 100,
      cost: 80,
      stockQuantity: 50,
      organizationId: orgId,
      ...extra,
    };
    const keys = Object.keys(row);
    await db.query(
      `INSERT INTO products (${keys.map((key) => `"${key}"`).join(', ')})
       VALUES (${keys.map((_, index) => `$${index + 1}`).join(', ')})`,
      Object.values(row),
    );
    return id;
  }

  const productRow = async (id: string) =>
    (await db.query(`SELECT * FROM products WHERE id = $1`, [id]))[0];
  const historyOf = async (id: string) =>
    (await call('get', `/pricing/history?productId=${id}&limit=100`)).body
      .data as any[];

  /** What the page sends after confirming a preview of these products. */
  async function preview(
    ids: string[],
    category: string,
    type: AdjustmentType,
    value: number,
    formats: PriceFormat[] = ['UNIT', 'PACK', 'HALF_PACK'],
  ) {
    const listed = (await call('get', '/pricing/products')).body as any[];
    const products = listed
      .filter((product) => ids.includes(product.id))
      .map((product) => ({
        productId: product.id as string,
        overrideExclusion: undefined as boolean | undefined,
        prices: productPricing(product)
          .filter((entry) => formats.includes(entry.format))
          .flatMap((entry) => {
            const next = adjustPrice(entry, { type, value });
            return next.outcome === 'CHANGE'
              ? [
                  {
                    format: entry.format,
                    expectedPrice: entry.price,
                    expectedCost: entry.cost,
                    newPrice: next.price,
                  },
                ]
              : [];
          }),
      }))
      .filter((product) => product.prices.length > 0);
    return {
      id: randomUUID(),
      category,
      type,
      value,
      formats,
      products,
      note: undefined as string | undefined,
    };
  }
  const apply = (body: object, role = 'ADMIN') =>
    call('post', '/pricing/adjustments', body, role);

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.NODE_ENV = 'test';
    process.env.TYPEORM_SYNCHRONIZE = 'true';

    const admin = new DataSource({ type: 'postgres', url });
    await admin.initialize();
    await admin.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await admin.destroy();

    // Loaded late so the config reads the test URL, never the one in .env.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AppModule } = require('../src/app.module');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    app.useBodyParser('json', { limit: '5mb' });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.listen(0, '127.0.0.1');
    address = await app.getUrl();
    db = app.get(DataSource);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    catalogService = app.get(require('../src/sync/sync.service').SyncService);

    [{ id: orgId }] = await db.query(
      `INSERT INTO organizations (name, slug) VALUES ('Test', 'test') RETURNING id`,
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
  }, 60000);

  afterAll(async () => {
    await app?.close();
  });

  it('migrates existing products without touching them', async () => {
    const id = await addProduct();
    const before = await productRow(id);
    await db.query(`DROP TABLE price_adjustments`);
    await db.query(`ALTER TABLE products DROP COLUMN "bulkPricing"`);
    await db.query(`DELETE FROM migrations WHERE name LIKE 'BulkPricing%'`);
    await db.runMigrations();
    expect(await productRow(id)).toEqual(before);
    expect(before.bulkPricing).toBe('INCLUDED');
    const log = await db.driver.createSchemaBuilder().log();
    expect(
      log.upQueries
        .map((entry) => entry.query)
        .filter((sql) => /price_adjustments|bulkPricing/i.test(sql)),
    ).toEqual([]);
  });

  it('applies a percentage to every format and records it', async () => {
    const a = await addProduct({
      category: 'Electrical',
      packQuantity: 10,
      packPrice: 900,
      halfPackQuantity: 5,
      halfPackPrice: 460,
      markupPercentage: 25,
    });
    const b = await addProduct({ category: ' electrical ', price: 200 });
    const body = await preview([a, b], 'Electrical', 'PERCENT', 5);
    body.note = 'Copper went up';
    const { body: result } = await apply(body).expect(201);
    expect(result).toEqual({ id: body.id, productCount: 2, priceCount: 4 });
    expect(await productRow(a)).toMatchObject({
      price: '105.00',
      packPrice: '945.00',
      halfPackPrice: '483.00',
      markupPercentage: '31.25',
      cost: '80.00',
      stockQuantity: 50,
      packQuantity: 10,
    });
    expect((await productRow(b)).price).toBe('210.00');
    const { body: page } = await call(
      'get',
      `/pricing/history?batchId=${body.id}`,
    );
    expect(page.total).toBe(4);
    expect(page.data.find((row: any) => row.format === 'PACK')).toMatchObject({
      method: 'BULK',
      previousPrice: 900,
      newPrice: 945,
      previousMargin: 11.11,
      newMargin: 15.34,
      note: 'Copper went up',
      changedByUserId: users.ADMIN.id,
      restorable: true,
      adjustment: {
        label: 'Increase by 5%',
        category: 'Electrical',
        priceCount: 4,
        overridden: false,
      },
    });
  });

  it('applies amounts and target margins, only to the chosen formats', async () => {
    const id = await addProduct({
      category: 'Paint',
      packQuantity: 10,
      packPrice: 850,
    });
    await apply(await preview([id], 'Paint', 'AMOUNT', -2, ['UNIT'])).expect(
      201,
    );
    expect(await productRow(id)).toMatchObject({
      price: '98.00',
      packPrice: '850.00',
    });
    await apply(await preview([id], 'Paint', 'TARGET_MARGIN', 20)).expect(201);
    expect(await productRow(id)).toMatchObject({
      price: '100.00',
      packPrice: '1000.00',
    });
    await apply(await preview([id], 'Paint', 'MARKUP', 15)).expect(201);
    expect(await productRow(id)).toMatchObject({
      price: '92.00',
      packPrice: '920.00',
    });
  });

  it('applies a confirmation once, even when it is sent again', async () => {
    const id = await addProduct({ category: 'Twice' });
    const body = await preview([id], 'Twice', 'PERCENT', 10);
    const responses = await Promise.all([apply(body), apply(body)]);
    expect(responses.map((response) => response.status)).toEqual([201, 201]);
    await apply(body).expect(201);
    expect((await productRow(id)).price).toBe('110.00');
    expect(await historyOf(id)).toHaveLength(1);
  });

  it('never changes protected products and needs an override for excluded ones', async () => {
    const open = await addProduct({ category: 'Rules' });
    const special = await addProduct({ category: 'Rules', name: 'Special' });
    const rule = (value: string, role = 'ADMIN') =>
      call('put', `/pricing/products/${special}/bulk-rule`, { rule: value }, role);
    const body = await preview([open, special], 'Rules', 'PERCENT', 5);
    const item = body.products.find((entry) => entry.productId === special)!;

    await rule('PROTECTED', 'MANAGER').expect(403);
    await rule('NOPE').expect(400);
    await rule('PROTECTED').expect(200);
    item.overrideExclusion = true;
    expect((await apply(body).expect(409)).body.message).toContain(
      'Special (price is protected)',
    );
    // Protection does not stop a price from being changed on its own.
    const single = (expectedPrice: number, newPrice: number) =>
      call('post', `/pricing/products/${special}/prices`, {
        expectedCost: 80,
        changes: [{ format: 'UNIT', expectedPrice, newPrice }],
      }).expect(201);
    await single(100, 101);
    await single(101, 100);

    await rule('EXCLUDED').expect(200);
    item.overrideExclusion = undefined;
    expect((await apply(body).expect(409)).body.message).toContain('excluded');
    expect((await productRow(open)).price).toBe('100.00');

    item.overrideExclusion = true;
    await apply(body).expect(201);
    expect((await productRow(special)).price).toBe('105.00');
    expect((await historyOf(special))[0].adjustment.overridden).toBe(true);
    expect((await historyOf(open))[0].adjustment.overridden).toBe(false);
    const { editHistory } = await productRow(special);
    expect(editHistory[0].changes).toEqual([
      { label: 'Bulk price changes', from: 'Included', to: 'Price protected' },
    ]);
  });

  it('changes nothing when one product no longer matches the preview', async () => {
    const ids = [
      await addProduct({ category: 'Atomic' }),
      await addProduct({ category: 'Atomic', name: 'Moving' }),
    ];
    const refused = async (sql: string, reason: string) => {
      const body = await preview(ids, 'Atomic', 'PERCENT', 5);
      await db.query(`UPDATE products SET ${sql} WHERE id = $1`, [ids[1]]);
      expect((await apply(body).expect(409)).body.message).toContain(
        `Moving (${reason})`,
      );
      expect((await productRow(ids[0])).price).toBe('100.00');
      expect(await historyOf(ids[0])).toEqual([]);
      await db.query(
        `UPDATE products SET price = 100, cost = 80, category = 'Atomic', "deletedAt" = NULL WHERE id = $1`,
        [ids[1]],
      );
    };
    await refused('price = 120', 'price changed');
    await refused('cost = 90', 'cost changed');
    await refused(`category = 'Other'`, 'moved to another category');
    await refused('"deletedAt" = now()', 'no longer available');
    const [{ count }] = await db.query(
      `SELECT count(*)::int FROM price_adjustments WHERE category = 'Atomic'`,
    );
    expect(count).toBe(0);
  });

  it('rolls everything back when saving fails halfway', async () => {
    const id = await addProduct({ category: 'Rollback' });
    const body = await preview([id], 'Rollback', 'PERCENT', 5);
    await db.query(`
      CREATE FUNCTION fail_update() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'disk on fire'; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER fail_update BEFORE UPDATE ON products
      FOR EACH ROW WHEN (NEW.category = 'Rollback') EXECUTE FUNCTION fail_update();
    `);
    try {
      await apply(body).expect(500);
    } finally {
      await db.query(
        `DROP TRIGGER fail_update ON products; DROP FUNCTION fail_update()`,
      );
    }
    expect((await productRow(id)).price).toBe('100.00');
    expect(await historyOf(id)).toEqual([]);
    // The same confirmation still works afterwards.
    await apply(body).expect(201);
    expect((await productRow(id)).price).toBe('105.00');
  });

  it('refuses a tampered, below-cost, or unauthorized request', async () => {
    const id = await addProduct({ category: 'Guard' });
    const body = await preview([id], 'Guard', 'PERCENT', 5);
    await apply(body, 'MANAGER').expect(403);
    await apply({ ...body, value: 0 }).expect(400);
    await apply({ ...body, value: -100 }).expect(400);
    await apply({ ...body, products: [] }).expect(400);
    await apply({
      ...body,
      products: [body.products[0], body.products[0]],
    }).expect(400);
    const with_ = (price: object, rest: object = {}) => ({
      ...body,
      ...rest,
      products: [
        { productId: id, prices: [{ ...body.products[0].prices[0], ...price }] },
      ],
    });
    await apply(with_({ newPrice: 500 })).expect(409);
    await apply(with_({ newPrice: -5 })).expect(400);
    await apply(with_({ cost: 1 })).expect(400);
    expect(
      (await apply(with_({ newPrice: 70 }, { value: -30 })).expect(409)).body
        .message,
    ).toContain('below cost');
    const [{ id: otherOrg }] = await db.query(
      `INSERT INTO organizations (name, slug) VALUES ('Other', $1) RETURNING id`,
      [randomUUID()],
    );
    await db.query(`UPDATE products SET "organizationId" = $2 WHERE id = $1`, [
      id,
      otherOrg,
    ]);
    await apply(body).expect(409);
    expect((await productRow(id)).price).toBe('100.00');
  });

  it('changes 2,000 products while stock and other edits keep moving', async () => {
    const ids = await Promise.all(
      Array.from({ length: 2000 }, (_, index) =>
        addProduct({ category: 'Big', price: 100 + index / 100 }),
      ),
    );
    const cursor = new Date().toISOString();
    const body = await preview(ids, 'Big', 'PERCENT', 5);
    expect(JSON.stringify(body).length).toBeGreaterThan(100 * 1024);
    const sellers = ids.slice(0, 200);
    const started = Date.now();
    const [response] = await Promise.all([
      apply(body),
      // Locks in the opposite order would block each other here.
      ...Array.from({ length: 5 }, () =>
        db.transaction(async (manager) => {
          for (const id of [...sellers].sort()) {
            await manager.query(
              `UPDATE products SET "stockQuantity" = "stockQuantity" - 1 WHERE id = $1`,
              [id],
            );
          }
        }),
      ),
    ]);
    const elapsed = Date.now() - started;
    expect([response.status, response.body.message]).toEqual([201, undefined]);
    expect(elapsed).toBeLessThan(10_000);
    const [totals] = await db.query(
      `SELECT sum(price)::text AS price, sum("stockQuantity")::int AS stock FROM products WHERE category = 'Big'`,
    );
    const expected = body.products.reduce(
      (sum, product) => sum + Math.round(product.prices[0].newPrice * 100),
      0,
    );
    expect(Math.round(Number(totals.price) * 100)).toBe(expected);
    expect(totals.stock).toBe(2000 * 50 - 1000);

    // A register that last synced before the change gets every new price.
    const seen = new Map<string, number>();
    let next: string | undefined;
    do {
      const page = await catalogService.getCatalogPage(
        {
          since: cursor,
          cursor: next,
          limit: '1000',
          // Its own copy matches, so only the changes are sent.
          count: String(
            (
              await db.query(
                `SELECT count(*)::int AS n FROM products WHERE "deletedAt" IS NULL AND "organizationId" = $1`,
                [orgId],
              )
            )[0].n,
          ),
        },
        { organizationId: orgId, role: 'ADMIN' },
      );
      for (const product of page.products) seen.set(product.id, product.price);
      next = page.nextCursor ?? undefined;
    } while (next);
    for (const product of body.products) {
      expect(seen.get(product.productId)).toBe(product.prices[0].newPrice);
    }
  }, 60000);

  it('sends a price that was still being saved during the last download', async () => {
    const id = await addProduct({ category: 'Late' });
    const register = { organizationId: orgId, role: 'ADMIN' };
    await db.query(
      `UPDATE products SET "updatedAt" = now() - interval '1 hour'`,
    );
    const [{ n }] = await db.query(
      `SELECT count(*)::int AS n FROM products WHERE "deletedAt" IS NULL AND "organizationId" = $1`,
      [orgId],
    );
    const runner = db.createQueryRunner();
    await runner.startTransaction();
    await runner.query(
      `UPDATE products SET price = 111, "updatedAt" = clock_timestamp() WHERE id = $1`,
      [id],
    );
    const first = await catalogService.getCatalogPage(
      { since: new Date().toISOString(), count: String(n) },
      register,
    );
    await runner.commitTransaction();
    await runner.release();
    const second = await catalogService.getCatalogPage(
      { since: first.asOf, count: String(n) },
      register,
    );
    expect(second.products).toMatchObject([{ id, price: 111 }]);
  });

  it('adds up what products sold for, less exchanges, voids, and unknown costs', async () => {
    const [a, b] = [await addProduct(), await addProduct()];
    const order = async (
      status: string,
      lines: Array<[string, number, number, number | null]>,
      extra: Record<string, unknown> = {},
    ) => {
      const id = randomUUID();
      const row: Record<string, unknown> = {
        id,
        orderNumber: id,
        posLocalId: id,
        organizationId: orgId,
        subtotal: 0,
        taxAmount: 0,
        totalAmount: 0,
        status,
        completedAt: new Date(),
        ...extra,
      };
      const keys = Object.keys(row);
      await db.query(
        `INSERT INTO orders (${keys.map((key) => `"${key}"`).join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`,
        Object.values(row),
      );
      for (const [productId, quantity, unitPrice, unitCost] of lines) {
        await db.query(
          `INSERT INTO order_items ("orderId", "productId", sku, name, quantity, "unitPrice", "unitCost", "taxRate", subtotal, total)
           VALUES ($1, $2, 's', 'n', $3, $4, $5, 0, $6, $6)`,
          [id, productId, quantity, unitPrice, unitCost, quantity * unitPrice],
        );
      }
    };
    await order('SYNCED', [
      [a, 10, 100, 80],
      [b, 2, 50, null],
      ['manual-1', 1, 999, null],
    ]);
    await order('VOID', [[a, 5, 100, 80]]);
    await order('PENDING', [[a, 5, 100, 80]]);
    await order('SYNCED', [[a, 4, 100, 80]], {
      completedAt: new Date(Date.now() - 40 * 86_400_000),
    });
    // 3 of these 5 came back today.
    await order('SYNCED', [[a, 5, 90, 80]], {
      exchangedAt: new Date(),
      returnedItems: JSON.stringify([{ productId: a, quantity: 3 }]),
    });
    const sold = async (days: number) =>
      (
        await call('get', `/pricing/sales?days=${days}`, undefined, 'MANAGER')
      ).body.filter((row: any) => [a, b].includes(row.productId));
    const rows = await sold(30);
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        { productId: a, revenue: 1180, cost: 960, uncostedRevenue: 0 },
        { productId: b, revenue: 0, cost: 0, uncostedRevenue: 100 },
      ]),
    );
    expect(
      (await sold(60)).find((row: any) => row.productId === a).revenue,
    ).toBe(1580);
    await call('get', '/pricing/sales?days=0').expect(400);
    await call('get', '/pricing/sales?days=30', undefined, 'CASHIER').expect(
      403,
    );
  });
});
