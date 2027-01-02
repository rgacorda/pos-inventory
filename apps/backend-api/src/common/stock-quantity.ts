import { BadRequestException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { ProductEntity } from '../entities/product.entity';
import { followPromoStock } from './promo';

/**
 * Whole units only. Delivery and return payloads sometimes carry quantity
 * as a string; adding that with `+` concatenates ("10" + "5" => "105")
 * and then the integer column stores 105.
 */
export function toStockUnits(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.round(parsed);
}

export function sumStockByProduct(
  items: Array<{ productId?: string | null; quantity?: unknown }> = [],
): Map<string, number> {
  const totals = new Map<string, number>();
  for (const item of items) {
    if (!item?.productId) continue;
    const quantity = toStockUnits(item.quantity);
    if (quantity === 0) continue;
    totals.set(item.productId, (totals.get(item.productId) || 0) + quantity);
  }
  return totals;
}

/**
 * Returned lines that may be put back into stock. A product cannot come
 * back in a greater quantity than the sale took out, and a product that
 * was never on the sale is ignored. Manual lines are kept for the receipt
 * but they are not quantity-tracked.
 */
export function capReturnedLines<
  T extends { productId?: string | null; quantity?: unknown },
>(
  sold: Array<{ productId?: string | null; quantity?: unknown }> = [],
  returned: T[] = [],
): T[] {
  const remaining = sumStockByProduct(
    sold.filter(
      (line) => line?.productId && !String(line.productId).startsWith('manual-'),
    ),
  );
  const capped: T[] = [];
  for (const line of returned) {
    const productId = line?.productId ? String(line.productId) : '';
    if (!productId) continue;
    if (productId.startsWith('manual-')) {
      capped.push(line);
      continue;
    }
    const quantity = Math.max(0, toStockUnits(line.quantity));
    const left = remaining.get(productId) || 0;
    const allowed = Math.min(quantity, Math.max(0, left));
    if (allowed <= 0) continue;
    remaining.set(productId, left - allowed);
    capped.push({ ...line, quantity: allowed });
  }
  return capped;
}

/**
 * Pieces still out on a sale after an earlier restock, such as an exchange.
 * Quantities already put back are not returned again.
 */
export function quantitiesStillSold(
  sold: Array<{ productId?: string | null; quantity?: unknown }> = [],
  alreadyRestored: Array<{ productId?: string | null; quantity?: unknown }> = [],
): Array<{ productId: string; quantity: number }> {
  const restored = sumStockByProduct(alreadyRestored);
  const remaining: Array<{ productId: string; quantity: number }> = [];
  for (const [productId, quantity] of sumStockByProduct(sold)) {
    const left = quantity - (restored.get(productId) || 0);
    if (left > 0) remaining.push({ productId, quantity: left });
  }
  return remaining;
}

type StockBatch = Map<string, { delta: number; organizationId?: string | null }>;
const batches = new WeakMap<EntityManager, StockBatch>();

/**
 * Collects the stock moves made with this manager and applies the net change
 * per product at the end. Editing a delivery takes replacement units out and
 * puts the new ones in; only the difference should have to be in stock.
 */
export async function batchStockMoves<T>(
  manager: EntityManager,
  work: () => Promise<T>,
): Promise<T> {
  if (batches.has(manager)) return work();
  const batch: StockBatch = new Map();
  batches.set(manager, batch);
  let result: T;
  try {
    result = await work();
  } finally {
    batches.delete(manager);
  }
  for (const productId of [...batch.keys()].sort()) {
    const move = batch.get(productId)!;
    await adjustTrackedStock(
      manager,
      productId,
      move.delta,
      move.organizationId,
    );
  }
  return result;
}

/**
 * Adds `delta` to stockQuantity in one UPDATE (`stockQuantity = stockQuantity + delta`).
 * Unlimited products are skipped. The row is not read and written back, so a
 * sale that commits in between cannot be overwritten. The same statement moves
 * `updatedAt`, which lets the POS catalog pick up the new quantity.
 *
 * A change that would leave less than zero is rejected. Sales never reach
 * that point: takeSaleStock only takes what is there.
 *
 * Every change of stock ends up here, so this is also where a promo product
 * is archived when its last units leave.
 */
export async function adjustTrackedStock(
  manager: EntityManager,
  productId: string,
  delta: number,
  organizationId?: string | null,
): Promise<number> {
  const units = toStockUnits(delta);
  if (!productId || units === 0 || !Number.isInteger(units)) return 0;

  const batch = batches.get(manager);
  if (batch) {
    const queued = batch.get(productId);
    batch.set(productId, {
      delta: (queued?.delta ?? 0) + units,
      organizationId,
    });
    return 1;
  }

  let whereSql = '"id" = :id AND "infiniteStock" = false';
  const params: Record<string, unknown> = { id: productId };
  if (organizationId) {
    whereSql += ' AND "organizationId" = :organizationId';
    params.organizationId = organizationId;
  }
  if (units < 0) {
    whereSql += ' AND "stockQuantity" >= :needed';
    params.needed = -units;
  }

  const result = await manager
    .createQueryBuilder()
    .update(ProductEntity)
    .set({
      stockQuantity: () => `"stockQuantity" + (${units})`,
    })
    .where(whereSql, params)
    .returning(['isPromo', 'stockQuantity'])
    .execute();
  const affected = result.affected ?? 0;
  const [changed] = result.raw as Array<
    Pick<ProductEntity, 'isPromo' | 'stockQuantity'>
  >;
  if (changed?.isPromo) {
    await followPromoStock(manager, productId, units, changed.stockQuantity);
  }
  if (affected === 0 && units < 0) {
    const product = await manager.findOne(ProductEntity, {
      where: organizationId
        ? { id: productId, organizationId }
        : { id: productId },
      select: { id: true, name: true, stockQuantity: true, infiniteStock: true },
    });
    if (product && !product.infiniteStock) {
      throw new BadRequestException(
        `${product.name} has only ${product.stockQuantity} in stock, so ${-units} cannot be removed. Correct its stock with a count first.`,
      );
    }
  }
  return affected;
}
