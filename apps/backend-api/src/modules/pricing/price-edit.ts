import { BadRequestException } from '@nestjs/common';
import {
  bundleFormatQuantity,
  FixedFormat,
  formatPricing,
  isBundleFormat,
  markupForPrice,
  PRICE_FORMAT_FIELDS,
  PriceFormat,
  priceFormatLabel,
} from '@pos/shared-utils';
import { ProductEntity } from '../../entities/product.entity';

/** Names used by the product's own edit log, shown in Review. */
const FIXED_EDIT_LABELS: Record<
  FixedFormat,
  { price: string; percent: string; fixed: string }
> = {
  UNIT: {
    price: 'Selling price',
    percent: 'Markup %',
    fixed: 'Fixed markup',
  },
  PACK: {
    price: 'Pack price',
    percent: 'Pack markup %',
    fixed: 'Pack fixed markup',
  },
  HALF_PACK: {
    price: 'Half-pack price',
    percent: 'Half-pack markup %',
    fixed: 'Half-pack fixed markup',
  },
};

function editLabels(format: PriceFormat) {
  if (!isBundleFormat(format)) return FIXED_EDIT_LABELS[format];
  const label = priceFormatLabel(format);
  return {
    price: `${label} price`,
    percent: `${label} markup %`,
    fixed: `${label} fixed markup`,
  };
}

export const peso = (value: unknown) =>
  Number(value) ? `₱${Number(value).toFixed(2)}` : '—';
const percent = (value: unknown) => (Number(value) ? `${Number(value)}%` : '—');

export const formatLabel = (format: PriceFormat) =>
  priceFormatLabel(format).toLowerCase();

/**
 * The fields to write for new selling prices: the prices and the markup that
 * belongs to each. Cost is never one of them.
 */
export function priceEdit(
  product: ProductEntity,
  prices: Map<PriceFormat, number>,
) {
  const patch: Record<string, unknown> = {};
  let bundles = product.bundles ?? [];
  const edits: Array<{ label: string; from: string; to: string }> = [];
  for (const [format, price] of prices) {
    const current = formatPricing(product, format)!;
    if (current.price === price) continue;
    if (current.cost != null && price < current.cost) {
      throw new BadRequestException(
        `The ${formatLabel(format)} price of ${product.name} cannot be below its cost of ${peso(current.cost)}.`,
      );
    }
    const fields = isBundleFormat(format) ? null : PRICE_FORMAT_FIELDS[format];
    const quantity = isBundleFormat(format) ? bundleFormatQuantity(format) : 0;
    const before = fields
      ? {
          markupPercentage: product[fields.markupPercentage],
          markupFixed: product[fields.markupFixed],
        }
      : bundles.find((bundle) => bundle.quantity === quantity)!;
    const labels = editLabels(format);
    const markup = markupForPrice(price, current.cost, before);
    const track = (label: string, from: string, to: string) => {
      if (from !== to) edits.push({ label, from, to });
    };
    track(labels.price, peso(current.price), peso(price));
    track(
      labels.percent,
      percent(before.markupPercentage),
      percent(markup.markupPercentage),
    );
    track(labels.fixed, peso(before.markupFixed), peso(markup.markupFixed));
    if (fields) {
      patch[fields.price] = price;
      patch[fields.markupPercentage] = markup.markupPercentage;
      patch[fields.markupFixed] = markup.markupFixed;
    } else {
      bundles = bundles.map((bundle) =>
        bundle.quantity === quantity ? { quantity, price, ...markup } : bundle,
      );
      patch.bundles = bundles;
    }
  }
  return { patch, edits };
}
