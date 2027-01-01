import { ProductBundle } from "@pos/shared-types";
import {
  bundleLabel,
  MAX_BUNDLE_QUANTITY,
  MAX_BUNDLES,
  soldBundles,
} from "./pricing";

/**
 * Selling prices for a unit, a pack, a half-pack, and other bundle sizes.
 *
 * price = round(round(unit cost) × quantity + percent + fixed amount)
 *
 * A typed sell price is kept until the cost changes (when that tier has a
 * markup), the quantity changes, or the markup changes. Percent and fixed
 * markup are both applied to the tier cost. They are not stacked on top of
 * a price that was typed by hand.
 */

export type PriceTierKey = "unit" | "pack" | "halfPack";

/** One extra size on a form, as typed. */
export interface BundleFields {
  quantity: string;
  markupPercentage: string;
  markupFixed: string;
  price: string;
  /** Same meaning as PriceManual. */
  manual: boolean;
}

export const EMPTY_BUNDLE: BundleFields = {
  quantity: "",
  markupPercentage: "",
  markupFixed: "",
  price: "",
  manual: false,
};

export interface TierPricingFields {
  cost: string;
  markupPercentage: string;
  markupFixed: string;
  price: string;
  packQuantity: string;
  packMarkupPercentage: string;
  packMarkupFixed: string;
  packPrice: string;
  halfPackQuantity: string;
  halfPackMarkupPercentage: string;
  halfPackMarkupFixed: string;
  halfPackPrice: string;
  bundles: BundleFields[];
}

/** True when the sell price was saved or typed and should survive a cost edit that has no markup. */
export interface PriceManual {
  unit: boolean;
  pack: boolean;
  halfPack: boolean;
}

export const EMPTY_TIER_PRICING: TierPricingFields = {
  cost: "",
  markupPercentage: "",
  markupFixed: "",
  price: "",
  packQuantity: "",
  packMarkupPercentage: "",
  packMarkupFixed: "",
  packPrice: "",
  halfPackQuantity: "",
  halfPackMarkupPercentage: "",
  halfPackMarkupFixed: "",
  halfPackPrice: "",
  bundles: [],
};

/** New product: sell prices follow the cost until someone types a price. */
export const TRACK_COST: PriceManual = {
  unit: false,
  pack: false,
  halfPack: false,
};

/** Existing product: keep the saved sell prices until cost, quantity, or markup is edited. */
export const KEEP_SAVED_PRICES: PriceManual = {
  unit: true,
  pack: true,
  halfPack: true,
};

const UNIT_BELOW_COST =
  "Unit price cannot be below cost. A profit of zero is allowed.";
const PACK_BELOW_COST =
  "Pack price cannot be below the cost of that pack. A profit of zero is allowed.";
const HALF_BELOW_COST =
  "Half-pack price cannot be below the cost of that half-pack. A profit of zero is allowed.";

const TIER_FIELDS = {
  unit: {
    quantityKey: null,
    pctKey: "markupPercentage",
    fixedKey: "markupFixed",
    priceKey: "price",
  },
  pack: {
    quantityKey: "packQuantity",
    pctKey: "packMarkupPercentage",
    fixedKey: "packMarkupFixed",
    priceKey: "packPrice",
  },
  halfPack: {
    quantityKey: "halfPackQuantity",
    pctKey: "halfPackMarkupPercentage",
    fixedKey: "halfPackMarkupFixed",
    priceKey: "halfPackPrice",
  },
} as const;

export function roundMoney(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

export function parsePricingNumber(
  value: string | number | null | undefined,
): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (value == null) return 0;
  const trimmed = String(value).trim();
  if (trimmed === "" || trimmed === "-" || trimmed === "." || trimmed === "-.") {
    return 0;
  }
  const parsed = parseFloat(trimmed);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Per-unit cost stored on the product (two decimal places). */
export function pricingUnitCost(unitCost: number): number {
  return roundMoney(Number.isFinite(unitCost) ? unitCost : 0);
}

/**
 * Sell price from a cost base plus an optional percent and/or fixed markup.
 * Both markups are added to the base. A missing markup counts as zero.
 */
export function applyMarkup(
  base: number,
  markupPercentage?: number | null,
  markupFixed?: number | null,
): number {
  const amount = Number.isFinite(base) ? base : 0;
  const percent = Number(markupPercentage) || 0;
  const fixed = Number(markupFixed) || 0;
  return roundMoney(amount + (amount * percent) / 100 + fixed);
}

export function tierQuantity(fields: TierPricingFields, tier: PriceTierKey): number {
  if (tier === "unit") return 1;
  const key = TIER_FIELDS[tier].quantityKey;
  const parsed = parseInt(fields[key], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function tierHasMarkup(fields: TierPricingFields, tier: PriceTierKey): boolean {
  const { pctKey, fixedKey } = TIER_FIELDS[tier];
  return (
    parsePricingNumber(fields[pctKey]) !== 0 ||
    parsePricingNumber(fields[fixedKey]) !== 0
  );
}

function textValue(value: unknown): string {
  if (value == null || value === "") return "";
  return String(value);
}

export function tierPricingFromProduct(product?: {
  cost?: number | string | null;
  price?: number | string | null;
  markupPercentage?: number | string | null;
  markupFixed?: number | string | null;
  packQuantity?: number | string | null;
  packMarkupPercentage?: number | string | null;
  packMarkupFixed?: number | string | null;
  packPrice?: number | string | null;
  halfPackQuantity?: number | string | null;
  halfPackMarkupPercentage?: number | string | null;
  halfPackMarkupFixed?: number | string | null;
  halfPackPrice?: number | string | null;
  bundles?: ProductBundle[] | null;
} | null): TierPricingFields {
  return {
    cost: textValue(product?.cost),
    markupPercentage: textValue(product?.markupPercentage),
    markupFixed: textValue(product?.markupFixed),
    price: textValue(product?.price),
    packQuantity: textValue(product?.packQuantity),
    packMarkupPercentage: textValue(product?.packMarkupPercentage),
    packMarkupFixed: textValue(product?.packMarkupFixed),
    packPrice: textValue(product?.packPrice),
    halfPackQuantity: textValue(product?.halfPackQuantity),
    halfPackMarkupPercentage: textValue(product?.halfPackMarkupPercentage),
    halfPackMarkupFixed: textValue(product?.halfPackMarkupFixed),
    halfPackPrice: textValue(product?.halfPackPrice),
    bundles: (product?.bundles ?? []).map((bundle) => ({
      quantity: textValue(bundle.quantity),
      markupPercentage: textValue(bundle.markupPercentage),
      markupFixed: textValue(bundle.markupFixed),
      price: textValue(bundle.price),
      manual: true,
    })),
  };
}

/** Pieces in the bundle, or 0 while it is not a whole number above 1. */
export function bundleQuantity(bundle: BundleFields): number {
  const quantity = Number(bundle.quantity);
  return Number.isInteger(quantity) && quantity > 1 ? quantity : 0;
}

function bundleHasMarkup(bundle: BundleFields): boolean {
  return (
    parsePricingNumber(bundle.markupPercentage) !== 0 ||
    parsePricingNumber(bundle.markupFixed) !== 0
  );
}

function pricedFromCost(bundle: BundleFields, unitCost: number): BundleFields {
  const quantity = bundleQuantity(bundle);
  const price = quantity
    ? applyMarkup(
        pricingUnitCost(unitCost) * quantity,
        parsePricingNumber(bundle.markupPercentage),
        parsePricingNumber(bundle.markupFixed),
      )
    : 0;
  return { ...bundle, price: price > 0 ? price.toFixed(2) : "", manual: false };
}

/** Changes one bundle and its price, by the same rules as a pack. */
export function changeBundle(
  fields: TierPricingFields,
  index: number,
  change: Partial<Omit<BundleFields, "manual">>,
  unitCost: number,
): TierPricingFields {
  const edited = { ...fields.bundles[index], ...change };
  const keepsPrice =
    change.price !== undefined ||
    (change.quantity === undefined &&
      !bundleHasMarkup(edited) &&
      edited.price.trim() !== "");
  const bundle = keepsPrice
    ? { ...edited, manual: true }
    : pricedFromCost(edited, unitCost);
  return {
    ...fields,
    bundles: fields.bundles.map((current, at) => (at === index ? bundle : current)),
  };
}

function writeTierPrice(
  fields: TierPricingFields,
  tier: PriceTierKey,
  unitCost: number,
): void {
  const { pctKey, fixedKey, priceKey } = TIER_FIELDS[tier];
  const quantity = tierQuantity(fields, tier);
  if (tier !== "unit" && quantity <= 0) {
    fields[priceKey] = "";
    return;
  }
  const price = applyMarkup(
    pricingUnitCost(unitCost) * quantity,
    parsePricingNumber(fields[pctKey]),
    parsePricingNumber(fields[fixedKey]),
  );
  fields[priceKey] = price > 0 ? price.toFixed(2) : "";
}

function tierBasis(unitCost: number, quantity: number): number {
  return roundMoney(pricingUnitCost(unitCost) * quantity);
}

/**
 * Recalculate sell prices after the per-unit cost changes.
 * A tier with a markup always follows the cost. A tier without a markup
 * keeps a typed or saved price, and fills a blank price from the cost.
 */
export function changeExternalUnitCost(
  fields: TierPricingFields,
  manual: PriceManual,
  unitCost: number,
): { fields: TierPricingFields; manual: PriceManual } {
  const next: TierPricingFields = { ...fields };
  const nextManual: PriceManual = { ...manual };
  (["unit", "pack", "halfPack"] as const).forEach((tier) => {
    const priceKey = TIER_FIELDS[tier].priceKey;
    if (tier !== "unit" && tierQuantity(next, tier) <= 0) {
      next[priceKey] = "";
      return;
    }
    const followCost = !nextManual[tier] || tierHasMarkup(next, tier) || next[priceKey].trim() === "";
    if (followCost) {
      writeTierPrice(next, tier, unitCost);
      nextManual[tier] = false;
    }
  });
  next.bundles = fields.bundles.map((bundle) =>
    !bundle.manual || bundleHasMarkup(bundle) || bundle.price.trim() === ""
      ? pricedFromCost(bundle, unitCost)
      : bundle,
  );
  return { fields: next, manual: nextManual };
}

export function changeUnitCost(
  fields: TierPricingFields,
  manual: PriceManual,
  rawCost: string,
): { fields: TierPricingFields; manual: PriceManual } {
  return changeExternalUnitCost(
    { ...fields, cost: rawCost },
    manual,
    parsePricingNumber(rawCost),
  );
}

export function changeTierMarkup(
  fields: TierPricingFields,
  manual: PriceManual,
  tier: PriceTierKey,
  kind: "percentage" | "fixed",
  raw: string,
  unitCost: number,
): { fields: TierPricingFields; manual: PriceManual } {
  const { pctKey, fixedKey, priceKey } = TIER_FIELDS[tier];
  const next: TierPricingFields = {
    ...fields,
    [kind === "percentage" ? pctKey : fixedKey]: raw,
  };
  if (tier !== "unit" && tierQuantity(next, tier) <= 0) {
    next[priceKey] = "";
    return { fields: next, manual };
  }
  if (!tierHasMarkup(next, tier) && next[priceKey].trim() !== "") {
    return { fields: next, manual: { ...manual, [tier]: true } };
  }
  writeTierPrice(next, tier, unitCost);
  return { fields: next, manual: { ...manual, [tier]: false } };
}

export function changeTierQuantity(
  fields: TierPricingFields,
  manual: PriceManual,
  tier: "pack" | "halfPack",
  raw: string,
  unitCost: number,
): { fields: TierPricingFields; manual: PriceManual } {
  const quantityKey = TIER_FIELDS[tier].quantityKey;
  const next: TierPricingFields = { ...fields, [quantityKey]: raw };
  writeTierPrice(next, tier, unitCost);
  return { fields: next, manual: { ...manual, [tier]: false } };
}

export function changeTierPrice(
  fields: TierPricingFields,
  manual: PriceManual,
  tier: PriceTierKey,
  raw: string,
): { fields: TierPricingFields; manual: PriceManual } {
  const priceKey = TIER_FIELDS[tier].priceKey;
  return {
    fields: { ...fields, [priceKey]: raw },
    manual: { ...manual, [tier]: true },
  };
}

/** Nothing was typed on it, so it is not saved. */
function isBlankBundle(bundle: BundleFields): boolean {
  return [
    bundle.quantity,
    bundle.markupPercentage,
    bundle.markupFixed,
    bundle.price,
  ].every((value) => value.trim() === "");
}

function bundleProblem(
  fields: TierPricingFields,
  unitCost: number,
): string | null {
  const bundles = fields.bundles.filter((bundle) => !isBlankBundle(bundle));
  if (bundles.length > MAX_BUNDLES) {
    return `A product can have up to ${MAX_BUNDLES} bundles.`;
  }
  const seen = new Set<number>();
  for (const bundle of bundles) {
    const quantity = bundleQuantity(bundle);
    const label = bundleLabel(quantity);
    if (!quantity || quantity > MAX_BUNDLE_QUANTITY) {
      return `Enter how many pieces are in each bundle, from 2 to ${MAX_BUNDLE_QUANTITY}.`;
    }
    if (seen.has(quantity)) return `${label} is listed twice.`;
    seen.add(quantity);
    if (quantity === tierQuantity(fields, "pack")) {
      return `${label} is already the pack. Change its price there.`;
    }
    if (quantity === tierQuantity(fields, "halfPack")) {
      return `${label} is already the half-pack. Change its price there.`;
    }
    const price = roundMoney(parsePricingNumber(bundle.price));
    if (price <= 0) return `Enter a price for ${label}.`;
    if (Math.round((price - tierBasis(unitCost, quantity)) * 100) < 0) {
      return `The ${label} price cannot be below the cost of ${quantity} pieces. A profit of zero is allowed.`;
    }
  }
  return null;
}

/** Why these prices cannot be saved, or null when they can. */
export function pricingProblem(
  fields: TierPricingFields,
  unitCost = parsePricingNumber(fields.cost),
): string | null {
  if (fields.price.trim() !== "") {
    const price = roundMoney(parsePricingNumber(fields.price));
    if (Math.round((price - tierBasis(unitCost, 1)) * 100) < 0) {
      return UNIT_BELOW_COST;
    }
  }

  const packQty = tierQuantity(fields, "pack");
  if (packQty > 0 && parsePricingNumber(fields.packPrice) > 0) {
    const packPrice = roundMoney(parsePricingNumber(fields.packPrice));
    if (Math.round((packPrice - tierBasis(unitCost, packQty)) * 100) < 0) {
      return PACK_BELOW_COST;
    }
  }

  const halfQty = tierQuantity(fields, "halfPack");
  if (halfQty > 0 && parsePricingNumber(fields.halfPackPrice) > 0) {
    const halfPrice = roundMoney(parsePricingNumber(fields.halfPackPrice));
    if (Math.round((halfPrice - tierBasis(unitCost, halfQty)) * 100) < 0) {
      return HALF_BELOW_COST;
    }
  }

  return bundleProblem(fields, unitCost);
}

export interface CatalogPricingIssue {
  /** Unit, Pack, Half-pack, or a bundle such as By 8. */
  label: string;
  price: number;
  cost: number;
  action: string;
}

function positivePieceCount(value: number | string | null | undefined): number {
  const parsed = parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/**
 * Current catalog prices that sit below the saved cost. A unit cost that
 * matches the pack price is called out so it can be stored per piece.
 */
export function catalogPricingIssues(product: {
  cost?: number | string | null;
  price?: number | string | null;
  packQuantity?: number | string | null;
  packPrice?: number | string | null;
  halfPackQuantity?: number | string | null;
  halfPackPrice?: number | string | null;
  bundles?: ProductBundle[] | null;
}): CatalogPricingIssue[] {
  const cost = pricingUnitCost(parsePricingNumber(product.cost));
  if (cost <= 0) return [];

  const issues: CatalogPricingIssue[] = [];
  const price = roundMoney(parsePricingNumber(product.price));
  if (Math.round((price - cost) * 100) < 0) {
    const pack = positivePieceCount(product.packQuantity);
    const perPiece = pack > 1 ? roundMoney(cost / pack) : null;
    const savedAsPack =
      perPiece != null &&
      price > 0 &&
      Math.abs(price - perPiece) / price <= 0.2;
    issues.push({
      label: "Unit",
      price,
      cost,
      action: savedAsPack
        ? `Saved cost matches a pack of ${pack}. Set the product cost to ${perPiece.toFixed(2)} per piece.`
        : "Raise the selling price or correct the cost.",
    });
  }

  const packQty = positivePieceCount(product.packQuantity);
  const packPrice = roundMoney(parsePricingNumber(product.packPrice));
  const packCost = roundMoney(cost * packQty);
  if (packQty > 0 && packPrice > 0 && Math.round((packPrice - packCost) * 100) < 0) {
    issues.push({
      label: "Pack",
      price: packPrice,
      cost: packCost,
      action: `Pack price is below the cost of ${packQty} pieces.`,
    });
  }

  const halfQty = positivePieceCount(product.halfPackQuantity);
  const halfPrice = roundMoney(parsePricingNumber(product.halfPackPrice));
  const halfCost = roundMoney(cost * halfQty);
  if (halfQty > 0 && halfPrice > 0 && Math.round((halfPrice - halfCost) * 100) < 0) {
    issues.push({
      label: "Half-pack",
      price: halfPrice,
      cost: halfCost,
      action: `Half-pack price is below the cost of ${halfQty} pieces.`,
    });
  }

  for (const bundle of soldBundles(product.bundles)) {
    const label = bundleLabel(bundle.quantity);
    const bundleCost = roundMoney(cost * bundle.quantity);
    if (Math.round((bundle.price - bundleCost) * 100) < 0) {
      issues.push({
        label,
        price: bundle.price,
        cost: bundleCost,
        action: `${label} price is below the cost of ${bundle.quantity} pieces.`,
      });
    }
  }

  return issues;
}

export function nullablePricingNumber(value: string): number | null {
  if (value.trim() === "") return null;
  const parsed = parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function nullablePricingInt(value: string): number | null {
  if (value.trim() === "") return null;
  const parsed = parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function positiveIntOrNull(value: string): number | null {
  const parsed = nullablePricingInt(value);
  return parsed != null && parsed > 0 ? parsed : null;
}

function positiveMoneyOrNull(value: string): number | null {
  const parsed = nullablePricingNumber(value);
  return parsed != null && parsed > 0 ? roundMoney(parsed) : null;
}

function bundlesPayload(bundles: BundleFields[]): ProductBundle[] {
  return bundles
    .flatMap((bundle) => {
      const quantity = bundleQuantity(bundle);
      const price = positiveMoneyOrNull(bundle.price);
      return quantity && price != null
        ? [
            {
              quantity,
              price,
              markupPercentage: nullablePricingNumber(bundle.markupPercentage),
              markupFixed: nullablePricingNumber(bundle.markupFixed),
            },
          ]
        : [];
    })
    .sort((a, b) => a.quantity - b.quantity);
}

export function tierPricingPayload(fields: TierPricingFields) {
  return {
    cost: parsePricingNumber(fields.cost),
    price: parsePricingNumber(fields.price),
    markupPercentage: nullablePricingNumber(fields.markupPercentage),
    markupFixed: nullablePricingNumber(fields.markupFixed),
    packQuantity: positiveIntOrNull(fields.packQuantity),
    packMarkupPercentage: nullablePricingNumber(fields.packMarkupPercentage),
    packMarkupFixed: nullablePricingNumber(fields.packMarkupFixed),
    packPrice: positiveMoneyOrNull(fields.packPrice),
    halfPackQuantity: positiveIntOrNull(fields.halfPackQuantity),
    halfPackMarkupPercentage: nullablePricingNumber(fields.halfPackMarkupPercentage),
    halfPackMarkupFixed: nullablePricingNumber(fields.halfPackMarkupFixed),
    halfPackPrice: positiveMoneyOrNull(fields.halfPackPrice),
    bundles: bundlesPayload(fields.bundles),
  };
}

/**
 * Prices and markups to store on a delivery line. Null clears a pack,
 * half-pack, or markup when the delivery is received. A blank unit price
 * is omitted so it cannot wipe the product's selling price. Bundles only
 * carry new prices: a delivery never adds one to the product or removes one.
 */
export function deliveryPriceOverrides(fields: TierPricingFields) {
  const price = positiveMoneyOrNull(fields.price);
  const bundles = bundlesPayload(fields.bundles);
  return {
    ...(price != null ? { priceOverride: price } : {}),
    packQuantityOverride: positiveIntOrNull(fields.packQuantity),
    packPriceOverride: positiveMoneyOrNull(fields.packPrice),
    halfPackQuantityOverride: positiveIntOrNull(fields.halfPackQuantity),
    halfPackPriceOverride: positiveMoneyOrNull(fields.halfPackPrice),
    markupPercentage: nullablePricingNumber(fields.markupPercentage),
    markupFixed: nullablePricingNumber(fields.markupFixed),
    packMarkupPercentage: nullablePricingNumber(fields.packMarkupPercentage),
    packMarkupFixed: nullablePricingNumber(fields.packMarkupFixed),
    halfPackMarkupPercentage: nullablePricingNumber(fields.halfPackMarkupPercentage),
    halfPackMarkupFixed: nullablePricingNumber(fields.halfPackMarkupFixed),
    ...(bundles.length > 0 ? { bundleOverrides: bundles } : {}),
  };
}
