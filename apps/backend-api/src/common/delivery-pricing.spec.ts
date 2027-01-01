import {
  DeliveryLinePricing,
  PricingSnapshot,
  withoutOutdatedPricing,
} from './delivery-pricing';

const saved: PricingSnapshot = {
  price: '15.00',
  markupPercentage: '50.00',
  markupFixed: null,
  packQuantity: 8,
  packPrice: '110.00',
  packMarkupPercentage: null,
  packMarkupFixed: null,
  halfPackQuantity: 4,
  halfPackPrice: '58.00',
  halfPackMarkupPercentage: null,
  halfPackMarkupFixed: null,
  bundles: [
    { quantity: 12, price: 160, markupPercentage: null, markupFixed: null },
    { quantity: 20, price: 240, markupPercentage: 20, markupFixed: null },
  ],
};

/** What the form sends for a cost of 12 when nothing else is typed. */
const line: DeliveryLinePricing = {
  unitCost: 12,
  priceOverride: 18,
  markupPercentage: 50,
  markupFixed: null,
  packQuantityOverride: 8,
  packPriceOverride: 110,
  packMarkupPercentage: null,
  packMarkupFixed: null,
  halfPackQuantityOverride: 4,
  halfPackPriceOverride: 58,
  halfPackMarkupPercentage: null,
  halfPackMarkupFixed: null,
  bundleOverrides: [
    { quantity: 12, price: 160, markupPercentage: null, markupFixed: null },
    { quantity: 20, price: 288, markupPercentage: 20, markupFixed: null },
  ],
  pricingWhenSaved: saved,
};

const receive = (
  typed: Partial<DeliveryLinePricing>,
  now: Partial<PricingSnapshot>,
) => withoutOutdatedPricing({ ...line, ...typed }, { ...saved, ...now });

describe('prices on a delivery that is received later', () => {
  it('applies the line as it is when the product did not change', () => {
    expect(receive({}, {})).toEqual(line);
    const typed = { packQuantityOverride: 24, packPriceOverride: 300 };
    expect(receive(typed, {})).toEqual({ ...line, ...typed });
  });

  it('applies a line saved before the product prices were remembered', () => {
    const old = { ...line, pricingWhenSaved: undefined };
    expect(withoutOutdatedPricing(old, { ...saved, packQuantity: 6 })).toBe(
      old,
    );
  });

  it('leaves out only the sizes that changed on the product', () => {
    const kept = receive({}, { packQuantity: 6, packPrice: '85.00' });
    expect(kept).not.toHaveProperty('packQuantityOverride');
    expect(kept).not.toHaveProperty('packPriceOverride');
    expect(kept).toMatchObject({
      priceOverride: 18,
      halfPackQuantityOverride: 4,
      halfPackPriceOverride: 58,
      bundleOverrides: line.bundleOverrides,
    });
    // A pack that was removed from the product stays removed.
    expect(
      receive({}, { packQuantity: null, packPrice: null }),
    ).not.toHaveProperty('packQuantityOverride');
  });

  it('does not take a price that followed the cost for an edit', () => {
    expect(receive({}, { price: '17.00' })).not.toHaveProperty('priceOverride');
    expect(receive({ priceOverride: 19 }, { price: '17.00' })).toHaveProperty(
      'priceOverride',
      19,
    );
  });

  it('keeps an edited size or price, but not a price for another size', () => {
    const changed = { packQuantity: 6, packPrice: '85.00' };
    expect(
      receive({ packQuantityOverride: 12, packPriceOverride: 170 }, changed),
    ).toMatchObject({ packQuantityOverride: 12, packPriceOverride: 170 });
    expect(receive({ packPriceOverride: 120 }, changed)).not.toHaveProperty(
      'packPriceOverride',
    );
    expect(
      receive({ packPriceOverride: 120 }, { packPrice: '112.00' }),
    ).toMatchObject({ packPriceOverride: 120 });
    expect(
      receive({ packMarkupPercentage: 30 }, { packPrice: '112.00' }),
    ).toMatchObject({ packMarkupPercentage: 30 });
  });

  it('does the same for each bundle', () => {
    const bundles = [
      { ...saved.bundles[0], price: 165 },
      { ...saved.bundles[1], price: 250 },
    ];
    expect(receive({}, { bundles }).bundleOverrides).toEqual([]);
    const typed = [{ ...saved.bundles[0], price: 170 }];
    expect(
      receive({ bundleOverrides: typed }, { bundles }).bundleOverrides,
    ).toEqual(typed);
  });
});
