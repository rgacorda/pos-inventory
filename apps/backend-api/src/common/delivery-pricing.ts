import type { ProductBundle } from '@pos/shared-types';
import { applyMarkup, pricingUnitCost } from '@pos/shared-utils';

type Amount = number | string | null;

/** The sizes, markups, and prices a product had at one moment. */
export interface PricingSnapshot {
  price: Amount;
  markupPercentage: Amount;
  markupFixed: Amount;
  packQuantity: Amount;
  packPrice: Amount;
  packMarkupPercentage: Amount;
  packMarkupFixed: Amount;
  halfPackQuantity: Amount;
  halfPackPrice: Amount;
  halfPackMarkupPercentage: Amount;
  halfPackMarkupFixed: Amount;
  bundles: ProductBundle[];
}

/** What a delivery line sets on its product when it is received. */
export interface DeliveryLinePricing {
  unitCost?: number;
  priceOverride?: number;
  markupPercentage?: number | null;
  markupFixed?: number | null;
  packQuantityOverride?: number | null;
  packPriceOverride?: number | null;
  packMarkupPercentage?: number | null;
  packMarkupFixed?: number | null;
  halfPackQuantityOverride?: number | null;
  halfPackPriceOverride?: number | null;
  halfPackMarkupPercentage?: number | null;
  halfPackMarkupFixed?: number | null;
  bundleOverrides?: ProductBundle[];
  pricingWhenSaved?: PricingSnapshot;
}

/** One selling size: [pieces, price, markup %, fixed markup]. */
type Size = [unknown, unknown, unknown, unknown];

export function pricingSnapshot(product: PricingSnapshot): PricingSnapshot {
  return {
    price: product.price,
    markupPercentage: product.markupPercentage,
    markupFixed: product.markupFixed,
    packQuantity: product.packQuantity,
    packPrice: product.packPrice,
    packMarkupPercentage: product.packMarkupPercentage,
    packMarkupFixed: product.packMarkupFixed,
    halfPackQuantity: product.halfPackQuantity,
    halfPackPrice: product.halfPackPrice,
    halfPackMarkupPercentage: product.halfPackMarkupPercentage,
    halfPackMarkupFixed: product.halfPackMarkupFixed,
    bundles: product.bundles ?? [],
  };
}

const unitOf = (from: PricingSnapshot): Size => [
  1,
  from.price,
  from.markupPercentage,
  from.markupFixed,
];
const packOf = (from: PricingSnapshot): Size => [
  from.packQuantity,
  from.packPrice,
  from.packMarkupPercentage,
  from.packMarkupFixed,
];
const halfPackOf = (from: PricingSnapshot): Size => [
  from.halfPackQuantity,
  from.halfPackPrice,
  from.halfPackMarkupPercentage,
  from.halfPackMarkupFixed,
];
const bundleOf = (from: ProductBundle): Size => [
  from.quantity,
  from.price,
  from.markupPercentage,
  from.markupFixed,
];

/** Undefined means the line does not set it. Nothing and zero are the same. */
const differs = (value: unknown, from: unknown) =>
  value !== undefined && (Number(value) || 0) !== (Number(from) || 0);

/**
 * True when the product's own size and price win over the ones on the line:
 * they were changed after the delivery was saved, and nobody edited them on
 * the delivery itself. A price that only followed the delivery's cost is not
 * an edit. A price typed for a pack of another size is left out too.
 */
function isOutdated(saved: Size, now: Size, line: Size, unitCost: number) {
  if (!now.some((value, index) => differs(value ?? null, saved[index]))) {
    return false;
  }
  if (differs(line[0], saved[0])) return false;
  if (differs(now[0] ?? null, saved[0])) return true;
  if (differs(line[2], saved[2]) || differs(line[3], saved[3])) return false;
  const fromCost = applyMarkup(
    pricingUnitCost(unitCost) * (Number(saved[0]) || 0),
    Number(saved[2]) || 0,
    Number(saved[3]) || 0,
  );
  return !(differs(line[1], saved[1]) && differs(line[1], fromCost));
}

/**
 * The line without the sizes and prices that were changed on the product
 * since the delivery was saved, unless they were edited on the delivery.
 * `now` is the product before any line of this delivery is applied.
 */
export function withoutOutdatedPricing<T extends DeliveryLinePricing>(
  line: T,
  now: PricingSnapshot,
): T {
  const saved = line.pricingWhenSaved;
  if (!saved) return line;
  const cost = Number(line.unitCost) || 0;
  const kept = { ...line };

  const unit: Size = [
    undefined,
    line.priceOverride,
    line.markupPercentage,
    line.markupFixed,
  ];
  if (isOutdated(unitOf(saved), unitOf(now), unit, cost)) {
    delete kept.priceOverride;
    delete kept.markupPercentage;
    delete kept.markupFixed;
  }

  const pack: Size = [
    line.packQuantityOverride,
    line.packPriceOverride,
    line.packMarkupPercentage,
    line.packMarkupFixed,
  ];
  if (isOutdated(packOf(saved), packOf(now), pack, cost)) {
    delete kept.packQuantityOverride;
    delete kept.packPriceOverride;
    delete kept.packMarkupPercentage;
    delete kept.packMarkupFixed;
  }

  const halfPack: Size = [
    line.halfPackQuantityOverride,
    line.halfPackPriceOverride,
    line.halfPackMarkupPercentage,
    line.halfPackMarkupFixed,
  ];
  if (isOutdated(halfPackOf(saved), halfPackOf(now), halfPack, cost)) {
    delete kept.halfPackQuantityOverride;
    delete kept.halfPackPriceOverride;
    delete kept.halfPackMarkupPercentage;
    delete kept.halfPackMarkupFixed;
  }

  kept.bundleOverrides = line.bundleOverrides?.filter((bundle) => {
    const same = ({ quantity }: ProductBundle) => quantity === bundle.quantity;
    const before = saved.bundles.find(same);
    const current = now.bundles?.find(same);
    return !(
      before &&
      current &&
      isOutdated(bundleOf(before), bundleOf(current), bundleOf(bundle), cost)
    );
  });
  return kept;
}
