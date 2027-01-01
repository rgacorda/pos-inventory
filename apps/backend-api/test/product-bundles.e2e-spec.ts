import { randomUUID } from 'crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { UserRole } from '@pos/shared-types';
import request from 'supertest';
import { DataSource } from 'typeorm';

/**
 * Bundles go through the product form, deliveries, Price & Margin, and the
 * register's catalog. The database is wiped, so it needs its own URL:
 *
 *   TEST_DATABASE_URL=postgresql://…/pos_test npm run test:e2e -- bundles
 */
const url = process.env.TEST_DATABASE_URL ?? '';
const usable = /\/[^/?]*test[^/?]*(\?|$)/.test(url);
const suite = usable ? describe : describe.skip;

const by = (
  quantity: number,
  price: number,
  markup: { markupPercentage?: number; markupFixed?: number } = {},
) => ({
  quantity,
  price,
  markupPercentage: null,
  markupFixed: null,
  ...markup,
});

suite('product bundles (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;
  let orgId: string;
  let supplierId: string;
  let address = '';
  const tokens: Record<string, string> = {};

  const call = (
    method: 'get' | 'post' | 'patch' | 'put',
    path: string,
    body?: object,
    role = 'ADMIN',
  ) => {
    const sent = request(address)
      [method](path)
      .set('Authorization', `Bearer ${tokens[role]}`);
    return body ? sent.send(body) : sent;
  };

  async function create(extra: object = {}) {
    const { body } = await call('post', '/products', {
      sku: randomUUID().slice(0, 8),
      name: 'Juice',
      category: 'Drinks',
      price: 10,
      cost: 7,
      stockQuantity: 50,
      packQuantity: 12,
      packPrice: 108,
      bundles: [by(8, 74)],
      ...extra,
    }).expect(201);
    return body.id as string;
  }
  const bundlesOf = async (id: string) =>
    (await call('get', `/products/${id}`)).body.bundles;
  const historyOf = async (id: string) =>
    (await call('get', `/pricing/history?productId=${id}&limit=100`)).body
      .data as any[];
  const deliver = (productId: string, unitCost: number, extra: object = {}) =>
    call('post', '/inventory-deliveries', {
      supplierId,
      supplier: 'Supplier',
      deliveryDate: new Date().toISOString(),
      status: 'RECEIVED',
      totalCost: 0,
      items: [
        {
          productId,
          productName: 'Juice',
          quantity: 5,
          unitCost,
          totalCost: unitCost * 5,
          updateProductCost: true,
          ...extra,
        },
      ],
    });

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
    app = moduleRef.createNestApplication();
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

    [{ id: orgId }] = await db.query(
      `INSERT INTO organizations (name, slug) VALUES ('Test', 'test') RETURNING id`,
    );
    [{ id: supplierId }] = await db.query(
      `INSERT INTO suppliers (name, "organizationId") VALUES ('Supplier', $1) RETURNING id`,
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
      tokens[role] = session.accessToken;
    }
  }, 60000);

  afterAll(async () => {
    await app?.close();
  });

  it('adds the column by migration and leaves existing products without bundles', async () => {
    const id = await create({ bundles: undefined });
    await db.query(`ALTER TABLE products DROP COLUMN bundles`);
    await db.query(`DELETE FROM migrations WHERE name LIKE 'ProductBundles%'`);
    await db.runMigrations();
    const log = await db.driver.createSchemaBuilder().log();
    expect(
      log.upQueries
        .map((entry) => entry.query)
        .filter((sql) => /bundles/i.test(sql)),
    ).toEqual([]);
    expect(await bundlesOf(id)).toEqual([]);
  });

  it('saves bundles with a product, smallest first, and logs each change', async () => {
    const id = await create({ bundles: [by(20, 180), by(8, 74)] });
    expect(await bundlesOf(id)).toEqual([by(8, 74), by(20, 180)]);

    await call(
      'put',
      `/products/${id}`,
      {
        bundles: [by(8, 75, { markupFixed: 19 }), by(6, 58)],
        expected: { price: 10, bundles: [by(8, 74), by(20, 180)] },
      },
      'MANAGER',
    ).expect(200);
    expect(await bundlesOf(id)).toEqual([
      by(6, 58),
      by(8, 75, { markupFixed: 19 }),
    ]);

    const { body } = await call('get', `/products/${id}`);
    expect(body.editHistory[0].changes).toEqual([
      { label: 'By 6 price', from: '—', to: '₱58.00' },
      { label: 'By 8 fixed markup', from: '—', to: '₱19.00' },
      { label: 'By 8 price', from: '₱74.00', to: '₱75.00' },
      { label: 'By 20 price', from: '₱180.00', to: '—' },
    ]);
    expect((await historyOf(id)).map((row) => row.format).sort()).toEqual([
      'BY_20',
      'BY_6',
      'BY_8',
    ]);

    // An edit that does not mention them keeps them.
    await call('put', `/products/${id}`, { name: 'Juice 1L' }).expect(200);
    expect(await bundlesOf(id)).toHaveLength(2);
  });

  it('refuses bundles that cannot be sold', async () => {
    const id = await create();
    const refused = async (bundles: object[], status = 400, extra = {}) => {
      const response = await call('put', `/products/${id}`, {
        bundles,
        ...extra,
      });
      expect(response.status).toBe(status);
      return String(response.body.message);
    };
    expect(await refused([by(8, 55.99)])).toContain('below the cost');
    expect(await refused([by(12, 110)])).toContain('already the pack');
    await refused([by(8, 74), by(8, 75)]);
    await refused([by(1, 10)]);
    await refused([by(8.5, 90)]);
    await refused([by(8, 0)]);
    await refused([{ ...by(8, 74), extra: 1 }]);
    await refused(Array.from({ length: 11 }, (_, i) => by(i + 20, 900)));
    // Somebody else changed the price since the form was opened.
    await refused([by(8, 76)], 409, { expected: { bundles: [by(8, 73)] } });
    expect(await bundlesOf(id)).toEqual([by(8, 74)]);
  });

  it('follows a new delivery cost, and never adds or removes a bundle', async () => {
    const id = await create({
      bundles: [by(6, 52.5, { markupPercentage: 25 }), by(8, 74), by(20, 180)],
    });
    await deliver(id, 8, {
      priceOverride: 11,
      packQuantityOverride: 12,
      packPriceOverride: 115,
      bundleOverrides: [by(8, 78, { markupFixed: 14 }), by(9, 99)],
    }).expect(201);
    expect(await bundlesOf(id)).toEqual([
      by(6, 60, { markupPercentage: 25 }),
      by(8, 78, { markupFixed: 14 }),
      by(20, 180),
    ]);
    const changes = await historyOf(id);
    expect(changes.find((row) => row.format === 'BY_6')).toMatchObject({
      method: 'DELIVERY',
      previousPrice: 52.5,
      newPrice: 60,
    });

    // A bundle without a markup would now sell below its cost of 190.
    const { body } = await deliver(id, 9.5, {
      priceOverride: 12,
      packQuantityOverride: 12,
      packPriceOverride: 120,
    }).expect(400);
    expect(body.message).toContain('By 20 price cannot be below the cost');
    expect((await bundlesOf(id))[0].price).toBe(60);
  });

  it('changes and restores a bundle price on Price & Margin', async () => {
    const id = await create({ bundles: [by(8, 70, { markupPercentage: 25 })] });
    const listed = (await call('get', '/pricing/products')).body.find(
      (row: { id: string }) => row.id === id,
    );
    expect(listed.bundles).toEqual([by(8, 70, { markupPercentage: 25 })]);

    const change = (format: string, expectedPrice: number, newPrice: number) =>
      call('post', `/pricing/products/${id}/prices`, {
        expectedCost: 7,
        changes: [{ format, expectedPrice, newPrice }],
      });
    await change('BY_9', 70, 80).expect(400);
    await change('BY_8; DROP', 70, 80).expect(400);
    await change('BY_8', 69, 80).expect(409);
    await change('BY_8', 70, 55).expect(400);
    await change('BY_8', 70, 84).expect(201);
    expect(await bundlesOf(id)).toEqual([by(8, 84, { markupPercentage: 50 })]);

    const [row] = (
      await call('get', `/pricing/history?productId=${id}&format=BUNDLE`)
    ).body.data;
    expect(row).toMatchObject({ format: 'BY_8', restorable: true });
    await call('post', `/pricing/history/${row.id}/restore`, {
      expectedPrice: 84,
    }).expect(201);
    expect(await bundlesOf(id)).toEqual([by(8, 70, { markupPercentage: 25 })]);
    const packs = await call(
      'get',
      `/pricing/history?productId=${id}&format=PACK`,
    );
    expect(packs.body.total).toBe(0);
  });

  it('adjusts bundles with a category, unless they are left out', async () => {
    const id = await create({ category: 'Snacks', bundles: [by(8, 80)] });
    const adjust = (formats: string[], format: string, from: number) =>
      call('post', '/pricing/adjustments', {
        id: randomUUID(),
        category: 'Snacks',
        type: 'PERCENT',
        value: 5,
        formats,
        products: [
          {
            productId: id,
            prices: [
              {
                format,
                expectedPrice: from,
                expectedCost: format === 'BY_8' ? 56 : 7,
                newPrice: from * 1.05,
              },
            ],
          },
        ],
      });
    await adjust(['UNIT'], 'BY_8', 80).expect(409);
    await adjust(['BUNDLE'], 'BY_8', 80).expect(201);
    expect(await bundlesOf(id)).toEqual([by(8, 84)]);
    await adjust(['UNIT'], 'UNIT', 10).expect(201);
    expect(await bundlesOf(id)).toEqual([by(8, 84)]);
    expect((await call('get', `/products/${id}`)).body.price).toBe('10.50');
  });

  it('sends bundles to the register and describes a sale with them', async () => {
    const id = await create();
    const plain = await create({ bundles: undefined });
    const { body } = await call(
      'get',
      '/pos/sync/catalog?limit=1000',
      undefined,
      'CASHIER',
    ).expect(200);
    const sent = (productId: string) =>
      body.products.find((row: { id: string }) => row.id === productId);
    expect(sent(id).bundles).toEqual([{ quantity: 8, price: 74 }]);
    expect(sent(plain).bundles).toEqual([]);

    const [terminal] = await db.query(
      `INSERT INTO terminals ("terminalId", name, location, "organizationId") VALUES ('T-TEST', 'Counter 1', 'Main', $1) RETURNING id`,
      [orgId],
    );
    const [order] = await db.query(
      `INSERT INTO orders ("orderNumber", "posLocalId", "terminalId", "organizationId", subtotal, "taxAmount", "discountAmount", "totalAmount", status)
       VALUES ('1', $1, $3, $2, 148, 0, 0, 148, 'COMPLETED') RETURNING id`,
      [randomUUID(), orgId, terminal.id],
    );
    for (const productId of [id, plain]) {
      await db.query(
        `INSERT INTO order_items ("orderId", "productId", sku, name, quantity, "unitPrice", "taxRate", "discountAmount", subtotal, total)
         VALUES ($1, $2, 'S', 'Juice', 8, 9.25, 0, 0, 74, 74)`,
        [order.id, productId],
      );
    }
    const { items } = (await call('get', `/orders/${order.id}`).expect(200))
      .body as { items: any[] };
    const line = (productId: string) =>
      items.find((item) => item.productId === productId);
    expect(line(id)).toMatchObject({
      bundles: [{ quantity: 8, price: 74 }],
      piecePrice: 10,
    });
    expect(line(plain)).not.toHaveProperty('bundles');
  });
});
