import { randomUUID } from 'crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { UserRole } from '@pos/shared-types';
import {
  changeExternalUnitCost,
  deliveryPriceOverrides,
  KEEP_SAVED_PRICES,
  TierPricingFields,
  tierPricingFromProduct,
} from '@pos/shared-utils';
import request from 'supertest';
import { DataSource } from 'typeorm';

/**
 * Runs against a real Postgres, because the rules here depend on row locks
 * and rollback. The database is wiped, so it needs its own URL:
 *
 *   TEST_DATABASE_URL=postgresql://…/pos_test npm run test:e2e -- pricing
 */
const url = process.env.TEST_DATABASE_URL ?? '';
const usable = /\/[^/?]*test[^/?]*(\?|$)/.test(url);
const suite = usable ? describe : describe.skip;

suite('pricing (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;
  let orgId: string;
  let supplierId: string;
  const users: Record<string, { id: string; token: string }> = {};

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

  async function addProduct(extra: Record<string, unknown> = {}) {
    const id = randomUUID();
    const row: Record<string, unknown> = {
      id,
      sku: `SKU-${id.slice(0, 8)}`,
      name: `Product ${id.slice(0, 8)}`,
      price: 15,
      cost: 10,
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
    (await as('ADMIN').get(`/pricing/history?productId=${id}&limit=100`)).body
      .data as any[];
  const change = (
    id: string,
    changes: Array<[string, number, number]>,
    extra: object = {},
    role = 'ADMIN',
  ) =>
    as(role).post(`/pricing/products/${id}/prices`, {
      expectedCost: 10,
      changes: changes.map(([format, expectedPrice, newPrice]) => ({
        format,
        expectedPrice,
        newPrice,
      })),
      ...extra,
    });

  const deliveryLine = (productId: string, extra: object = {}) => ({
    productId,
    productName: 'X',
    quantity: 5,
    unitCost: 10,
    totalCost: 50,
    ...extra,
  });
  const deliveryBody = (items: object[], extra: object = {}) => ({
    supplierId,
    supplier: 'Supplier',
    deliveryDate: new Date().toISOString(),
    status: 'RECEIVED',
    items,
    totalCost: 0,
    ...extra,
  });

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
  }, 60000);

  afterAll(async () => {
    await app?.close();
  });

  it('adds the same table by migration as the entity describes', async () => {
    await db.query(`DROP TABLE price_changes`);
    await db.query(`DELETE FROM migrations WHERE name LIKE 'PriceChanges%'`);
    await db.runMigrations();
    const log = await db.driver.createSchemaBuilder().log();
    expect(
      log.upQueries
        .map((entry) => entry.query)
        .filter((sql) => /price_changes/i.test(sql)),
    ).toEqual([]);
  });

  describe('changing prices', () => {
    it('saves several formats at once and records who, when, and what', async () => {
      const id = await addProduct({
        category: 'Electrical',
        packQuantity: 10,
        packPrice: 140,
        halfPackQuantity: 5,
        halfPackPrice: 75,
        markupPercentage: 50,
      });
      await change(
        id,
        [
          ['UNIT', 15, 16],
          ['PACK', 140, 150],
          ['HALF_PACK', 75, 80],
        ],
        { note: 'Supplier increase' },
        'MANAGER',
      ).expect(201);
      expect(await productRow(id)).toMatchObject({
        price: '16.00',
        packPrice: '150.00',
        halfPackPrice: '80.00',
        cost: '10.00',
        stockQuantity: 50,
        markupPercentage: '60.00',
        packMarkupPercentage: null,
      });
      const rows = await historyOf(id);
      expect(rows).toHaveLength(3);
      expect(new Set(rows.map((row) => row.batchId)).size).toBe(1);
      expect(rows.find((row) => row.format === 'PACK')).toMatchObject({
        previousPrice: 140,
        newPrice: 150,
        previousMargin: 28.57,
        newMargin: 33.33,
        method: 'MANUAL',
        category: 'Electrical',
        note: 'Supplier increase',
        changedByName: 'MANAGER user',
        changedByUserId: users.MANAGER.id,
        currentPrice: 150,
        restorable: true,
      });
      // Review shows the same edit to the admin.
      const { editHistory } = await productRow(id);
      expect(editHistory[0].changes).toContainEqual({
        label: 'Pack price',
        from: '₱140.00',
        to: '₱150.00',
      });
    });

    it('refuses bad prices and saves none of the others', async () => {
      const id = await addProduct({ packQuantity: 10, packPrice: 140 });
      const refused = async (
        changes: Array<[string, number, number]>,
        status: number,
        extra = {},
        role = 'ADMIN',
      ) => {
        const response = await change(id, changes, extra, role);
        expect(response.status).toBe(status);
        return String(response.body.message);
      };
      expect(
        await refused(
          [
            ['UNIT', 15, 16],
            ['PACK', 140, 99.99],
          ],
          400,
        ),
      ).toContain('cannot be below its cost of ₱100.00');
      await refused([['UNIT', 15, -1]], 400);
      await refused([['UNIT', 15, 0]], 400);
      await refused([['UNIT', 15, 16.005]], 400);
      await refused([['HALF_PACK', 80, 90]], 400);
      await refused([['UNIT', 15, 15]], 400);
      await refused([['UNIT', 14, 16]], 409);
      await refused([['UNIT', 15, 16]], 409, { expectedCost: 9 });
      await refused([['UNIT', 15, 16]], 403, {}, 'CASHIER');
      expect(await productRow(id)).toMatchObject({
        price: '15.00',
        packPrice: '140.00',
        editHistory: null,
      });
      expect(await historyOf(id)).toEqual([]);
    });

    it('can repair one price while another is still below cost', async () => {
      const id = await addProduct({
        price: 9,
        packQuantity: 10,
        packPrice: 95,
      });
      await change(id, [['UNIT', 9, 12]]).expect(201);
      expect(await productRow(id)).toMatchObject({
        price: '12.00',
        packPrice: '95.00',
      });
    });

    describe('saving all at once', () => {
      const item = (
        productId: string,
        changes: Array<[string, number, number]>,
        expectedCost = 10,
      ) => ({
        productId,
        expectedCost,
        changes: changes.map(([format, expectedPrice, newPrice]) => ({
          format,
          expectedPrice,
          newPrice,
        })),
      });
      const saveAll = (products: object[], role = 'ADMIN', extra = {}) =>
        as(role).post('/pricing/prices', { products, ...extra });

      it('saves every product as one entry in the history', async () => {
        const first = await addProduct({ packQuantity: 10, packPrice: 140 });
        const second = await addProduct({ price: 20 });
        const [{ now }] = await db.query(`SELECT localtimestamp AS now`);
        const response = await saveAll(
          [
            item(first, [
              ['UNIT', 15, 16],
              ['PACK', 140, 150],
            ]),
            item(second, [['UNIT', 20, 22.5]]),
          ],
          'MANAGER',
          { note: 'New year prices' },
        ).expect(201);
        expect(
          Object.fromEntries(
            response.body.map((row: any) => [row.id, Number(row.price)]),
          ),
        ).toEqual({ [first]: 16, [second]: 22.5 });
        expect(await productRow(first)).toMatchObject({
          price: '16.00',
          packPrice: '150.00',
          cost: '10.00',
          stockQuantity: 50,
        });
        const saved = await productRow(second);
        expect(saved.price).toBe('22.50');
        // Registers download what changed since their last sync.
        expect(saved.updatedAt.getTime()).toBeGreaterThanOrEqual(now.getTime());
        const rows = [
          ...(await historyOf(first)),
          ...(await historyOf(second)),
        ];
        expect(rows).toHaveLength(3);
        expect(new Set(rows.map((row) => row.batchId)).size).toBe(1);
        expect(new Set(rows.map((row) => row.note))).toEqual(
          new Set(['New year prices']),
        );
      });

      it('saves none when one no longer matches, and names every problem', async () => {
        const good = await addProduct();
        const moved = await addProduct({ name: 'Moved price', price: 18 });
        const costlier = await addProduct({ name: 'New cost', cost: 12 });
        const { body } = await saveAll([
          item(good, [['UNIT', 15, 16]]),
          item(moved, [['UNIT', 15, 16]]),
          item(costlier, [['UNIT', 15, 16]]),
        ]).expect(409);
        expect(body.message).toContain('No prices were changed.');
        expect(body.message).toContain('Moved price was changed to ₱18.00');
        expect(body.message).toContain(
          'The cost of New cost changed to ₱12.00',
        );
        expect(await productRow(good)).toMatchObject({
          price: '15.00',
          editHistory: null,
        });
        expect(await historyOf(good)).toEqual([]);
      });

      it('refuses prices below cost, repeats, archived products, and cashiers', async () => {
        const id = await addProduct();
        const archived = await addProduct({ deletedAt: new Date() });
        const change = item(id, [['UNIT', 15, 16]]);
        await saveAll([]).expect(400);
        await saveAll([change, change]).expect(400);
        await saveAll([change], 'CASHIER').expect(403);
        await saveAll([item(id, [['UNIT', 15, 9.99]])]).expect(409);
        await saveAll([change, item(archived, [['UNIT', 15, 16]])]).expect(409);
        await saveAll([change, item(randomUUID(), [['UNIT', 15, 16]])]).expect(
          409,
        );
        expect((await productRow(id)).price).toBe('15.00');
      });

      it('does not deadlock when two people save the same products', async () => {
        const ids = await Promise.all(
          Array.from({ length: 20 }, () => addProduct()),
        );
        const responses = await Promise.all(
          [ids, [...ids].reverse()].map((list, index) =>
            saveAll(list.map((id) => item(id, [['UNIT', 15, 16 + index]]))),
          ),
        );
        expect(responses.map(({ status }) => status).sort()).toEqual([
          201, 409,
        ]);
        const prices = await Promise.all(
          ids.map(async (id) => (await productRow(id)).price),
        );
        expect(new Set(prices).size).toBe(1);
      });
    });

    it('lets one of two people win and tells the other', async () => {
      const id = await addProduct();
      const responses = await Promise.all(
        [16, 17, 18, 19].map((price) => change(id, [['UNIT', 15, price]])),
      );
      expect(responses.map((response) => response.status).sort()).toEqual([
        201, 409, 409, 409,
      ]);
      expect(await historyOf(id)).toHaveLength(1);
    });

    it('keeps other stores out', async () => {
      const [{ id: otherOrg }] = await db.query(
        `INSERT INTO organizations (name, slug) VALUES ('Other', $1) RETURNING id`,
        [randomUUID()],
      );
      const id = await addProduct({ organizationId: otherOrg });
      await change(id, [['UNIT', 15, 16]]).expect(404);
      const listed = await as('ADMIN').get('/pricing/products').expect(200);
      expect(listed.body.some((row: any) => row.id === id)).toBe(false);
    });
  });

  describe('restoring', () => {
    it('puts the old price back as a new entry', async () => {
      const id = await addProduct();
      await change(id, [['UNIT', 15, 18]]).expect(201);
      const [first] = await historyOf(id);
      const restore = (role: string, expectedPrice: number) =>
        as(role).post(`/pricing/history/${first.id}/restore`, {
          expectedPrice,
        });
      await restore('MANAGER', 18).expect(403);
      await restore('ADMIN', 17).expect(409);
      await restore('ADMIN', 18).expect(201);
      expect((await productRow(id)).price).toBe('15.00');
      const rows = await historyOf(id);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        method: 'RESTORE',
        restoredFromId: first.id,
        previousPrice: 18,
        newPrice: 15,
      });
    });

    it('refuses a price below today’s cost or for another pack size', async () => {
      const id = await addProduct({ packQuantity: 10, packPrice: 120 });
      await change(id, [
        ['UNIT', 15, 20],
        ['PACK', 120, 180],
      ]).expect(201);
      await db.query(
        `UPDATE products SET cost = 16, "packQuantity" = 8 WHERE id = $1`,
        [id],
      );
      const rows = await historyOf(id);
      const restore = (format: string, expectedPrice: number) =>
        as('ADMIN').post(
          `/pricing/history/${rows.find((row) => row.format === format).id}/restore`,
          { expectedPrice },
        );
      expect((await restore('UNIT', 20).expect(400)).body.message).toContain(
        'below its cost',
      );
      expect((await restore('PACK', 180).expect(400)).body.message).toContain(
        '10 pieces',
      );
    });
  });

  describe('changes made elsewhere', () => {
    it('records the product form and refuses one opened before a price change', async () => {
      const id = await addProduct();
      const form = (price: number, expectedPrice: number) =>
        as('ADMIN').put(`/products/${id}`, {
          name: 'Renamed',
          cost: 10,
          price,
          expected: { cost: 10, price: expectedPrice, packPrice: null },
        });
      await change(id, [['UNIT', 15, 17]]).expect(201);
      expect((await form(15, 15).expect(409)).body.message).toContain('₱17.00');
      expect((await productRow(id)).price).toBe('17.00');
      await form(19, 17).expect(200);
      expect((await historyOf(id))[0]).toMatchObject({
        method: 'PRODUCT_FORM',
        previousPrice: 17,
        newPrice: 19,
      });
    });

    it('does not undo a price when a product is edited at the same time', async () => {
      const id = await addProduct({
        supplierId,
        packQuantity: 10,
        packPrice: 140,
      });
      const responses = await Promise.all([
        change(id, [['UNIT', 15, 17]]),
        as('ADMIN').put(`/products/${id}`, { name: 'A' }),
        as('ADMIN').put(`/products/${id}`, { barcode: '123' }),
        as('ADMIN').post(`/products/${id}/dismiss-edits`),
        as('ADMIN').post(
          '/inventory-deliveries',
          deliveryBody([deliveryLine(id)]),
        ),
      ]);
      expect(responses.map((r) => [r.status, r.body.message])).toEqual([
        [201, undefined],
        [200, undefined],
        [200, undefined],
        [201, undefined],
        [201, undefined],
      ]);
      expect(await productRow(id)).toMatchObject({
        price: '17.00',
        name: 'A',
        barcode: '123',
        stockQuantity: 55,
        packPrice: '140.00',
        supplierId,
      });
    });

    it('keeps the margin of a typed price when a delivery raises the cost', async () => {
      const id = await addProduct({ markupPercentage: 50 });
      await change(id, [['UNIT', 15, 20]]).expect(201);
      const { body } = await as('ADMIN')
        .post(
          '/inventory-deliveries',
          deliveryBody([
            deliveryLine(id, { unitCost: 12, updateProductCost: true }),
          ]),
        )
        .expect(201);
      expect(await productRow(id)).toMatchObject({
        cost: '12.00',
        price: '24.00',
      });
      expect((await historyOf(id))[0]).toMatchObject({
        method: 'DELIVERY',
        deliveryId: body.id,
        previousPrice: 20,
        newPrice: 24,
        previousMargin: 50,
        newMargin: 50,
        changedByName: 'ADMIN user',
      });
    });

    it('does not bring old prices back when a received delivery is saved again', async () => {
      const id = await addProduct();
      const other = await addProduct();
      const lines = [
        deliveryLine(id, { updateProductCost: true, priceOverride: 14 }),
        deliveryLine(other, { updateProductCost: true, priceOverride: 14 }),
      ];
      const { body } = await as('ADMIN')
        .post('/inventory-deliveries', deliveryBody(lines))
        .expect(201);
      await change(id, [['UNIT', 14, 17]]).expect(201);

      const save = (items: object[]) =>
        as('ADMIN')
          .put(`/inventory-deliveries/${body.id}`, { notes: 'x', items })
          .expect(200);
      await save([{ ...lines[0], quantity: 6 }, lines[1]]);
      expect(await productRow(id)).toMatchObject({
        price: '17.00',
        stockQuantity: 56,
      });
      // Editing one line leaves the prices of the others alone.
      await save([
        { ...lines[0], quantity: 6 },
        { ...lines[1], priceOverride: 13 },
      ]);
      expect((await productRow(id)).price).toBe('17.00');
      expect((await productRow(other)).price).toBe('13.00');
    });
  });

  describe('another pack size after a delivery was entered', () => {
    const packOf8 = { packQuantity: 8, packPrice: 110 };

    /** Five packs of 8, with the prices the delivery form sends. */
    async function fivePacks(
      id: string,
      unitCost: number,
      typed: Partial<TierPricingFields> = {},
    ) {
      const { fields } = changeExternalUnitCost(
        tierPricingFromProduct(await productRow(id)),
        KEEP_SAVED_PRICES,
        unitCost,
      );
      return deliveryLine(id, {
        quantity: 40,
        unitCost,
        updateProductCost: true,
        packInfo: { type: 'PACK', packs: 5, unitsPerPack: 8 },
        ...deliveryPriceOverrides({ ...fields, ...typed }),
      });
    }
    const save = async (line: object, status = 'PENDING') =>
      (
        await as('ADMIN')
          .post('/inventory-deliveries', deliveryBody([line], { status }))
          .expect(201)
      ).body;
    const update = (id: string, body: object) =>
      as('ADMIN').put(`/inventory-deliveries/${id}`, body);
    const receive = (id: string) => update(id, { status: 'RECEIVED' });
    const editProduct = (id: string, body: object) =>
      as('ADMIN').put(`/products/${id}`, body).expect(200);

    it('leaves a received delivery and its stock as they were', async () => {
      const id = await addProduct(packOf8);
      const delivery = await save(await fivePacks(id, 10), 'RECEIVED');
      await editProduct(id, { packQuantity: 6, packPrice: 85 });
      const { body } = await update(delivery.id, { notes: 'x' }).expect(200);
      expect(body.items[0]).toMatchObject({
        quantity: 40,
        totalCost: 400,
        packInfo: { packs: 5, unitsPerPack: 8 },
      });
      expect(await productRow(id)).toMatchObject({
        stockQuantity: 90,
        packQuantity: 6,
        packPrice: '85.00',
      });
    });

    it('keeps the new size when a delivery saved before it is received', async () => {
      const id = await addProduct(packOf8);
      const delivery = await save(await fivePacks(id, 11));
      await editProduct(id, { price: 16, packQuantity: 6, packPrice: 85 });
      await receive(delivery.id).expect(200);
      expect(await productRow(id)).toMatchObject({
        stockQuantity: 90,
        cost: '11.00',
        price: '16.00',
        packQuantity: 6,
        packPrice: '85.00',
      });
    });

    it('prices the new size from the delivery cost when it has a markup', async () => {
      const id = await addProduct({ ...packOf8, packMarkupPercentage: 20 });
      const delivery = await save(await fivePacks(id, 11));
      await editProduct(id, {
        packQuantity: 6,
        packPrice: 75,
        packMarkupPercentage: 25,
      });
      await receive(delivery.id).expect(200);
      expect(await productRow(id)).toMatchObject({
        packQuantity: 6,
        packMarkupPercentage: '25.00',
        packPrice: '82.50',
      });
    });

    it('still applies what was typed on the delivery', async () => {
      const id = await addProduct(packOf8);
      const delivery = await save(
        await fivePacks(id, 10, { packQuantity: '12', packPrice: '170' }),
      );
      await editProduct(id, { price: 16, packQuantity: 6, packPrice: 85 });
      await receive(delivery.id).expect(200);
      expect(await productRow(id)).toMatchObject({
        price: '16.00',
        packQuantity: 12,
        packPrice: '170.00',
      });
    });

    it('applies every price shown when the product did not change', async () => {
      const id = await addProduct({ ...packOf8, markupPercentage: 50 });
      const delivery = await save(
        await fivePacks(id, 12, { packPrice: '125' }),
      );
      await receive(delivery.id).expect(200);
      expect(await productRow(id)).toMatchObject({
        cost: '12.00',
        price: '18.00',
        packQuantity: 8,
        packPrice: '125.00',
      });
    });

    it('compares with the first save, and ignores what the client sends', async () => {
      const id = await addProduct(packOf8);
      const other = await addProduct();
      const line = await fivePacks(id, 10);
      const delivery = await save(line);
      await editProduct(id, { packQuantity: 6, packPrice: 85 });
      const [saved] = delivery.items;
      expect(saved.pricingWhenSaved).toMatchObject({ packQuantity: 8 });
      await update(delivery.id, {
        items: [
          { ...saved, quantity: 48, pricingWhenSaved: { packQuantity: 6 } },
          deliveryLine(other),
        ],
      }).expect(200);
      await receive(delivery.id).expect(200);
      expect(await productRow(id)).toMatchObject({
        stockQuantity: 98,
        packQuantity: 6,
        packPrice: '85.00',
      });
    });

    it('starts over when a received delivery goes back to pending', async () => {
      const id = await addProduct(packOf8);
      const delivery = await save(
        await fivePacks(id, 10, { packQuantity: '12', packPrice: '170' }),
        'RECEIVED',
      );
      await update(delivery.id, { status: 'PENDING' }).expect(200);
      await editProduct(id, { packQuantity: 6, packPrice: 85 });
      await receive(delivery.id).expect(200);
      expect(await productRow(id)).toMatchObject({
        stockQuantity: 90,
        packQuantity: 6,
        packPrice: '85.00',
      });
    });

    it('refuses a cost above the new prices and receives nothing', async () => {
      const id = await addProduct(packOf8);
      const delivery = await save(await fivePacks(id, 13));
      await editProduct(id, { packQuantity: 6, packPrice: 70 });
      const { body } = await receive(delivery.id).expect(400);
      expect(body.message).toContain('Pack price cannot be below the cost');
      expect(await productRow(id)).toMatchObject({
        stockQuantity: 50,
        cost: '10.00',
        packPrice: '70.00',
      });
    });
  });

  it('filters the history', async () => {
    const id = await addProduct({ name: 'Cement 100% pure' });
    await change(id, [['UNIT', 15, 16]]).expect(201);
    const list = async (query: string) =>
      (await as('MANAGER').get(`/pricing/history?${query}`).expect(200)).body;
    expect((await list('search=100%25')).total).toBe(1);
    expect((await list('search=100%25&method=RESTORE')).total).toBe(0);
    expect((await list('search=100%25&format=PACK')).total).toBe(0);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    expect((await list(`search=100%25&startDate=${tomorrow}`)).total).toBe(0);
    await as('CASHIER').get('/pricing/history').expect(403);
  });

  it('lets an admin set the margin limits without losing other settings', async () => {
    const limits = { critical: 8, low: 12, good: 25 };
    expect((await as('ADMIN').get('/pricing/thresholds')).body).toEqual({
      critical: 5,
      low: 10,
      good: 20,
    });
    await db.query(
      `UPDATE organizations SET settings = '{"loyaltyExpiryDays": 30}' WHERE id = $1`,
      [orgId],
    );
    await as('MANAGER').put('/pricing/thresholds', limits).expect(403);
    await as('ADMIN')
      .put('/pricing/thresholds', { ...limits, low: 30 })
      .expect(400);
    await as('ADMIN').put('/pricing/thresholds', limits).expect(200);
    expect((await as('MANAGER').get('/pricing/thresholds')).body).toEqual(
      limits,
    );
    const [{ settings }] = await db.query(
      `SELECT settings FROM organizations WHERE id = $1`,
      [orgId],
    );
    expect(settings.loyaltyExpiryDays).toBe(30);
  });
});
