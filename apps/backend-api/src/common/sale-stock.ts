import { EntityManager, MoreThan } from 'typeorm';
import {
  InventoryShortage,
  ShortageActivity,
} from '../entities/inventory-shortage.entity';
import { InventoryVarianceCount } from '../entities/inventory-variance-count.entity';
import { OrderItemEntity } from '../entities/order-item.entity';
import { ProductEntity } from '../entities/product.entity';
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
 */
export async function returnSaleStock(
  manager: EntityManager,
  order: { id: string; organizationId?: string | null },
  returned: Array<{ productId?: string | null; quantity?: unknown }>,
  actor?: StockActor | null,
  returnedAt?: Date | null,
): Promise<number> {
  const totals = sumStockByProduct(returned.filter(isCatalogLine));
  if (totals.size === 0) return 0;
  const sold = await manager.find(OrderItemEntity, {
    where: { orderId: order.id },
    select: { id: true, productId: true, stockDeducted: true },
  });

  let restored = 0;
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

    const count = await countTakenAfter(
      manager,
      order.organizationId,
      productId,
      returnedAt,
    );
    if (count?.status === 'APPLIED') {
      // These units were on the shelf when it was counted.
      count.systemQuantity += quantity;
      await manager.save(count);
      continue;
    }

    const cancelled = Math.min(quantity, shortage?.openQuantity ?? 0);
    if (count) {
      // Applying the count takes off units short since it was taken. Those
      // cancelled here are no longer part of that.
      const [recorded] = shortage
        ? await manager.query(
            `SELECT "createdAt" > $2::timestamptz AS "afterCount"
             FROM inventory_shortages WHERE id = $1`,
            [shortage.id, count.countedAt.toISOString()],
          )
        : [];
      count.systemQuantity += recorded?.afterCount
        ? quantity
        : quantity - cancelled;
      await manager.save(count);
    }
    if (shortage && cancelled > 0) {
      shortage.openQuantity -= cancelled;
      if (shortage.openQuantity === 0) {
        shortage.status = 'RESOLVED';
        shortage.resolution = 'SALE_REVERSED';
      }
      shortage.activity = [
        ...shortage.activity,
        shortageActivity(
          actor,
          `Sale voided or exchanged: ${cancelled} short units cancelled`,
        ),
      ];
      await manager.save(shortage);
    }
    if (quantity > cancelled) {
      restored += await adjustTrackedStock(
        manager,
        productId,
        quantity - cancelled,
        order.organizationId,
      );
    }
  }
  return restored;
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
