import { CreateOrderItemDto } from "@pos/shared-types";

/**
 * Determine which pricing tier applies for a given quantity.
 * Priority: pack (highest threshold) → half-pack → individual.
 */
export type PriceTier = "pack" | "halfPack" | "unit";

export function getActivePriceTier(
  quantity: number,
  packPrice?: number,
  packQuantity?: number,
  halfPackPrice?: number,
  halfPackQuantity?: number,
): PriceTier {
  if (packPrice && packQuantity && packQuantity > 0 && quantity >= packQuantity) {
    return "pack";
  }
  if (halfPackPrice && halfPackQuantity && halfPackQuantity > 0 && quantity >= halfPackQuantity) {
    return "halfPack";
  }
  return "unit";
}

/**
 * Breakdown of how a quantity decomposes into full packs, half-packs, and
 * leftover individual pieces, along with the subtotal for each portion.
 */
export interface PriceBreakdown {
  packs: number;
  halfPacks: number;
  units: number;
  packSubtotal: number;
  halfPackSubtotal: number;
  unitSubtotal: number;
  total: number;
}

/**
 * Decompose a quantity into the greatest number of full packs, then
 * half-packs, then leftover individual pieces — and price each portion at
 * its own tier. This ensures a quantity like "1 pack + 1 pc" is priced as
 * (packPrice + 1 × unitPrice) rather than discounting the extra piece at
 * the pack's per-unit rate.
 *
 * @param quantity       - Number of items being purchased
 * @param unitPrice      - Price per single item
 * @param packPrice      - Total sell price for a full pack (optional)
 * @param packQuantity   - Items that make a full pack (optional)
 * @param halfPackPrice  - Total sell price for a half-pack (optional)
 * @param halfPackQuantity - Items that make a half-pack (optional)
 */
export function calculatePriceBreakdown(
  quantity: number,
  unitPrice: number,
  packPrice?: number,
  packQuantity?: number,
  halfPackPrice?: number,
  halfPackQuantity?: number,
): PriceBreakdown {
  let remaining = Math.max(0, quantity);
  let packs = 0;
  let halfPacks = 0;

  if (packPrice && packQuantity && packQuantity > 0) {
    packs = Math.floor(remaining / packQuantity);
    remaining -= packs * packQuantity;
  }

  if (halfPackPrice && halfPackQuantity && halfPackQuantity > 0) {
    halfPacks = Math.floor(remaining / halfPackQuantity);
    remaining -= halfPacks * halfPackQuantity;
  }

  const units = remaining;
  const packSubtotal = Number((packs * (packPrice || 0)).toFixed(2));
  const halfPackSubtotal = Number((halfPacks * (halfPackPrice || 0)).toFixed(2));
  const unitSubtotal = Number((units * unitPrice).toFixed(2));
  const total = Number((packSubtotal + halfPackSubtotal + unitSubtotal).toFixed(2));

  return { packs, halfPacks, units, packSubtotal, halfPackSubtotal, unitSubtotal, total };
}

/** Short cart label such as "2 packs + 1 half-pack + 3 pcs". Empty when the line is only loose pieces. */
export function formatPriceBreakdownLabel(breakdown: PriceBreakdown): string {
  const parts: string[] = [];
  if (breakdown.packs > 0) {
    parts.push(`${breakdown.packs} pack${breakdown.packs === 1 ? "" : "s"}`);
  }
  if (breakdown.halfPacks > 0) {
    parts.push(
      `${breakdown.halfPacks} half-pack${breakdown.halfPacks === 1 ? "" : "s"}`,
    );
  }
  if (breakdown.units > 0 && parts.length > 0) {
    parts.push(`${breakdown.units} pc${breakdown.units === 1 ? "" : "s"}`);
  }
  return parts.join(" + ");
}

/**
 * Fields needed to count how many items a line represents.
 * Quantity is stored in pieces. Pack fields turn full packs and half-packs
 * into single items.
 */
export interface SoldItemCountInput {
  quantity: number;
  packPrice?: number | null;
  packQuantity?: number | null;
  halfPackPrice?: number | null;
  halfPackQuantity?: number | null;
}

function positiveAmount(value?: number | null): number | undefined {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? amount : undefined;
}

/**
 * Count the sold items on one line.
 *
 * A pack counts as one item, and a half-pack counts as one item. Pieces that
 * do not fill a pack or half-pack still count one each. A line of 12 pieces
 * priced as one pack is 1 item, not 12.
 */
export function calculateSoldItemCount(item: SoldItemCountInput): number {
  const quantity = Number(item.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0) return 0;

  const packPrice = positiveAmount(item.packPrice);
  const packQuantity = positiveAmount(item.packQuantity);
  const halfPackPrice = positiveAmount(item.halfPackPrice);
  const halfPackQuantity = positiveAmount(item.halfPackQuantity);
  const hasPack = packPrice != null && packQuantity != null;
  const hasHalf = halfPackPrice != null && halfPackQuantity != null;
  if (!hasPack && !hasHalf) return quantity;

  const breakdown = calculatePriceBreakdown(
    quantity,
    0,
    hasPack ? packPrice : undefined,
    hasPack ? packQuantity : undefined,
    hasHalf ? halfPackPrice : undefined,
    hasHalf ? halfPackQuantity : undefined,
  );
  return breakdown.packs + breakdown.halfPacks + breakdown.units;
}

/**
 * Sum sold items across a list of lines.
 * This is the order's Total Items: each pack or half-pack counts as one,
 * and loose pieces count individually.
 */
export function calculateTotalSoldItemCount(items: SoldItemCountInput[]): number {
  return items.reduce((sum, item) => sum + calculateSoldItemCount(item), 0);
}

export interface PieceSurchargeSource {
  price: number;
  convenienceMarkupPercentage?: number | null;
  convenienceMarkup?: number | null;
  addonPrice?: number | null;
  packPrice?: number | null;
  packQuantity?: number | null;
  halfPackPrice?: number | null;
  halfPackQuantity?: number | null;
}

/**
 * Per-piece fee for convenience and refrigeration. The percent is taken from
 * the catalog piece price, then the fixed amounts are added. Pack and
 * half-pack prices pick this up once per piece inside the tier.
 */
export function pieceSurcharge(
  product: PieceSurchargeSource,
  includeConvenience: boolean,
  includeAddon: boolean,
): number {
  let surcharge = 0;
  if (includeConvenience) {
    const percent = Number(product.convenienceMarkupPercentage) || 0;
    const fixed = Number(product.convenienceMarkup) || 0;
    const unit = Number(product.price) || 0;
    if (percent > 0) surcharge += (unit * percent) / 100;
    if (fixed > 0) surcharge += fixed;
  }
  if (includeAddon) {
    const addon = Number(product.addonPrice) || 0;
    if (addon > 0) surcharge += addon;
  }
  return Number(surcharge.toFixed(2));
}

/** Adds a per-piece fee to the unit price and to each tier that contains pieces. */
export function withPieceSurcharge<T extends PieceSurchargeSource>(
  product: T,
  surcharge: number,
): T {
  if (!surcharge) return product;
  const next: T = {
    ...product,
    price: Number((Number(product.price) + surcharge).toFixed(2)),
  };
  const packQuantity = Number(product.packQuantity) || 0;
  const halfPackQuantity = Number(product.halfPackQuantity) || 0;
  if (Number(product.packPrice) > 0 && packQuantity > 0) {
    next.packPrice = Number(
      (Number(product.packPrice) + surcharge * packQuantity).toFixed(2),
    );
  }
  if (Number(product.halfPackPrice) > 0 && halfPackQuantity > 0) {
    next.halfPackPrice = Number(
      (Number(product.halfPackPrice) + surcharge * halfPackQuantity).toFixed(2),
    );
  }
  return next;
}

/**
 * Calculate the effective (blended) unit price based on quantity and tiered
 * pricing, e.g. for a quantity made up of a full pack plus one extra piece,
 * this returns the average price per unit across the whole quantity so that
 * `effectivePrice * quantity` equals the correct blended total.
 */
export function calculateEffectivePrice(
  quantity: number,
  unitPrice: number,
  packPrice?: number,
  packQuantity?: number,
  halfPackPrice?: number,
  halfPackQuantity?: number,
): number {
  if (quantity <= 0) return unitPrice;
  const breakdown = calculatePriceBreakdown(
    quantity,
    unitPrice,
    packPrice,
    packQuantity,
    halfPackPrice,
    halfPackQuantity,
  );
  return breakdown.total / quantity;
}

/**
 * Calculate line item subtotal with tiered pricing support. Decomposes the
 * quantity into packs, half-packs, and leftover units so mixed quantities
 * (e.g. 1 pack + 1 pc) are priced correctly per-tier.
 */
export function calculateLineSubtotalWithTieredPrice(
  quantity: number,
  unitPrice: number,
  packPrice?: number,
  packQuantity?: number,
  halfPackPrice?: number,
  halfPackQuantity?: number,
): number {
  const breakdown = calculatePriceBreakdown(
    quantity,
    unitPrice,
    packPrice,
    packQuantity,
    halfPackPrice,
    halfPackQuantity,
  );
  return breakdown.total;
}

/**
 * Calculate line item subtotal (quantity × unit price)
 */
export function calculateLineSubtotal(
  quantity: number,
  unitPrice: number,
): number {
  return Number((quantity * unitPrice).toFixed(2));
}

/**
 * Calculate line item total (subtotal - discount + tax)
 */
export function calculateLineTotal(
  quantity: number,
  unitPrice: number,
  taxRate: number,
  discountAmount: number = 0,
): number {
  const subtotal = calculateLineSubtotal(quantity, unitPrice);
  const afterDiscount = subtotal - discountAmount;
  const tax = afterDiscount * taxRate;
  return Number((afterDiscount + tax).toFixed(2));
}

/**
 * Calculate order subtotal from items
 */
export function calculateOrderSubtotal(
  items: Array<{ quantity: number; unitPrice: number }>,
): number {
  const total = items.reduce((sum, item) => {
    return sum + calculateLineSubtotal(item.quantity, item.unitPrice);
  }, 0);
  return Number(total.toFixed(2));
}

/**
 * Calculate order total amount
 */
export function calculateOrderTotal(
  subtotal: number,
  taxAmount: number,
  discountAmount: number = 0,
): number {
  return Number((subtotal - discountAmount + taxAmount).toFixed(2));
}

/**
 * Apply percentage discount
 */
export function applyPercentageDiscount(
  amount: number,
  discountPercent: number,
): number {
  const discount = amount * (discountPercent / 100);
  return Number(discount.toFixed(2));
}

/**
 * Apply fixed discount (ensures non-negative result)
 */
export function applyFixedDiscount(
  amount: number,
  discountAmount: number,
): number {
  const result = Math.max(0, amount - discountAmount);
  return Number(result.toFixed(2));
}

/**
 * Calculate profit margin
 */
export function calculateProfitMargin(price: number, cost: number): number {
  if (price === 0) return 0;
  return Number((((price - cost) / price) * 100).toFixed(2));
}

/**
 * Calculate markup percentage
 */
export function calculateMarkup(price: number, cost: number): number {
  if (cost === 0) return 0;
  return Number((((price - cost) / cost) * 100).toFixed(2));
}

/**
 * Round to nearest currency unit (e.g., 0.05 for some currencies)
 */
export function roundCurrency(
  amount: number,
  precision: number = 0.01,
): number {
  return Number((Math.round(amount / precision) * precision).toFixed(2));
}

/**
 * Round an amount up to the next whole peso.
 * Whole amounts (e.g. 50.00) are unchanged. Zero/negative stay 0.
 */
export function roundUpToWholePeso(amount: number): number {
  const normalized = Number(Math.max(0, amount).toFixed(2));
  return Math.ceil(normalized);
}

/**
 * Apply optional whole-peso round-up to a price or amount due.
 */
export function applyAmountDueRounding(
  amount: number,
  enabled: boolean,
): number {
  return enabled
    ? roundUpToWholePeso(amount)
    : Number(Math.max(0, amount).toFixed(2));
}

export interface AmountDue {
  /** Points used. One point pays one peso. */
  pointsRedeemed: number;
  amountDue: number;
  /** Cents added by rounding, to put on a product line so totals still add up. */
  roundingAdjustment: number;
}

/**
 * What a sale still costs after exchange credit and loyalty points.
 *
 * Points are whole pesos. When the customer has enough for everything, the
 * last cents take one more point instead of being left over as cash to pay.
 */
export function settleAmountDue({
  grossTotal,
  exchangeCredit = 0,
  points = 0,
  roundUp,
}: {
  grossTotal: number;
  exchangeCredit?: number;
  points?: number;
  roundUp: boolean;
}): AmountDue {
  const payable = Number(Math.max(0, grossTotal - exchangeCredit).toFixed(2));
  const pointsRedeemed = Math.min(
    Math.max(0, Math.floor(points)),
    roundUpToWholePeso(payable),
  );
  const amountDue = applyAmountDueRounding(payable - pointsRedeemed, roundUp);
  return {
    pointsRedeemed,
    amountDue,
    roundingAdjustment: Number(
      (amountDue + pointsRedeemed - payable).toFixed(2),
    ),
  };
}
