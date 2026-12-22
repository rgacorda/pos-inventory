import { randomUUID } from 'crypto';
import { EntityManager } from 'typeorm';
import { formatPricing, PRICE_FORMATS, PricedProduct } from '@pos/shared-utils';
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
  };
}

/** What changed between two versions of a product, one entry per format. */
export function priceDifferences(before: PricedProduct, after: PricedProduct) {
  return PRICE_FORMATS.flatMap((format) => {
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

/**
 * Adds every selling price that changed to the history. Called in the same
 * transaction as the change, so neither is saved without the other.
 */
export async function recordPriceChanges(
  manager: EntityManager,
  before: PricedProduct,
  product: ProductEntity,
  details: {
    method: PriceChangeMethod;
    actor?: StockActor | null;
    note?: string | null;
    batchId?: string;
    deliveryId?: string | null;
    restoredFromId?: string | null;
  },
) {
  const differences = priceDifferences(before, product);
  if (differences.length === 0) return;
  const batchId = details.batchId ?? randomUUID();
  await manager.insert(
    PriceChange,
    differences.map((difference) => ({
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
    })),
  );
}
