import { randomUUID } from 'crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { UserRole } from '@pos/shared-types';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { promoEndsAt } from '../src/common/promo';
import { businessCalendarDay } from '../src/modules/financials/financials.range';

/**
 * Promo products are archived by stock changes and by the clock. The database
 * is wiped, so it needs its own URL:
 *
 *   TEST_DATABASE_URL=postgresql://…/pos_test npm run test:e2e -- promo
 */
const url = process.env.TEST_DATABASE_URL ?? '';
const usable = /\/[^/?]*test[^/?]*(\?|$)/.test(url);
const suite = usable ? describe : describe.skip;

const day = (offset: number) => businessCalendarDay(new Date(), offset).date;

suite('promo products (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;
  let orgId: string;
  let supplierId: string;
  let address = '';
  let scheduler: { archiveEndedPromos(): Promise<void> };
  const users: Record<string, { id: string; token: string }> = {};

  const call = (
    method: 'get' | 'post' | 'put' | 'delete',
    path: string,
    body?: object,
    role = 'ADMIN',
  ) => {
    const sent = request(address)
      [method](path)
      .set('Authorization', `Bearer ${users[role].token}`);
    return body ? sent.send(body) : sent;
  };

  const form = (extra: object = {}) => ({
    sku: randomUUID().slice(0, 8),
    name: `Promo ${randomUUID().slice(0, 8)}`,
    price: 15,
    cost: 10,
    stockQuantity: 5,
    isPromo: true,
    ...extra,
  });
  const create = async (extra: object = {}): Promise<string> =>
    (await call('post', '/products', form(extra)).expect(201)).body.id;
  const read = async (id: string): Promise<any> =>
    (await call('get', `/products/${id}`).expect(200)).body;
  /** Who archived it, or null while it is for sale. */
  const archivedBy = async (id: string): Promise<string | null> => {
    const product = await read(id);
    return product.deletedAt ? product.deletedByName : null;
  };
  /** As if the days went by since the product was saved. */
  const endOn = (id: string, date: string) =>
    db.query(`UPDATE products SET "promoEndsOn" = $2 WHERE id = $1`, [
      id,
      date,
    ]);

  function sale(lines: Array<[string, number]>, extra: object = {}) {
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
  async function sell(...lines: Array<[string, number]>): Promise<string> {
    const { body } = await call(
      'post',
      '/pos/sync',
      {
        terminalId: 'T-TEST',
        orders: [sale(lines)],
        payments: [],
        sentAt: new Date(),
      },
      'CASHIER',
    ).expect(200);
    expect(body.results.orders[0].status).toBe('SUCCESS');
    return body.results.orders[0].serverId;
  }
  const voidSale = (orderId: string) =>
    call('post', `/orders/${orderId}/void`, {}).expect(201);

  const line = (productId: string, quantity: number) => ({
    productId,
    productName: 'X',
    quantity,
    unitCost: 10,
    totalCost: quantity * 10,
  });
  const deliver = async (id: string, quantity: number, status = 'RECEIVED') => {
    const { body } = await call('post', '/inventory-deliveries', {
      supplierId,
      supplier: 'Supplier',
      deliveryDate: new Date().toISOString(),
      status,
      items: [line(id, quantity)],
      totalCost: 0,
    }).expect(201);
    return body.id as string;
  };
  async function count(id: string, countedQuantity: number) {
    const { body } = await call('get', `/inventory-variances/stock/${id}`);
    await call('post', '/inventory-variances', {
      items: [
        {
          productId: id,
          countedQuantity,
          systemQuantity: body.stockQuantity,
          stockReadAt: body.readAt,
        },
      ],
    }).expect(201);
  }
  const applyCount = (id: string) =>
    call('post', '/inventory-variances/apply', { productIds: [id] }).expect(
      201,
    );
  const countsOf = (id: string): Promise<any[]> =>
    db.query(`SELECT * FROM inventory_variance_counts WHERE "productId" = $1`, [
      id,
    ]);
  const catalog = async (): Promise<any[]> =>
    (await call('get', '/pos/sync/catalog?limit=1000').expect(200)).body
      .products;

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
    scheduler = app.get(
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('../src/modules/products/promo-scheduler.service')
        .PromoSchedulerService,
    );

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
  }, 60000);

  afterAll(async () => {
    await app?.close();
  });

  describe('selling out', () => {
    it('archives a promo with its last piece, and not a regular product', async () => {
      const promo = await create();
      const regular = await create({ isPromo: false });
      await sell([promo, 4], [regular, 4]);
      expect(await archivedBy(promo)).toBeNull();
      const before = (await call('get', '/pos/sync/catalog')).body.asOf;

      await sell([promo, 1], [regular, 1]);
      expect(await read(promo)).toMatchObject({
        stockQuantity: 0,
        deletedByName: 'Promo sold out',
        deletedByUserId: null,
      });
      expect(await archivedBy(regular)).toBeNull();

      const listed = (await call('get', '/products')).body;
      const archived = (await call('get', '/products?archived=true')).body;
      const has = (rows: any[], id: string) => rows.some((p) => p.id === id);
      expect([has(listed, promo), has(archived, promo)]).toEqual([false, true]);
      expect(has(listed, regular)).toBe(true);

      // A register that already has it is told to drop it.
      expect(has(await catalog(), promo)).toBe(false);
      const total = listed.length;
      const { body } = await call(
        'get',
        `/pos/sync/catalog?since=${before}&count=${total}&stockSum=0`,
      );
      expect(body.removedIds).toContain(promo);
    });

    it('archives it when more was sold than there was, and keeps the shortage', async () => {
      const promo = await create({ stockQuantity: 2 });
      await sell([promo, 3]);
      expect(await archivedBy(promo)).toBe('Promo sold out');
      // Another register was offline and sold one more.
      await sell([promo, 1]);
      const short = await db.query(
        `SELECT "shortageQuantity" FROM inventory_shortages WHERE "productId" = $1`,
        [promo],
      );
      expect(short).toHaveLength(2);
      expect(await read(promo)).toMatchObject({ stockQuantity: 0 });
    });

    it('takes every piece once when registers race for the last ones', async () => {
      const promo = await create({ stockQuantity: 6 });
      await Promise.all(Array.from({ length: 10 }, () => sell([promo, 1])));
      expect(await read(promo)).toMatchObject({
        stockQuantity: 0,
        deletedByName: 'Promo sold out',
      });
      const [{ units }] = await db.query(
        `SELECT SUM("openQuantity")::int AS units FROM inventory_shortages WHERE "productId" = $1`,
        [promo],
      );
      expect(units).toBe(4);
    });

    it('comes back with a voided sale, and can sell out again', async () => {
      const promo = await create();
      const orderId = await sell([promo, 5]);
      expect(await archivedBy(promo)).toBe('Promo sold out');
      await voidSale(orderId);
      expect(await read(promo)).toMatchObject({
        stockQuantity: 5,
        isPromo: true,
        deletedAt: null,
        deletedByName: null,
      });
      await sell([promo, 5]);
      expect(await archivedBy(promo)).toBe('Promo sold out');
    });

    it('stays archived after a void when it was archived by hand or is over', async () => {
      const byHand = await create();
      const first = await sell([byHand, 4]);
      await call('delete', `/products/${byHand}`).expect(204);
      await voidSale(first);
      expect(await read(byHand)).toMatchObject({
        stockQuantity: 5,
        deletedByName: 'ADMIN user',
      });

      const over = await create({ promoEndsOn: day(0) });
      const second = await sell([over, 5]);
      await endOn(over, day(-1));
      await voidSale(second);
      expect(await read(over)).toMatchObject({
        stockQuantity: 5,
        deletedByName: 'Promo sold out',
      });
    });

    it('waits at zero for its first delivery, and comes back with a later one', async () => {
      const promo = await create({ stockQuantity: 0 });
      expect(await archivedBy(promo)).toBeNull();
      await sell([promo, 1]);
      expect(await archivedBy(promo)).toBeNull();
      await deliver(promo, 5);
      const waiting = await deliver(promo, 3, 'PENDING');
      await sell([promo, 5]);
      expect(await archivedBy(promo)).toBe('Promo sold out');
      await call('put', `/inventory-deliveries/${waiting}`, {
        status: 'RECEIVED',
      }).expect(200);
      expect(await read(promo)).toMatchObject({
        stockQuantity: 3,
        deletedAt: null,
      });
    });

    it('archives it when the rest goes back to the supplier', async () => {
      const promo = await create();
      const giveBack = (quantity: number) =>
        call('post', '/inventory-returns', {
          supplierId,
          returnedItems: [line(promo, quantity)],
        }).expect(201);
      await giveBack(2);
      expect(await archivedBy(promo)).toBeNull();
      await giveBack(3);
      expect(await archivedBy(promo)).toBe('Promo sold out');
    });

    it('archives it when a count finds none left', async () => {
      const promo = await create();
      await count(promo, 0);
      expect(await archivedBy(promo)).toBeNull();
      await applyCount(promo);
      expect(await archivedBy(promo)).toBe('Promo sold out');
      expect(await countsOf(promo)).toMatchObject([{ status: 'APPLIED' }]);
    });

    it('stays while a saved count found more on the shelf', async () => {
      const promo = await create({ stockQuantity: 2 });
      await count(promo, 6);
      await sell([promo, 2]);
      expect(await read(promo)).toMatchObject({
        stockQuantity: 0,
        deletedAt: null,
      });
      await applyCount(promo);
      expect(await read(promo)).toMatchObject({ stockQuantity: 4 });
      await sell([promo, 4]);
      expect(await archivedBy(promo)).toBe('Promo sold out');
    });

    it('is not archived again right after an admin restores it', async () => {
      const promo = await create({ stockQuantity: 1 });
      await sell([promo, 1]);
      await call('post', `/products/${promo}/restore`).expect(201);
      await scheduler.archiveEndedPromos();
      await sell([promo, 1]);
      expect(await read(promo)).toMatchObject({
        isPromo: true,
        deletedAt: null,
      });
    });
  });

  describe('the last day', () => {
    it('archives a promo after its last day, with what is left', async () => {
      const today = await create({ promoEndsOn: day(0) });
      const open = await create();
      const over = await create({ promoEndsOn: day(0) });
      const byHand = await create({ promoEndsOn: day(0) });
      await call('delete', `/products/${byHand}`).expect(204);
      await count(over, 4);
      await endOn(over, day(-1));
      await endOn(byHand, day(-1));

      await scheduler.archiveEndedPromos();
      expect(await read(over)).toMatchObject({
        stockQuantity: 5,
        deletedByName: 'Promo ended',
        deletedByUserId: null,
      });
      expect(await countsOf(over)).toEqual([]);
      expect(await archivedBy(today)).toBeNull();
      expect(await archivedBy(open)).toBeNull();
      expect(await archivedBy(byHand)).toBe('ADMIN user');
    });

    it('tells registers when it ends', async () => {
      const promo = await create({ promoEndsOn: day(3) });
      const open = await create();
      const products = await catalog();
      const sent = (id: string) => products.find((p) => p.id === id);
      expect(sent(promo).promoEndsAt).toBe(promoEndsAt(day(3)));
      expect(sent(open).promoEndsAt).toBeUndefined();
    });

    it('still takes a sale that an offline register made before it ended', async () => {
      const promo = await create();
      await endOn(promo, day(-1));
      await scheduler.archiveEndedPromos();
      await sell([promo, 2]);
      expect(await read(promo)).toMatchObject({
        stockQuantity: 3,
        deletedByName: 'Promo ended',
      });
    });

    it('drops the old last day when an admin restores it', async () => {
      const promo = await create();
      const unlimited = await create({
        infiniteStock: true,
        promoEndsOn: day(0),
      });
      await endOn(promo, day(-1));
      await endOn(unlimited, day(-1));
      await scheduler.archiveEndedPromos();
      for (const id of [promo, unlimited]) {
        expect(await archivedBy(id)).toBe('Promo ended');
        await call('post', `/products/${id}/restore`).expect(201);
      }
      await scheduler.archiveEndedPromos();
      expect(await read(promo)).toMatchObject({
        deletedAt: null,
        isPromo: true,
        promoEndsOn: null,
      });
      // Without a last day it would be a promo that never ends.
      expect(await read(unlimited)).toMatchObject({
        deletedAt: null,
        isPromo: false,
        promoEndsOn: null,
      });
    });
  });

  describe('the product form', () => {
    it('refuses dates and settings that make no sense', async () => {
      for (const extra of [
        { promoEndsOn: day(-1) },
        { promoEndsOn: '2027-02-30' },
        { promoEndsOn: '2999-01-01T00:00:00Z' },
        { promoEndsOn: 'soon' },
        { infiniteStock: true },
      ]) {
        await call('post', '/products', form(extra)).expect(400);
      }
      const promo = await create();
      for (const extra of [{ promoEndsOn: day(-1) }, { infiniteStock: true }]) {
        await call('put', `/products/${promo}`, extra).expect(400);
      }
      expect(await read(promo)).toMatchObject({
        promoEndsOn: null,
        infiniteStock: false,
      });
    });

    it('lets a manager set it, writes it down, and keeps it on other edits', async () => {
      const id = await create({ isPromo: false, promoEndsOn: day(5) });
      expect(await read(id)).toMatchObject({
        isPromo: false,
        promoEndsOn: null,
      });
      const edit = (body: object) =>
        call('put', `/products/${id}`, body, 'MANAGER').expect(200);
      await edit({ isPromo: true, promoEndsOn: '2999-01-15' });
      await edit({ name: 'Renamed' });
      expect(await read(id)).toMatchObject({
        isPromo: true,
        promoEndsOn: '2999-01-15',
      });
      await edit({ promoEndsOn: '' });
      await edit({ isPromo: false });
      const { editHistory, ...product } = await read(id);
      expect(product).toMatchObject({ isPromo: false, promoEndsOn: null });
      expect(
        editHistory
          .flatMap(({ changes }: any) => changes)
          .filter(({ label }: any) => label === 'Promo')
          .map(({ from, to }: any) => [from, to]),
      ).toEqual([
        ['No', 'Until Jan 15, 2999 or sold out'],
        ['Until Jan 15, 2999 or sold out', 'Until sold out'],
        ['Until sold out', 'No'],
      ]);
      await call('put', `/products/${id}`, { isPromo: true }, 'CASHIER').expect(
        403,
      );
    });

    it('does not list a promo as a duplicate of the regular product', async () => {
      const barcode = '4800000000017';
      const regular = await create({ isPromo: false, barcode });
      const other = await create({ barcode });
      const groups = async () =>
        JSON.stringify(
          (await call('get', '/product-duplicates').expect(200)).body.groups,
        );
      expect(await groups()).not.toContain(regular);
      await call('put', `/products/${other}`, { isPromo: false }).expect(200);
      expect(await groups()).toContain(regular);
    });
  });
});
