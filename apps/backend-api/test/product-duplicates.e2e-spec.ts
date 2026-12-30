import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { UserRole } from '@pos/shared-types';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { DataSource } from 'typeorm';

/**
 * Runs against a real Postgres. The database is wiped, so it needs its own URL:
 *
 *   TEST_DATABASE_URL=postgresql://…/pos_test npm run test:e2e -- product-duplicates
 */
const url = process.env.TEST_DATABASE_URL ?? '';
const usable = /\/[^/?]*test[^/?]*(\?|$)/.test(url);
const suite = usable ? describe : describe.skip;

suite('possible duplicate products (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;
  let orgId: string;
  let address = '';
  const tokens: Record<string, string> = {};

  const get = (role = 'ADMIN') =>
    request(address)
      .get('/product-duplicates')
      .set('Authorization', `Bearer ${tokens[role]}`);
  const post = (path: string, body: object, role = 'ADMIN') =>
    request(address)
      .post(`/product-duplicates/${path}`)
      .set('Authorization', `Bearer ${tokens[role]}`)
      .send(body);
  const found = async (role = 'ADMIN') => (await get(role).expect(200)).body;
  const names = async () =>
    (await found()).groups.map((group: any) =>
      group.products.map((product: any) => product.name),
    );

  const addProduct = async (
    name: string,
    extra: Record<string, unknown> = {},
  ) => {
    const id = randomUUID();
    const row: Record<string, unknown> = {
      id,
      name,
      sku: `SKU-${id.slice(0, 8)}`,
      price: 15,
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
  };
  const addStore = async (slug: string, roles: UserRole[]) => {
    const [{ id }] = await db.query(
      `INSERT INTO organizations (name, slug) VALUES ($1, $1) RETURNING id`,
      [slug],
    );
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AuthService } = require('../src/auth/auth.service');
    for (const role of roles) {
      const [user] = await db.query(
        `INSERT INTO users (email, name, password, role, "organizationId") VALUES ($1, $2, 'x', $3, $4) RETURNING id`,
        [`${role}@${slug}.local`, `${role} user`, role, id],
      );
      const session = await app.get(AuthService).issueSession(user.id);
      tokens[slug === 'main' ? role : slug] = session.accessToken;
    }
    return id as string;
  };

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
    orgId = await addStore('main', [
      UserRole.ADMIN,
      UserRole.MANAGER,
      UserRole.CASHIER,
    ]);
    await addStore('other', [UserRole.ADMIN]);
  }, 60000);

  beforeEach(() => db.query(`DELETE FROM products`));

  afterAll(async () => {
    await app?.close();
  });

  it('adds the same table by migration as the entity describes', async () => {
    await db.query(`DROP TABLE product_duplicate_dismissals`);
    await db.query(
      `DELETE FROM migrations WHERE name LIKE 'ProductDuplicates%'`,
    );
    await db.runMigrations();
    const log = await db.driver.createSchemaBuilder().log();
    expect(
      log.upQueries
        .map((entry) => entry.query)
        .filter((sql) => /product_duplicate/i.test(sql)),
    ).toEqual([]);
  });

  it('lists active products of this store with what helps to choose', async () => {
    const kept = await addProduct('Coke 1.5L', {
      barcode: '480001',
      stockQuantity: 12,
      cost: 10,
    });
    await addProduct('COKE 1500 ml', { status: 'INACTIVE' });
    await addProduct('Coke 1L');
    await addProduct('Coke 1.5 L', { deletedAt: new Date() });
    const [terminal] = await db.query(
      `INSERT INTO terminals ("terminalId", name, "organizationId") VALUES ('T-1', 'Counter', $1) RETURNING id`,
      [orgId],
    );
    const [cashier] = await db.query(
      `SELECT id FROM users WHERE role = 'CASHIER'`,
    );
    for (const [status, day] of [
      ['SYNCED', '2026-12-01 04:00'],
      ['SYNCED', '2026-12-05 04:00'],
      ['VOID', '2026-12-09 04:00'],
    ]) {
      const [order] = await db.query(
        `INSERT INTO orders ("orderNumber", "posLocalId", "organizationId", "terminalId", "cashierId", subtotal, "taxAmount", "totalAmount", status, "completedAt")
         VALUES ($1, gen_random_uuid(), $2, $3, $4, 15, 0, 15, $5, $6) RETURNING id`,
        [randomUUID(), orgId, terminal.id, cashier.id, status, day],
      );
      await db.query(
        `INSERT INTO order_items ("orderId", "productId", sku, name, quantity, "unitPrice", "taxRate", subtotal, total)
         VALUES ($1, $2, 'X', 'Coke', 1, 15, 0, 15, 15)`,
        [order.id, kept],
      );
    }

    const { groups, different } = await found();
    expect(different).toEqual([]);
    expect(groups).toHaveLength(1);
    expect(groups[0].reasons).toEqual(['NAME']);
    expect(groups[0].products).toHaveLength(2);
    const [first, second] = [...groups[0].products].sort((a: any) =>
      a.id === kept ? -1 : 1,
    );
    expect(first).toMatchObject({
      name: 'Coke 1.5L',
      barcode: '480001',
      stockQuantity: 12,
      cost: '10.00',
      status: 'ACTIVE',
      supplier: null,
      lastSoldAt: new Date('2026-12-05T04:00:00').toISOString(),
    });
    expect(second).toMatchObject({ status: 'INACTIVE', lastSoldAt: null });
    expect((await found('other')).groups).toEqual([]);
  });

  it('shows the last delivery of each, and what it cost then', async () => {
    const newer = await addProduct('Bear Brand', { cost: 9 });
    const older = await addProduct('Bearbrand', { cost: 12 });
    const free = await addProduct('bear  brand');
    await addProduct('BEAR BRAND');
    const [{ id: otherOrg }] = await db.query(
      `SELECT id FROM organizations WHERE slug = 'other'`,
    );
    const deliver = (
      day: string,
      items: Array<[id: string, unitCost: number, isFree?: boolean]>,
      {
        status = 'RECEIVED',
        deletedAt = null as Date | null,
        org = orgId,
      } = {},
    ) =>
      db.query(
        `INSERT INTO inventory_deliveries ("organizationId", supplier, "deliveryDate", "totalCost", items, status, "deletedAt")
         VALUES ($1, 'S', $2, 0, $3, $4, $5)`,
        [
          org,
          `${day} 04:00`,
          JSON.stringify(
            items.map(([productId, unitCost, isFree]) => ({
              productId,
              quantity: 1,
              unitCost,
              ...(isFree ? { isFree } : {}),
            })),
          ),
          status,
          deletedAt,
        ],
      );
    await deliver('2026-12-10', [
      [newer, 10],
      [newer, 10.5],
      [newer, 0, true],
    ]);
    await deliver('2026-12-01', [
      [newer, 8],
      [older, 12],
    ]);
    // None of these is a delivery that was paid for and received.
    await deliver('2026-12-15', [
      [newer, 0, true],
      [free, 0, true],
    ]);
    await deliver('2026-12-16', [[older, 20]], { status: 'PENDING' });
    await deliver('2026-12-17', [[older, 21]], { status: 'CANCELLED' });
    await deliver('2026-12-18', [[older, 22]], { deletedAt: new Date() });
    await deliver('2026-12-19', [[older, 23]], { org: otherOrg });

    const { groups } = await found();
    expect(groups).toHaveLength(1);
    const last = new Map(
      groups[0].products.map((row: any) => [row.id, row.lastDelivery]),
    );
    const at = (day: string) => new Date(`${day}T04:00:00`).toISOString();
    expect(last.size).toBe(4);
    expect(last.get(newer)).toEqual({
      at: at('2026-12-10'),
      isFree: false,
      unitCost: 10.5,
    });
    expect(last.get(older)).toEqual({
      at: at('2026-12-01'),
      isFree: false,
      unitCost: 12,
    });
    expect(last.get(free)).toEqual({
      at: at('2026-12-15'),
      isFree: true,
      unitCost: null,
    });
    expect([...last.values()].filter((value) => value === null)).toHaveLength(
      1,
    );
  });

  it('remembers what is not a duplicate, and can compare it again', async () => {
    const a = await addProduct('Bear Brand');
    const b = await addProduct('Bearbrand');
    const c = await addProduct('bear  brand');
    await post('different', { productIds: [a, b, c], productId: b }).expect(
      204,
    );
    await post('different', { productIds: [c, b, a], productId: b }).expect(
      204,
    );
    expect(await names()).toEqual([
      expect.arrayContaining(['Bear Brand', 'bear  brand']),
    ]);
    expect((await names())[0]).toHaveLength(2);
    const { different } = await found();
    expect(different).toHaveLength(2);
    expect(different[0]).toMatchObject({ markedByName: 'ADMIN user' });
    expect(
      different.every((pair: any) =>
        pair.products.some((product: any) => product.id === b),
      ),
    ).toBe(true);

    await post('different', { productIds: [a, c] }).expect(204);
    expect(await names()).toEqual([]);

    // Something new that matches all of them is still reported.
    await addProduct('BEAR BRAND');
    expect((await names())[0]).toHaveLength(4);

    await post('compare-again', { productIds: [a, b] }).expect(204);
    expect((await found()).different).toHaveLength(2);
    // Deleting a product takes its pairs with it.
    await db.query(`DELETE FROM products WHERE id = $1`, [c]);
    expect((await found()).different).toEqual([]);
  });

  it('keeps the rest of a group after one was archived or renamed', async () => {
    // Only the first one matches both of the others.
    const middle = await addProduct('Milo Powder', { barcode: '480001' });
    const left = await addProduct('Milo Powder', { barcode: '480002' });
    const right = await addProduct('Chocolate Drink', { barcode: '480001' });
    const all = [middle, left, right];
    const ids = async () =>
      (await found()).groups.map((group: any) =>
        group.products.map((product: any) => product.id).sort(),
      );
    expect(await ids()).toEqual([[...all].sort()]);

    await post('keep-together', { productIds: all }).expect(204);
    await db.query(`UPDATE products SET "deletedAt" = now() WHERE id = $1`, [
      middle,
    ]);
    expect(await ids()).toEqual([[left, right].sort()]);
    expect(await found()).toMatchObject({
      groups: [{ reasons: [] }],
      different: [],
    });

    // Saying they are different wins, also when it is kept again later.
    await post('different', { productIds: [left, right] }).expect(204);
    await post('keep-together', { productIds: all }).expect(204);
    expect(await ids()).toEqual([]);
    expect((await found()).different).toHaveLength(1);

    // Restored, it still matches each of them.
    await db.query(`UPDATE products SET "deletedAt" = NULL`);
    expect(await ids()).toEqual([[...all].sort()]);
    await post('compare-again', { productIds: [left, right] }).expect(204);
    expect((await found()).different).toEqual([]);
  });

  it('is for admins, and only for their own products', async () => {
    const a = await addProduct('Bear Brand');
    const b = await addProduct('Bearbrand');
    const body = { productIds: [a, b] };
    for (const role of ['MANAGER', 'CASHIER']) {
      await get(role).expect(403);
      await post('different', body, role).expect(403);
      await post('keep-together', body, role).expect(403);
      await post('compare-again', body, role).expect(403);
    }
    await post('different', body, 'other').expect(204);
    expect(await names()).toHaveLength(1);
    await post('different', body).expect(204);
    await post('compare-again', body, 'other').expect(204);
    expect(await names()).toEqual([]);
    await post('different', { productIds: [a] }).expect(400);
    await post('different', { productIds: ['x', 'y'] }).expect(400);
  });
});
