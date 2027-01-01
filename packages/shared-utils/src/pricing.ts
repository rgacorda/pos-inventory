import { ProductBundle } from "@pos/shared-types";

/** Bundle sizes one product can have on top of its pack and half-pack. */
export const MAX_BUNDLES = 10;
export const MAX_BUNDLE_QUANTITY = 1000;

export function bundleLabel(quantity: number): string {
  return `By ${quantity}`;
}

/** The bundles that can be sold, smallest first. */
export function soldBundles(
  bundles: Array<Pick<ProductBundle, "quantity" | "price">> | null | undefined,
): Array<{ quantity: number; price: number }> {
  return (bundles ?? [])
    .map(({ quantity, price }) => ({
      quantity: Math.trunc(Number(quantity)) || 0,
      price: Number(price) || 0,
    }))
    .filter(({ quantity, price }) => quantity > 1 && price > 0)
    .sort((a, b) => a.quantity - b.quantity);
}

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
  /** The other sizes used, smallest first. */
  bundles: Array<{ quantity: number; count: number }>;
  units: number;
  packSubtotal: number;
  halfPackSubtotal: number;
  bundleSubtotal: number;
  unitSubtotal: number;
  total: number;
}

interface PackSize {
  quantity: number;
  price: number;
}

/** How many of each size fit when they are filled one after the other. */
function fillSizes(quantity: number, sizes: PackSize[]): number[] {
  let remaining = quantity;
  return sizes.map((size) => {
    if (size.quantity <= 0) return 0;
    const count = Math.floor(remaining / size.quantity);
    remaining -= count * size.quantity;
    return count;
  });
}

/**
 * How many of each size make up the quantity at the lowest price. Whatever is
 * left is sold by the piece. For the same price the fewest items are used.
 */
function cheapestSizes(
  quantity: number,
  unitPrice: number,
  sizes: PackSize[],
): number[] {
  const counts = sizes.map(() => 0);
  // Whole centavos, so equal prices compare as equal.
  const cents = sizes.map(({ price }) => Math.round(price * 100));
  const unitCents = Math.round(unitPrice * 100);

  // Of a large quantity, all but a small part is always in the size with the
  // lowest price per piece. Only that part has to be worked out.
  let best = -1;
  let largest = 1;
  sizes.forEach((size, index) => {
    if (size.quantity <= 0) return;
    largest = Math.max(largest, size.quantity);
    const bestQuantity = best < 0 ? 1 : sizes[best].quantity;
    const bestCents = best < 0 ? unitCents : cents[best];
    const difference = cents[index] * bestQuantity - bestCents * size.quantity;
    if (difference < 0 || (difference === 0 && size.quantity > bestQuantity)) {
      best = index;
    }
  });
  let remaining = quantity;
  const bestQuantity = best < 0 ? 1 : sizes[best].quantity;
  const limit = bestQuantity * largest;
  if (remaining > limit) {
    const filled = Math.ceil((remaining - limit) / bestQuantity);
    if (best >= 0) counts[best] = filled;
    remaining -= filled * bestQuantity;
  }

  const cost = new Float64Array(remaining + 1);
  const items = new Int32Array(remaining + 1);
  const last = new Int16Array(remaining + 1);
  for (let pieces = 1; pieces <= remaining; pieces++) {
    cost[pieces] = cost[pieces - 1] + unitCents;
    items[pieces] = items[pieces - 1] + 1;
    last[pieces] = -1;
    for (let index = 0; index < sizes.length; index++) {
      const size = sizes[index].quantity;
      if (size <= 0 || size > pieces) continue;
      const price = cost[pieces - size] + cents[index];
      const count = items[pieces - size] + 1;
      if (
        price < cost[pieces] ||
        (price === cost[pieces] && count < items[pieces])
      ) {
        cost[pieces] = price;
        items[pieces] = count;
        last[pieces] = index;
      }
    }
  }
  while (remaining > 0) {
    const index = last[remaining];
    if (index >= 0) counts[index]++;
    remaining -= index >= 0 ? sizes[index].quantity : 1;
  }
  return counts;
}

/**
 * Decompose a quantity into the greatest number of full packs, then
 * half-packs, then leftover individual pieces — and price each portion at
 * its own tier. This ensures a quantity like "1 pack + 1 pc" is priced as
 * (packPrice + 1 × unitPrice) rather than discounting the extra piece at
 * the pack's per-unit rate.
 *
 * A product with other bundle sizes is priced at the cheapest way to make up
 * the quantity instead, because filling the largest size first can cost more:
 * 16 pieces are two bundles of 8, not a pack of 12 and 4 loose ones. Without
 * a unit price that cannot be compared, so the largest sizes go first.
 *
 * @param quantity       - Number of items being purchased
 * @param unitPrice      - Price per single item
 * @param packPrice      - Total sell price for a full pack (optional)
 * @param packQuantity   - Items that make a full pack (optional)
 * @param halfPackPrice  - Total sell price for a half-pack (optional)
 * @param halfPackQuantity - Items that make a half-pack (optional)
 * @param bundles        - Other sizes with their own price (optional)
 */
export function calculatePriceBreakdown(
  quantity: number,
  unitPrice: number,
  packPrice?: number,
  packQuantity?: number,
  halfPackPrice?: number,
  halfPackQuantity?: number,
  bundles?: ProductBundle[] | null,
): PriceBreakdown {
  const pieces = Math.max(0, quantity);
  const size = (price?: number, count?: number): PackSize =>
    price && count ? { quantity: count, price } : { quantity: 0, price: 0 };
  const others = soldBundles(bundles);
  const sizes = [
    size(packPrice, packQuantity),
    size(halfPackPrice, halfPackQuantity),
    ...others,
  ];

  let counts: number[];
  if (others.length === 0) {
    counts = fillSizes(pieces, sizes);
  } else if (unitPrice > 0) {
    counts = cheapestSizes(Math.floor(pieces), unitPrice, sizes);
  } else {
    const order = sizes
      .map((_, index) => index)
      .sort((a, b) => sizes[b].quantity - sizes[a].quantity);
    const filled = fillSizes(
      pieces,
      order.map((index) => sizes[index]),
    );
    counts = sizes.map((_, index) => filled[order.indexOf(index)]);
  }

  const [packs, halfPacks, ...otherCounts] = counts;
  const used = others.flatMap((bundle, index) =>
    otherCounts[index] > 0
      ? [{ quantity: bundle.quantity, count: otherCounts[index] }]
      : [],
  );
  const units =
    pieces -
    sizes.reduce((sum, { quantity }, index) => sum + quantity * counts[index], 0);
  const bundleSubtotal = Number(
    others
      .reduce((sum, { price }, index) => sum + price * otherCounts[index], 0)
      .toFixed(2),
  );
  const packSubtotal = Number((packs * (packPrice || 0)).toFixed(2));
  const halfPackSubtotal = Number((halfPacks * (halfPackPrice || 0)).toFixed(2));
  const unitSubtotal = Number((units * unitPrice).toFixed(2));
  const total = Number(
    (packSubtotal + halfPackSubtotal + bundleSubtotal + unitSubtotal).toFixed(2),
  );

  return {
    packs,
    halfPacks,
    bundles: used,
    units,
    packSubtotal,
    halfPackSubtotal,
    bundleSubtotal,
    unitSubtotal,
    total,
  };
}

/** Short cart label such as "2 packs + 1 half-pack + 1 × By 8 + 3 pcs". Empty when the line is only loose pieces. */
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
  for (const { quantity, count } of breakdown.bundles) {
    parts.push(`${count} × ${bundleLabel(quantity)}`);
  }
  if (breakdown.units > 0 && parts.length > 0) {
    parts.push(`${breakdown.units} pc${breakdown.units === 1 ? "" : "s"}`);
  }
  return parts.join(" + ");
}

type Amount = number | string | null;

/**
 * Fields needed to count how many items a line represents.
 * Quantity is stored in pieces. Pack fields turn full packs, half-packs, and
 * bundles into single items.
 */
export interface SoldItemCountInput {
  quantity?: Amount;
  packPrice?: Amount;
  packQuantity?: Amount;
  halfPackPrice?: Amount;
  halfPackQuantity?: Amount;
  bundles?: ProductBundle[] | null;
  /** Price of one loose piece, to tell which bundles the sale used. */
  piecePrice?: Amount;
}

function positiveAmount(value?: Amount): number | undefined {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? amount : undefined;
}

/** How a sold line was made up. Products sold only by the piece have units. */
function soldBreakdown(item: SoldItemCountInput): PriceBreakdown {
  const quantity = Number(item.quantity);

  const packPrice = positiveAmount(item.packPrice);
  const packQuantity = positiveAmount(item.packQuantity);
  const halfPackPrice = positiveAmount(item.halfPackPrice);
  const halfPackQuantity = positiveAmount(item.halfPackQuantity);
  return calculatePriceBreakdown(
    Number.isFinite(quantity) ? quantity : 0,
    positiveAmount(item.piecePrice) ?? 0,
    packPrice,
    packQuantity,
    halfPackPrice,
    halfPackQuantity,
    item.bundles,
  );
}

/**
 * Count the sold items on one line.
 *
 * A pack, a half-pack, and a bundle count as one item each. Pieces that do
 * not fill one still count one each. A line of 12 pieces priced as one pack
 * is 1 item, not 12.
 */
export function calculateSoldItemCount(item: SoldItemCountInput): number {
  const { packs, halfPacks, bundles, units } = soldBreakdown(item);
  return bundles.reduce((sum, { count }) => sum + count, packs + halfPacks + units);
}

/** Packs in a sold line, such as "1 pack + 2 pcs". Empty for loose pieces. */
export function soldPacksLabel(item: SoldItemCountInput): string {
  return formatPriceBreakdownLabel(soldBreakdown(item));
}

/**
 * Sum sold items across a list of lines.
 * This is the order's Total Items: each pack, half-pack, or bundle counts as
 * one, and loose pieces count individually.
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
  bundles?: ProductBundle[] | null;
}

/**
 * Per-piece fee for convenience and refrigeration. The percent is taken from
 * the catalog piece price, then the fixed amounts are added. Pack, half-pack,
 * and bundle prices pick this up once per piece inside the tier.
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
  if (product.bundles?.length) {
    next.bundles = product.bundles.map((bundle) => ({
      ...bundle,
      price: Number(
        (Number(bundle.price) + surcharge * Number(bundle.quantity)).toFixed(2),
      ),
    }));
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
  bundles?: ProductBundle[] | null,
): number {
  if (quantity <= 0) return unitPrice;
  const breakdown = calculatePriceBreakdown(
    quantity,
    unitPrice,
    packPrice,
    packQuantity,
    halfPackPrice,
    halfPackQuantity,
    bundles,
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
