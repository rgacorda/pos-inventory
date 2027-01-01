import { randomUUID } from 'crypto';
import { EntityManager } from 'typeorm';
import {
  bundleFormats,
  FIXED_FORMATS,
  formatPricing,
  PricedProduct,
} from '@pos/shared-utils';
import {
  PriceChange,
  PriceChangeMethod,
} from '../entities/price-change.entity';
import { ProductEntity } from '../entities/product.entity';
import { StockActor } from './sale-stock';

/** The fields that decide a product's prices and margins. */
export function pricingOf(product: PricedProduct): PricedProduct {
  return {
    cost: product.cost,
    price: product.price,
    packQuantity: product.packQuantity,
    packPrice: product.packPrice,
    halfPackQuantity: product.halfPackQuantity,
    halfPackPrice: product.halfPackPrice,
    bundles: product.bundles,
  };
}

/** What changed between two versions of a product, one entry per format. */
export function priceDifferences(before: PricedProduct, after: PricedProduct) {
  const formats = new Set([
    ...FIXED_FORMATS,
    ...bundleFormats(before),
    ...bundleFormats(after),
  ]);
  return [...formats].flatMap((format) => {
    const from = formatPricing(before, format);
    const to = formatPricing(after, format);
    if ((from?.price ?? null) === (to?.price ?? null)) return [];
    return [
      {
        format,
        previousQuantity: from?.quantity ?? 0,
        newQuantity: to?.quantity ?? 0,
        previousPrice: from?.price ?? null,
        newPrice: to?.price ?? null,
        previousCost: from?.cost ?? null,
        newCost: to?.cost ?? null,
      },
    ];
  });
}

interface PriceChangeDetails {
  method: PriceChangeMethod;
  actor?: StockActor | null;
  note?: string | null;
  batchId?: string;
  deliveryId?: string | null;
  restoredFromId?: string | null;
}

/** History rows for one product, one per selling price that changed. */
export function priceChangeRows(
  before: PricedProduct,
  product: ProductEntity,
  details: PriceChangeDetails,
) {
  const batchId = details.batchId ?? randomUUID();
  return priceDifferences(before, product).map((difference) => ({
    ...difference,
    organizationId: product.organizationId,
    productId: product.id,
    productName: product.name,
    sku: product.sku ?? null,
    category: product.category ?? null,
    method: details.method,
    note: details.note?.trim() || null,
    batchId,
    deliveryId: details.deliveryId ?? null,
    restoredFromId: details.restoredFromId ?? null,
    changedByUserId: details.actor?.id || details.actor?.userId || null,
    changedByName: details.actor?.name || details.actor?.email || 'System',
  }));
}

export async function insertPriceChanges(
  manager: EntityManager,
  rows: ReturnType<typeof priceChangeRows>,
) {
  // Postgres allows 65,535 values in one statement.
  for (let start = 0; start < rows.length; start += 1000) {
    await manager.insert(PriceChange, rows.slice(start, start + 1000));
  }
}

/**
 * Adds every selling price that changed to the history. Called in the same
 * transaction as the change, so neither is saved without the other.
 */
export async function recordPriceChanges(
  manager: EntityManager,
  before: PricedProduct,
  product: ProductEntity,
  details: PriceChangeDetails,
) {
  await insertPriceChanges(manager, priceChangeRows(before, product, details));
}
