import { EntityManager, MoreThan } from 'typeorm';
import {
  InventoryShortage,
  ShortageActivity,
} from '../entities/inventory-shortage.entity';
import { InventoryVarianceCount } from '../entities/inventory-variance-count.entity';
import type { OrderEntity } from '../entities/order.entity';
import { OrderItemEntity } from '../entities/order-item.entity';
import { ProductEntity } from '../entities/product.entity';
import { TerminalEntity } from '../entities/terminal.entity';
import { adjustTrackedStock, sumStockByProduct } from './stock-quantity';

export interface StockActor {
  id?: string | null;
  userId?: string | null;
  name?: string | null;
  email?: string | null;
}

export function shortageActivity(
  actor: StockActor | null | undefined,
  action: string,
  note?: string,
): ShortageActivity {
  const trimmed = note?.trim();
  return {
    at: new Date().toISOString(),
    userId: actor?.id || actor?.userId || null,
    userName: actor?.name || actor?.email || 'System',
    action,
    ...(trimmed ? { note: trimmed } : {}),
  };
}

/** What a sale can take from stock, and what it is short. */
export function splitSaleQuantity(stock: number, quantity: number) {
  const available = Math.max(0, Math.round(Number(stock) || 0));
  const deducted = Math.min(available, Math.max(0, quantity));
  return { available, deducted, shortage: Math.max(0, quantity) - deducted };
}

/** Spreads the units taken for one product over its lines, in order. */
export function allocateDeduction(
  quantities: number[],
  deducted: number,
): number[] {
  let left = deducted;
  return quantities.map((quantity) => {
    const taken = Math.min(quantity, left);
    left -= taken;
    return taken;
  });
}

function isCatalogLine(line: { productId?: string | null }) {
  return !!line.productId && !line.productId.startsWith('manual-');
}

/**
 * The first count taken after `at`. Its shelf already showed anything sold or
 * returned by then, so an upload that arrives late must not count it again.
 * The caller holds the product lock.
 */
async function countTakenAfter(
  manager: EntityManager,
  organizationId: string | null | undefined,
  productId: string,
  at: Date | null | undefined,
) {
  if (!at || !organizationId) return null;
  return manager.findOne(InventoryVarianceCount, {
    where: { organizationId, productId, countedAt: MoreThan(at) },
    order: { countedAt: 'ASC' },
    lock: { mode: 'pessimistic_write' },
  });
}

/**
 * Moves stock for units that came or went at `at`, when that is only known
 * now. The first count after `at` saw the shelf with them. If it was applied,
 * stock is already right, and only what it compared with is corrected.
 * The caller holds the product lock.
 */
export async function moveStockAt(
  manager: EntityManager,
  organizationId: string,
  productId: string,
  delta: number,
  at: Date,
) {
  const count = await countTakenAfter(manager, organizationId, productId, at);
  if (count) {
    count.systemQuantity += delta;
    await manager.save(count);
    if (count.status === 'APPLIED') return;
  }
  await adjustTrackedStock(manager, productId, delta, organizationId);
}

/** The count of this product still waiting to be applied, if there is one. */
async function waitingCount(
  manager: EntityManager,
  organizationId: string | null | undefined,
  productId: string,
) {
  if (!organizationId) return null;
  return manager.findOne(InventoryVarianceCount, {
    where: { organizationId, productId, status: 'PENDING' },
    lock: { mode: 'pessimistic_write' },
  });
}

/**
 * When a shelf was counted, by the server's clock. `stockReadAt` is the time
 * the server gave out with the stock number, so it is exact. Pages opened
 * before that existed only know how long ago it was.
 */
export function countTime(
  now: Date,
  reported: { stockReadAt?: string; countedAgoMs?: number },
): Date {
  if (reported.stockReadAt) {
    return new Date(Math.min(+now, +new Date(reported.stockReadAt)));
  }
  return new Date(+now - (reported.countedAgoMs ?? 0));
}

/**
 * What to add to a baseline that was read at `readAt` and is only saved now.
 * Once a count is saved, takeSaleStock and returnSaleStock keep its baseline
 * right. This does the same for whatever arrived before there was a count to
 * correct: sales and returns from before `countedAt` that were uploaded since,
 * and units short before it that were cancelled since.
 * The caller holds the product lock.
 */
export async function baselineCorrection(
  manager: EntityManager,
  organizationId: string,
  productId: string,
  countedAt: Date,
  readAt: Date = countedAt,
): Promise<number> {
  // createdAt has no time zone of its own, so the database compares it.
  const [row] = await manager.query<
    Array<{ sold: number; returned: number; cancelled: number }>
  >(
    `SELECT
       (SELECT COALESCE(SUM(i."quantity"), 0)
          FROM orders o
          JOIN order_items i ON i."orderId" = o.id
         WHERE o."organizationId" = $1::uuid
           AND o."createdAt" > $4::timestamptz
           AND o."soldAt" < $3::timestamptz
           AND i."productId" = $2::text
           AND (i."stockDeducted" > 0 OR EXISTS (
             SELECT 1 FROM inventory_shortages s
              WHERE s."orderId" = o.id AND s."productId"::text = i."productId"))
           -- An applied count in between already took these units off.
           AND NOT EXISTS (
             SELECT 1 FROM inventory_variance_counts c
              WHERE c."organizationId" = o."organizationId"
                AND c."productId"::text = i."productId"
                AND c.status = 'APPLIED'
                AND c."countedAt" > o."soldAt"
                AND c."countedAt" < $3::timestamptz)
       )::int AS sold,
       (SELECT COALESCE(SUM((line->>'restocked')::int), 0)
          FROM orders o, jsonb_array_elements(o."returnedItems") line
         WHERE o."organizationId" = $1::uuid
           AND o."createdAt" > $4::timestamptz
           AND o."soldAt" < $3::timestamptz
           AND line->>'productId' = $2::text
       )::int AS returned,
       (SELECT COALESCE(SUM((entry->>'cancelledUnits')::int), 0)
          FROM inventory_shortages s, jsonb_array_elements(s.activity) entry
         WHERE s."organizationId" = $1::uuid
           AND s."productId"::text = $2::text
           AND s."createdAt" <= $3::timestamptz
           AND (entry->>'at')::timestamptz > $4::timestamptz
       )::int AS cancelled`,
    [organizationId, productId, countedAt.toISOString(), readAt.toISOString()],
  );
  return row.returned - row.sold - row.cancelled;
}

/** Units still open on shortages recorded after `at`. */
export async function shortUnitsSince(
  manager: EntityManager,
  organizationId: string,
  productId: string,
  at: Date,
): Promise<number> {
  // Compared in the database: createdAt has no time zone of its own.
  const [row] = await manager.query(
    `SELECT COALESCE(SUM("openQuantity"), 0)::int AS units
     FROM inventory_shortages
     WHERE "organizationId" = $1 AND "productId" = $2
       AND "createdAt" > $3::timestamptz`,
    [organizationId, productId, at.toISOString()],
  );
  return row.units;
}

export type SaleShortage = Pick<
  InventoryShortage,
  | 'productId'
  | 'productName'
  | 'sku'
  | 'barcode'
  | 'quantitySold'
  | 'stockBefore'
  | 'quantityDeducted'
  | 'shortageQuantity'
>;

/**
 * Takes a sale's units from stock without going below zero, writes the
 * amount taken on each line, and returns what was short. Product rows are
 * locked in id order, so registers selling the same product queue up and
 * the second one sees what the first left behind.
 *
 * `soldAt` is when the sale happened by the server's clock, or null when that
 * is not known. If the product was counted between the sale and now, the
 * count is corrected so the units are not taken off twice.
 */
export async function takeSaleStock(
  manager: EntityManager,
  items: OrderItemEntity[],
  organizationId: string | null | undefined,
  soldAt?: Date | null,
): Promise<SaleShortage[]> {
  for (const item of items) item.stockDeducted = 0;

  const totals = sumStockByProduct(items.filter(isCatalogLine));
  const shortages: SaleShortage[] = [];
  for (const productId of [...totals.keys()].sort()) {
    const product = await lockProduct(manager, productId, organizationId);
    if (!product || product.infiniteStock) continue;

    const quantity = totals.get(productId) || 0;
    const count = await countTakenAfter(
      manager,
      organizationId,
      productId,
      soldAt,
    );
    if (count) {
      count.systemQuantity -= quantity;
      await manager.save(count);
      if (count.status === 'APPLIED') {
        // The count already took these units off as part of its difference.
        for (const item of items) {
          if (item.productId === productId) item.stockDeducted = item.quantity;
        }
        continue;
      }
    }
    const { available, deducted, shortage } = splitSaleQuantity(
      product.stockQuantity,
      quantity,
    );
    if (deducted > 0) {
      await adjustTrackedStock(manager, productId, -deducted, organizationId);
    }
    const lines = items.filter((item) => item.productId === productId);
    const taken = allocateDeduction(
      lines.map((line) => line.quantity),
      deducted,
    );
    lines.forEach((line, index) => {
      line.stockDeducted = taken[index];
    });
    if (shortage > 0) {
      shortages.push({
        productId,
        productName: product.name,
        sku: product.sku ?? null,
        barcode: product.barcode ?? null,
        quantitySold: quantity,
        stockBefore: available,
        quantityDeducted: deducted,
        shortageQuantity: shortage,
      });
    }
  }
  return shortages;
}

/**
 * Puts returned units back for a void or an exchange. Units the sale was
 * short of never left stock, so they cancel the open shortage first and only
 * the rest is added. Lines that took no stock at all (a draft, or a product
 * that was unlimited when sold) add nothing. Lines saved before
 * stockDeducted existed took their full quantity.
 *
 * `returnedAt` works like `soldAt` in takeSaleStock.
 *
 * Returns the units accounted for per product.
 */
export async function returnSaleStock(
  manager: EntityManager,
  order: { id: string; organizationId?: string | null },
  returned: Array<{ productId?: string | null; quantity?: unknown }>,
  actor?: StockActor | null,
  returnedAt?: Date | null,
): Promise<Map<string, number>> {
  const putBack = new Map<string, number>();
  const totals = sumStockByProduct(returned.filter(isCatalogLine));
  if (totals.size === 0) return putBack;
  const sold = await manager.find(OrderItemEntity, {
    where: { orderId: order.id },
    select: { id: true, productId: true, stockDeducted: true },
  });

  for (const productId of [...totals.keys()].sort()) {
    const quantity = totals.get(productId) || 0;
    if (quantity <= 0) continue;
    await lockProduct(manager, productId, order.organizationId);
    const shortage = await manager.findOne(InventoryShortage, {
      where: { orderId: order.id, productId },
      lock: { mode: 'pessimistic_write' },
    });
    const tookStock = sold.some(
      (line) => line.productId === productId && line.stockDeducted !== 0,
    );
    if (!shortage && !tookStock) continue;

    const laterCount = await countTakenAfter(
      manager,
      order.organizationId,
      productId,
      returnedAt,
    );
    if (laterCount?.status === 'APPLIED') {
      // These units were on the shelf when it was counted.
      laterCount.systemQuantity += quantity;
      await manager.save(laterCount);
      continue;
    }

    const cancelled = Math.min(quantity, shortage?.openQuantity ?? 0);
    const count =
      laterCount ??
      (await waitingCount(manager, order.organizationId, productId));
    if (count) {
      // Goods back before the count were on the shelf it saw.
      if (laterCount) count.systemQuantity += quantity;
      if (shortage && cancelled > 0) {
        const [recorded] = await manager.query<Array<{ afterCount: boolean }>>(
          `SELECT "createdAt" > $2::timestamptz AS "afterCount"
           FROM inventory_shortages WHERE id = $1`,
          [shortage.id, count.countedAt.toISOString()],
        );
        // The shelf was already missing units that were short before the
        // count. Cancelling them adds nothing to stock, so the count has to
        // make up for it. Units short after it come off when it is applied,
        // and cancelling those is enough.
        if (!recorded.afterCount) count.systemQuantity -= cancelled;
      }
      await manager.save(count);
    }
    putBack.set(productId, quantity);
    if (shortage && cancelled > 0) {
      shortage.openQuantity -= cancelled;
      if (shortage.openQuantity === 0) {
        shortage.status = 'RESOLVED';
        shortage.resolution = 'SALE_REVERSED';
      }
      shortage.activity = [
        ...shortage.activity,
        {
          ...shortageActivity(
            actor,
            `Sale voided or exchanged: ${cancelled} short units cancelled`,
          ),
          cancelledUnits: cancelled,
        },
      ];
      await manager.save(shortage);
    }
    if (quantity > cancelled) {
      await adjustTrackedStock(
        manager,
        productId,
        quantity - cancelled,
        order.organizationId,
      );
    }
  }
  return putBack;
}

/**
 * Takes units a sale got back through an exchange from stock again, because
 * that exchange was voided and the customer has them after all. It mirrors
 * returnSaleStock: nothing moves for a product the sale took no stock of.
 * Units that are no longer there are short on the sale from now on, so they
 * also come off a count of the product that is still waiting.
 */
export async function retakeSaleStock(
  manager: EntityManager,
  order: OrderEntity,
  lines: Array<{ productId?: string | null; quantity?: unknown }>,
  actor?: StockActor | null,
) {
  const totals = sumStockByProduct(lines.filter(isCatalogLine));
  if (totals.size === 0) return;
  const { organizationId } = order;
  const sold = await manager.find(OrderItemEntity, {
    where: { orderId: order.id },
    select: { id: true, productId: true, quantity: true, stockDeducted: true },
  });

  for (const productId of [...totals.keys()].sort()) {
    const quantity = totals.get(productId) || 0;
    const product = await lockProduct(manager, productId, organizationId);
    if (quantity <= 0 || !product || product.infiniteStock) continue;
    const row = await manager.findOne(InventoryShortage, {
      where: { orderId: order.id, productId },
      lock: { mode: 'pessimistic_write' },
    });
    const soldLines = sold.filter((line) => line.productId === productId);
    if (!row && soldLines.every((line) => line.stockDeducted === 0)) continue;

    const { available, deducted, shortage } = splitSaleQuantity(
      product.stockQuantity,
      quantity,
    );
    await adjustTrackedStock(manager, productId, -deducted, organizationId);
    if (shortage === 0) continue;

    const entry = {
      ...shortageActivity(
        actor,
        `Exchange voided: ${shortage} units short again`,
      ),
      cancelledUnits: -shortage,
    };
    if (!row) {
      const quantitySold = sumStockByProduct(soldLines).get(productId) ?? 0;
      const terminal = await manager.findOne(TerminalEntity, {
        where: { id: order.terminalId },
        select: { id: true, name: true, location: true },
      });
      await manager.insert(InventoryShortage, {
        organizationId,
        orderId: order.id,
        orderNumber: order.orderNumber,
        productId,
        productName: product.name,
        sku: product.sku ?? null,
        barcode: product.barcode ?? null,
        terminalName: terminal?.name ?? null,
        location: terminal?.location ?? null,
        cashierId: order.cashierId ?? null,
        cashierName: order.cashierName ?? null,
        soldAt: order.completedAt ?? order.createdAt,
        quantitySold,
        stockBefore: available,
        quantityDeducted: quantitySold - shortage,
        shortageQuantity: shortage,
        openQuantity: shortage,
        activity: [entry],
        createdAt: () => 'clock_timestamp()',
      });
      continue;
    }

    const count = await waitingCount(manager, organizationId, productId);
    if (count) {
      const [recorded] = await manager.query<Array<{ afterCount: boolean }>>(
        `SELECT "createdAt" > $2::timestamptz AS "afterCount"
         FROM inventory_shortages WHERE id = $1`,
        [row.id, count.countedAt.toISOString()],
      );
      // Applying a count takes off units short since it was made. This row
      // is older than the count, so its new units have to be added here.
      if (!recorded.afterCount) {
        count.systemQuantity += shortage;
        await manager.save(count);
      }
    }
    row.openQuantity += shortage;
    row.shortageQuantity = Math.max(row.shortageQuantity, row.openQuantity);
    row.quantityDeducted = row.quantitySold - row.shortageQuantity;
    row.status = 'PENDING';
    row.resolution = null;
    row.activity = [...row.activity, entry];
    await manager.save(row);
  }
}

/**
 * A physical count accounts for every open shortage of the product, so none
 * can be deducted a second time. Returns the units short on sales recorded
 * after the count was taken; the count could not have included those.
 * The caller holds the product lock.
 */
export async function settleShortagesByCount(
  manager: EntityManager,
  organizationId: string,
  productId: string,
  countTakenAt: Date | null,
  actor?: StockActor | null,
): Promise<number> {
  const soldAfterCount = countTakenAt
    ? await shortUnitsSince(manager, organizationId, productId, countTakenAt)
    : 0;
  const open = await manager
    .createQueryBuilder(InventoryShortage, 'shortage')
    .setLock('pessimistic_write')
    .where('shortage.organizationId = :organizationId', { organizationId })
    .andWhere('shortage.productId = :productId', { productId })
    .andWhere('shortage.openQuantity > 0')
    .getMany();
  for (const shortage of open) {
    shortage.activity = [
      ...shortage.activity,
      shortageActivity(
        actor,
        `Stock count applied: ${shortage.openQuantity} short units accounted for`,
      ),
    ];
    shortage.openQuantity = 0;
  }
  if (open.length > 0) await manager.save(open);
  return soldAfterCount;
}

/**
 * Locks every product a transaction will touch, in id order. Needed when it
 * changes stock in more than one pass, or two of them can block each other.
 */
export async function lockProducts(
  manager: EntityManager,
  productIds: Array<string | null | undefined>,
  organizationId?: string | null,
) {
  const ids = [...new Set(productIds)]
    .filter((id): id is string => isCatalogLine({ productId: id }))
    .sort();
  for (const id of ids) await lockProduct(manager, id, organizationId);
}

export function lockProduct(
  manager: EntityManager,
  productId: string,
  organizationId?: string | null,
) {
  return manager.findOne(ProductEntity, {
    where: organizationId
      ? { id: productId, organizationId }
      : { id: productId },
    lock: { mode: 'pessimistic_write' },
  });
}
