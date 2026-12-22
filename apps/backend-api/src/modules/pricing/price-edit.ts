import { BadRequestException } from '@nestjs/common';
import {
  formatPricing,
  markupForPrice,
  PRICE_FORMAT_FIELDS,
  PRICE_FORMAT_LABELS,
  PriceFormat,
} from '@pos/shared-utils';
import { ProductEntity } from '../../entities/product.entity';

/** Names used by the product's own edit log, shown in Review. */
const EDIT_LABELS: Record<
  PriceFormat,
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

export const peso = (value: unknown) =>
  Number(value) ? `₱${Number(value).toFixed(2)}` : '—';
const percent = (value: unknown) => (Number(value) ? `${Number(value)}%` : '—');

export const formatLabel = (format: PriceFormat) =>
  PRICE_FORMAT_LABELS[format].toLowerCase();

/**
 * The fields to write for new selling prices: the prices and the markup that
 * belongs to each. Cost is never one of them.
 */
export function priceEdit(
  product: ProductEntity,
  prices: Map<PriceFormat, number>,
) {
  const patch: Record<string, number | null> = {};
  const edits: Array<{ label: string; from: string; to: string }> = [];
  for (const [format, price] of prices) {
    const current = formatPricing(product, format)!;
    if (current.price === price) continue;
    if (current.cost != null && price < current.cost) {
      throw new BadRequestException(
        `The ${formatLabel(format)} price of ${product.name} cannot be below its cost of ${peso(current.cost)}.`,
      );
    }
    const fields = PRICE_FORMAT_FIELDS[format];
    const labels = EDIT_LABELS[format];
    const markup = markupForPrice(price, current.cost, {
      markupPercentage: product[fields.markupPercentage],
      markupFixed: product[fields.markupFixed],
    });
    const track = (label: string, from: string, to: string) => {
      if (from !== to) edits.push({ label, from, to });
    };
    track(labels.price, peso(current.price), peso(price));
    track(
      labels.percent,
      percent(product[fields.markupPercentage]),
      percent(markup.markupPercentage),
    );
    track(
      labels.fixed,
      peso(product[fields.markupFixed]),
      peso(markup.markupFixed),
    );
    patch[fields.price] = price;
    patch[fields.markupPercentage] = markup.markupPercentage;
    patch[fields.markupFixed] = markup.markupFixed;
  }
  return { patch, edits };
}
