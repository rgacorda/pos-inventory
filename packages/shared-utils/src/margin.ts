import { parsePricingNumber, pricingUnitCost, roundMoney } from "./markup";

/**
 * Gross margin of each way a product is sold.
 *
 * margin % = (price - cost) / price × 100. Markup is the profit over cost
 * instead, so a 25% markup is a 20% margin. The cost of a pack is the unit
 * cost times the pieces in it, rounded the way selling prices are.
 */

export const PRICE_FORMATS = ["UNIT", "PACK", "HALF_PACK"] as const;
export type PriceFormat = (typeof PRICE_FORMATS)[number];

export const PRICE_FORMAT_LABELS: Record<PriceFormat, string> = {
  UNIT: "Unit",
  PACK: "Pack",
  HALF_PACK: "Half-pack",
};

export const PRICE_FORMAT_FIELDS = {
  UNIT: {
    quantity: null,
    price: "price",
    markupPercentage: "markupPercentage",
    markupFixed: "markupFixed",
  },
  PACK: {
    quantity: "packQuantity",
    price: "packPrice",
    markupPercentage: "packMarkupPercentage",
    markupFixed: "packMarkupFixed",
  },
  HALF_PACK: {
    quantity: "halfPackQuantity",
    price: "halfPackPrice",
    markupPercentage: "halfPackMarkupPercentage",
    markupFixed: "halfPackMarkupFixed",
  },
} as const;

type Amount = number | string | null | undefined;

export interface PricedProduct {
  cost?: Amount;
  price?: Amount;
  packQuantity?: Amount;
  packPrice?: Amount;
  halfPackQuantity?: Amount;
  halfPackPrice?: Amount;
}

export interface FormatPricing {
  format: PriceFormat;
  /** Pieces in one unit, pack, or half-pack. */
  quantity: number;
  price: number;
  /** Null when the product has no cost, so its margin is unknown. */
  cost: number | null;
  profit: number | null;
  margin: number | null;
}

/** Margin rounded to two decimals, or null without a price or a cost. */
export function grossMargin(price: number, cost: number | null): number | null {
  if (cost == null || cost <= 0 || !(price > 0)) return null;
  return roundMoney(((price - cost) / price) * 100);
}

/** Profit as a percent of the cost, or null without a price or a cost. */
export function markupPercent(price: number, cost: number | null): number | null {
  if (cost == null || cost <= 0 || !(price > 0)) return null;
  return roundMoney(((price - cost) / cost) * 100);
}

export function formatPricing(
  product: PricedProduct,
  format: PriceFormat,
): FormatPricing | null {
  const fields = PRICE_FORMAT_FIELDS[format];
  const quantity = fields.quantity
    ? Math.trunc(parsePricingNumber(product[fields.quantity]))
    : 1;
  const price = roundMoney(parsePricingNumber(product[fields.price]));
  if (quantity <= 0 || price <= 0) return null;

  const unitCost = pricingUnitCost(parsePricingNumber(product.cost));
  const cost = unitCost > 0 ? roundMoney(unitCost * quantity) : null;
  return {
    format,
    quantity,
    price,
    cost,
    profit: cost == null ? null : roundMoney(price - cost),
    margin: grossMargin(price, cost),
  };
}

/** Only the formats the product is really sold in. */
export function productPricing(product: PricedProduct): FormatPricing[] {
  return PRICE_FORMATS.flatMap((format) => {
    const pricing = formatPricing(product, format);
    return pricing ? [pricing] : [];
  });
}

export interface MarginThresholds {
  /** Below this is critical. */
  critical: number;
  /** Below this is low. */
  low: number;
  /** This and above is good. */
  good: number;
}

export const DEFAULT_MARGIN_THRESHOLDS: MarginThresholds = {
  critical: 5,
  low: 10,
  good: 20,
};

export type MarginLevel =
  | "NEGATIVE"
  | "CRITICAL"
  | "LOW"
  | "ACCEPTABLE"
  | "GOOD"
  | "NO_COST";

export function marginLevel(
  margin: number | null,
  thresholds: MarginThresholds = DEFAULT_MARGIN_THRESHOLDS,
): MarginLevel {
  if (margin == null) return "NO_COST";
  if (margin < 0) return "NEGATIVE";
  if (margin < thresholds.critical) return "CRITICAL";
  if (margin < thresholds.low) return "LOW";
  if (margin < thresholds.good) return "ACCEPTABLE";
  return "GOOD";
}

const MAX_MARKUP_PERCENTAGE = 999.99;

/**
 * The markup to save next to a price that was typed. A delivery recalculates
 * the price from the saved markup, so leaving the old one there would undo
 * the new price. A percent stays a percent and an amount stays an amount.
 * A format without a markup keeps none: its price stays when the cost moves.
 */
export function markupForPrice(
  price: number,
  cost: number | null,
  current: { markupPercentage?: Amount; markupFixed?: Amount },
): { markupPercentage: number | null; markupFixed: number | null } {
  const percent = parsePricingNumber(current.markupPercentage);
  const fixed = parsePricingNumber(current.markupFixed);
  if (cost == null || cost <= 0 || (percent === 0 && fixed === 0)) {
    return {
      markupPercentage: percent || null,
      markupFixed: fixed || null,
    };
  }

  const profit = roundMoney(price - cost);
  if (percent !== 0) {
    const next = roundMoney(((profit - fixed) / cost) * 100);
    if (next > 0 && next <= MAX_MARKUP_PERCENTAGE) {
      return { markupPercentage: next, markupFixed: fixed || null };
    }
  }
  return { markupPercentage: null, markupFixed: Math.max(0, profit) || null };
}
