import {
  grossMargin,
  MarginLevel,
  marginLevel,
  MarginThresholds,
  type FormatPricing,
} from "./margin";
import { applyMarkup, roundMoney } from "./markup";

/**
 * Category-wide price changes. The preview on screen and the server both use
 * these functions, so a confirmed preview is exactly what gets saved.
 */

export const BULK_PRICING_RULES = ["INCLUDED", "EXCLUDED", "PROTECTED"] as const;
/**
 * EXCLUDED is left out unless an admin adds it back for one adjustment.
 * PROTECTED is never changed by a bulk adjustment.
 */
export type BulkPricingRule = (typeof BULK_PRICING_RULES)[number];

export const ADJUSTMENT_TYPES = [
  "PERCENT",
  "AMOUNT",
  "TARGET_MARGIN",
  "MARKUP",
] as const;
export type AdjustmentType = (typeof ADJUSTMENT_TYPES)[number];

export interface PriceAdjustment {
  type: AdjustmentType;
  /**
   * Percent or pesos, negative to decrease. For a target, the margin %. For a
   * markup, the percent added to the cost.
   */
  value: number;
}

export const MAX_PRICE = 99_999_999.99;
export const MAX_MARKUP = 500;
/** An increase above this percent is unusual enough to point out. */
export const LARGE_INCREASE_PERCENT = 25;

/** Categories are typed by hand, so "Hardware" and "hardware " are one. */
export function categoryKey(category: string | null | undefined): string {
  return (category ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/** Why the adjustment cannot be used, or null when it is fine. */
export function adjustmentError({ type, value }: PriceAdjustment): string | null {
  if (!Number.isFinite(value) || value === 0) return "Enter a value above 0";
  if (roundMoney(value) !== value) return "Use at most two decimals";
  if (type === "TARGET_MARGIN") {
    return value > 0 && value <= 95
      ? null
      : "The target margin has to be between 0.01% and 95%";
  }
  if (type === "MARKUP") {
    return value > 0 && value <= MAX_MARKUP
      ? null
      : `The markup has to be between 0.01% and ${MAX_MARKUP}%`;
  }
  if (type === "PERCENT" && (value <= -100 || value > 500)) {
    return value < 0
      ? "A decrease has to be less than 100%"
      : "An increase cannot be more than 500%";
  }
  return Math.abs(value) > MAX_PRICE ? "The amount is too large" : null;
}

export function adjustmentLabel({ type, value }: PriceAdjustment): string {
  if (type === "TARGET_MARGIN") return `At least ${value}% margin`;
  if (type === "MARKUP") return `Cost plus ${value}% markup`;
  const size = Math.abs(value);
  return `${value < 0 ? "Decrease" : "Increase"} by ${
    type === "PERCENT" ? `${size}%` : `₱${size.toFixed(2)}`
  }`;
}

/** The lowest price, to the centavo, whose margin is at least the target. */
export function priceForMargin(cost: number, margin: number): number {
  // Whole numbers, so 80 / (1 - 0.2) cannot come out a centavo too high.
  const cents = Math.round(cost * 100);
  const share = 10_000 - Math.round(margin * 100);
  return Math.ceil((cents * 10_000) / share) / 100;
}

export type AdjustedOutcome =
  | "CHANGE"
  /** The price already is what the adjustment asks for. */
  | "SAME"
  /** A target margin or a markup needs a cost. */
  | "NO_COST"
  /** Refused, the price stays. */
  | "BELOW_COST"
  | "INVALID";

export interface AdjustedPrice {
  outcome: AdjustedOutcome;
  /** What the adjustment works out to, even when it is refused. */
  price: number;
  margin: number | null;
}

export function adjustPrice(
  current: FormatPricing,
  { type, value }: PriceAdjustment,
): AdjustedPrice {
  const result = (outcome: AdjustedOutcome, price: number): AdjustedPrice => ({
    outcome,
    price,
    margin: grossMargin(price, current.cost),
  });
  if ((type === "TARGET_MARGIN" || type === "MARKUP") && current.cost == null) {
    return result("NO_COST", current.price);
  }
  const price =
    type === "PERCENT"
      ? roundMoney((current.price * (100 + value)) / 100)
      : type === "AMOUNT"
        ? roundMoney(current.price + value)
        : type === "MARKUP"
          ? // Replaces the price, so it can also go down.
            applyMarkup(current.cost!, value)
          : // A target only raises prices.
            Math.max(current.price, priceForMargin(current.cost!, value));
  if (!(price > 0) || price > MAX_PRICE) return result("INVALID", price);
  if (price === current.price) return result("SAME", price);
  if (current.cost != null && price < current.cost) {
    return result("BELOW_COST", price);
  }
  return result("CHANGE", price);
}

export function isLargeIncrease(from: number, to: number): boolean {
  return from > 0 && ((to - from) / from) * 100 > LARGE_INCREASE_PERCENT;
}

/**
 * Average of product margins. A product counts once, with the average of its
 * own prices, so one sold three ways does not weigh three times as much.
 */
export function simpleAverageMargin(
  products: Array<Array<number | null>>,
): number | null {
  const averages = products.flatMap((margins) => {
    const known = margins.filter((margin): margin is number => margin != null);
    return known.length
      ? [known.reduce((sum, margin) => sum + margin, 0) / known.length]
      : [];
  });
  if (averages.length === 0) return null;
  return roundMoney(
    averages.reduce((sum, margin) => sum + margin, 0) / averages.length,
  );
}

export interface ProductSales {
  productId: string;
  /** Sales of lines whose cost was recorded. */
  revenue: number;
  cost: number;
  /** Sales of lines without a cost. Their profit is not known. */
  uncostedRevenue: number;
}

export interface MarginEntry<T> {
  product: T;
  prices: FormatPricing[];
}

export interface MarginSummary<T> {
  productCount: number;
  noCostCount: number;
  /** Products with a low or critical price, but none below cost. */
  lowCount: number;
  negativeCount: number;
  simpleAverage: number | null;
  /** Gross profit over sales, from what was really sold. */
  weightedAverage: number | null;
  grossProfit: number;
  revenue: number;
  uncostedRevenue: number;
  lowest: { product: T; margin: number } | null;
  highest: { product: T; margin: number } | null;
}

const LOW_LEVELS: MarginLevel[] = ["CRITICAL", "LOW"];

export function summarizeMargins<T extends { id: string }>(
  entries: Array<MarginEntry<T>>,
  sales: Map<string, ProductSales>,
  thresholds: MarginThresholds,
): MarginSummary<T> {
  let lowCount = 0;
  let negativeCount = 0;
  let noCostCount = 0;
  let revenue = 0;
  let cost = 0;
  let uncostedRevenue = 0;
  let lowest: MarginSummary<T>["lowest"] = null;
  let highest: MarginSummary<T>["highest"] = null;
  for (const { product, prices } of entries) {
    const levels = prices.map(({ margin }) => marginLevel(margin, thresholds));
    if (levels.includes("NEGATIVE")) negativeCount++;
    else if (levels.some((level) => LOW_LEVELS.includes(level))) lowCount++;
    if (levels.every((level) => level === "NO_COST")) noCostCount++;
    for (const { margin } of prices) {
      if (margin == null) continue;
      if (!lowest || margin < lowest.margin) lowest = { product, margin };
      if (!highest || margin > highest.margin) highest = { product, margin };
    }
    const sold = sales.get(product.id);
    if (sold) {
      revenue += sold.revenue;
      cost += sold.cost;
      uncostedRevenue += sold.uncostedRevenue;
    }
  }
  const grossProfit = roundMoney(revenue - cost);
  return {
    productCount: entries.length,
    noCostCount,
    lowCount,
    negativeCount,
    simpleAverage: simpleAverageMargin(
      entries.map(({ prices }) => prices.map(({ margin }) => margin)),
    ),
    weightedAverage:
      revenue > 0 ? roundMoney((grossProfit / revenue) * 100) : null,
    grossProfit,
    revenue: roundMoney(revenue),
    uncostedRevenue: roundMoney(uncostedRevenue),
    lowest,
    highest,
  };
}
