import {
  calculatePriceBreakdown,
  calculateSoldItemCount,
  catalogPricingIssues,
  changeBundle,
  changeExternalUnitCost,
  deliveryPriceOverrides,
  EMPTY_BUNDLE,
  KEEP_SAVED_PRICES,
  pricingProblem,
  productPricing,
  soldPacksLabel,
  tierPricingFromProduct,
  tierPricingPayload,
  withPieceSurcharge,
} from '@pos/shared-utils';
import type { ProductBundle } from '@pos/shared-types';
import { priceDifferences } from './price-history';

const product = {
  cost: 7,
  price: 10,
  packPrice: 108,
  packQuantity: 12,
  halfPackPrice: 57,
  halfPackQuantity: 6,
  bundles: [{ quantity: 8, price: 74 }] as ProductBundle[],
};

const sell = (quantity: number, bundles = product.bundles) => {
  const breakdown = calculatePriceBreakdown(
    quantity,
    product.price,
    product.packPrice,
    product.packQuantity,
    product.halfPackPrice,
    product.halfPackQuantity,
    bundles,
  );
  const label = soldPacksLabel({
    ...product,
    piecePrice: product.price,
    bundles,
    quantity,
  });
  return [breakdown.total, label];
};

describe('bundle prices', () => {
  it('uses the price of a bundle for that many pieces', () => {
    expect(sell(8)).toEqual([74, '1 × By 8']);
    expect(sell(9)).toEqual([84, '1 × By 8 + 1 pc']);
    expect(sell(16)).toEqual([148, '2 × By 8']);
    expect(sell(20)).toEqual([182, '1 pack + 1 × By 8']);
  });

  it('never charges more than another way to make up the quantity', () => {
    // A bundle of 8 and a half-pack of 6 would be 131.
    expect(sell(14)).toEqual([128, '1 pack + 2 pcs']);
    // Two bundles of 8 cost 148, a pack and 4 pieces only 140.
    const cheaperPack = calculatePriceBreakdown(
      16,
      10,
      100,
      12,
      undefined,
      undefined,
      product.bundles,
    );
    expect(cheaperPack).toMatchObject({ total: 140, packs: 1, units: 4 });
  });

  it('matches a full search for every quantity', () => {
    const bundles = [
      { quantity: 4, price: 37.5 },
      { quantity: 7, price: 63.25 },
      { quantity: 20, price: 181 },
    ];
    const sizes = [
      { quantity: 1, price: 10 },
      { quantity: 12, price: 108 },
      { quantity: 6, price: 57 },
      ...bundles,
    ];
    const lowest = [0];
    for (let pieces = 1; pieces <= 600; pieces++) {
      lowest[pieces] = Math.min(
        ...sizes
          .filter(({ quantity }) => quantity <= pieces)
          .map(
            ({ quantity, price }) =>
              lowest[pieces - quantity] + Math.round(price * 100),
          ),
      );
      expect(Math.round(Number(sell(pieces, bundles)[0]) * 100)).toBe(
        lowest[pieces],
      );
    }
  });

  it('leaves products without bundles as they were', () => {
    expect(sell(16, [])).toEqual([148, '1 pack + 4 pcs']);
    expect(sell(20, [])).toEqual([185, '1 pack + 1 half-pack + 2 pcs']);
    // A pack priced above its pieces still sells as a pack.
    expect(calculatePriceBreakdown(12, 10, 130, 12).total).toBe(130);
  });

  it('counts a bundle as one item and adds fees per piece', () => {
    const line = { ...product, piecePrice: product.price };
    expect(calculateSoldItemCount({ ...line, quantity: 9 })).toBe(2);
    expect(withPieceSurcharge(product, 0.5).bundles).toEqual([
      { quantity: 8, price: 78 },
    ]);
  });
});

describe('bundles on a form', () => {
  const fields = tierPricingFromProduct(product);
  const withBundle = (bundle: object) => ({
    ...fields,
    bundles: [{ ...EMPTY_BUNDLE, ...bundle }],
  });

  it('works out the price from the cost and the markup, or keeps a typed one', () => {
    let form = { ...fields, bundles: [EMPTY_BUNDLE] };
    form = changeBundle(form, 0, { quantity: '8' }, 7);
    expect(form.bundles[0].price).toBe('56.00');
    form = changeBundle(form, 0, { markupPercentage: '25' }, 7);
    expect(form.bundles[0].price).toBe('70.00');
    form = changeBundle(form, 0, { price: '74' }, 7);
    expect(form.bundles[0].price).toBe('74');
  });

  it('follows the cost only with a markup', () => {
    const next = (bundles: ProductBundle[]) =>
      changeExternalUnitCost(
        tierPricingFromProduct({ ...product, bundles }),
        KEEP_SAVED_PRICES,
        8,
      ).fields.bundles.map(({ price }) => price);
    expect(
      next([
        { quantity: 8, price: 70, markupPercentage: 25 },
        { quantity: 9, price: 99 },
      ]),
    ).toEqual(['80.00', '99']);
  });

  it('explains what has to be corrected', () => {
    const problem = (bundle: object) => pricingProblem(withBundle(bundle));
    expect(problem({})).toBeNull();
    expect(problem({ quantity: '8', price: '56' })).toBeNull();
    expect(problem({ quantity: '8', price: '55.99' })).toMatch(
      /below the cost/,
    );
    expect(problem({ quantity: '8' })).toBe('Enter a price for By 8.');
    expect(problem({ price: '50' })).toMatch(/how many pieces/);
    expect(problem({ quantity: '1', price: '50' })).toMatch(/how many pieces/);
    expect(problem({ quantity: '8.5', price: '90' })).toMatch(
      /how many pieces/,
    );
    expect(problem({ quantity: '12', price: '108' })).toMatch(
      /already the pack/,
    );
    expect(problem({ quantity: '6', price: '57' })).toMatch(/the half-pack/);
    const row = { ...EMPTY_BUNDLE, quantity: '8', price: '74' };
    expect(pricingProblem({ ...fields, bundles: [row, row] })).toBe(
      'By 8 is listed twice.',
    );
  });

  it('saves the filled-in bundles, smallest first', () => {
    const form = {
      ...fields,
      bundles: [
        { ...EMPTY_BUNDLE, quantity: '20', price: '180' },
        EMPTY_BUNDLE,
        ...fields.bundles,
      ],
    };
    const saved = [
      { quantity: 8, price: 74, markupPercentage: null, markupFixed: null },
      { quantity: 20, price: 180, markupPercentage: null, markupFixed: null },
    ];
    expect(tierPricingPayload(form).bundles).toEqual(saved);
    expect(deliveryPriceOverrides(form).bundleOverrides).toEqual(saved);
    expect(
      deliveryPriceOverrides({ ...fields, bundles: [] }),
    ).not.toHaveProperty('bundleOverrides');
  });
});

describe('bundle margins', () => {
  it('lists each bundle after the other prices', () => {
    expect(productPricing(product).at(-1)).toMatchObject({
      format: 'BY_8',
      quantity: 8,
      price: 74,
      cost: 56,
    });
    expect(catalogPricingIssues({ ...product, cost: 9.25 })).toEqual([
      expect.objectContaining({ label: 'Pack' }),
    ]);
    expect(
      catalogPricingIssues({ ...product, cost: 9.5, packQuantity: null }),
    ).toEqual([expect.objectContaining({ label: 'By 8', cost: 76 })]);
  });

  it('records a bundle that was added, repriced, or removed', () => {
    const change = (from: ProductBundle[], to: ProductBundle[]) =>
      priceDifferences(
        { ...product, bundles: from },
        { ...product, bundles: to },
      );
    const by8 = (price: number) => [{ quantity: 8, price }];
    expect(change([], by8(74))).toMatchObject([
      { format: 'BY_8', previousPrice: null, newPrice: 74, newQuantity: 8 },
    ]);
    expect(change(by8(74), by8(76))).toMatchObject([
      { previousPrice: 74, newPrice: 76 },
    ]);
    expect(change(by8(74), [])).toMatchObject([{ newPrice: null }]);
    expect(change(by8(74), by8(74))).toEqual([]);
  });
});
