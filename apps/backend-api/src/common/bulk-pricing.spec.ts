import {
  adjustmentError,
  adjustmentLabel,
  adjustPrice,
  categoryKey,
  formatPricing,
  isLargeIncrease,
  markupPercent,
  priceForMargin,
  productPricing,
  simpleAverageMargin,
  summarizeMargins,
} from '@pos/shared-utils';
import { catalogChangesSince } from '../sync/catalog';

const wire = {
  cost: '11.25',
  price: '15.00',
  packQuantity: 10,
  packPrice: '140.00',
  halfPackQuantity: 5,
  halfPackPrice: '75.00',
};

describe('bulk price adjustments', () => {
  const adjust = (
    product: object,
    type: 'PERCENT' | 'AMOUNT' | 'TARGET_MARGIN' | 'MARKUP',
    value: number,
  ) =>
    productPricing(product).map((entry) => {
      const { outcome, price } = adjustPrice(entry, { type, value });
      return [outcome, price];
    });

  it('raises and lowers by percent and by amount', () => {
    expect(adjust(wire, 'PERCENT', 5)).toEqual([
      ['CHANGE', 15.75],
      ['CHANGE', 147],
      ['CHANGE', 78.75],
    ]);
    expect(adjust(wire, 'PERCENT', -3)[0]).toEqual(['CHANGE', 14.55]);
    expect(adjust(wire, 'AMOUNT', 5)).toEqual([
      ['CHANGE', 20],
      ['CHANGE', 145],
      ['CHANGE', 80],
    ]);
  });

  it('reaches a target margin from the cost of each format', () => {
    // 112.50 / 0.8 = 140.625, and 140.62 would only be 19.997%.
    expect(adjust(wire, 'TARGET_MARGIN', 20)).toEqual([
      ['SAME', 15],
      ['CHANGE', 140.63],
      ['SAME', 75],
    ]);
    expect(priceForMargin(80, 20)).toBe(100);
    expect(priceForMargin(0.07, 30)).toBe(0.1);
  });

  it('sets the price to the cost plus a markup, up or down', () => {
    // Costs are 11.25, 112.50, and 56.25.
    expect(adjust(wire, 'MARKUP', 25)).toEqual([
      ['CHANGE', 14.06],
      ['CHANGE', 140.63],
      ['CHANGE', 70.31],
    ]);
    expect(adjust({ price: 125, cost: 100 }, 'MARKUP', 25)).toEqual([
      ['SAME', 125],
    ]);
    expect(adjust({ price: 5 }, 'MARKUP', 25)).toEqual([['NO_COST', 5]]);
    expect(markupPercent(125, 100)).toBe(25);
    expect(markupPercent(125, null)).toBeNull();
  });

  it('always gives the lowest price that reaches the target', () => {
    for (let cents = 1; cents < 40_000; cents += 37) {
      for (const margin of [0.01, 5, 12.5, 20, 33.33, 60, 95]) {
        const price = Math.round(priceForMargin(cents / 100, margin) * 100);
        const reached = (candidate: number) =>
          (candidate - cents) * 10_000 >=
          candidate * Math.round(margin * 100);
        expect(reached(price)).toBe(true);
        expect(reached(price - 1)).toBe(false);
      }
    }
  });

  it('refuses prices below cost, at zero, or without a cost to aim from', () => {
    expect(adjust({ price: 100, cost: 98 }, 'PERCENT', -3)).toEqual([
      ['BELOW_COST', 97],
    ]);
    expect(adjust({ price: 100, cost: 97 }, 'PERCENT', -3)).toEqual([
      ['CHANGE', 97],
    ]);
    expect(adjust({ price: 5 }, 'AMOUNT', -5)).toEqual([['INVALID', 0]]);
    expect(adjust({ price: 5 }, 'AMOUNT', -2)).toEqual([['CHANGE', 3]]);
    expect(adjust({ price: 5 }, 'TARGET_MARGIN', 20)).toEqual([
      ['NO_COST', 5],
    ]);
    expect(adjust({ price: 0.05 }, 'PERCENT', 5)).toEqual([['SAME', 0.05]]);
  });

  it('checks and names the adjustment', () => {
    for (const [type, value] of [
      ['PERCENT', 0],
      ['PERCENT', -100],
      ['PERCENT', 501],
      ['PERCENT', 1.005],
      ['PERCENT', NaN],
      ['TARGET_MARGIN', -5],
      ['TARGET_MARGIN', 100],
      ['MARKUP', -5],
      ['MARKUP', 501],
    ] as const) {
      expect(adjustmentError({ type, value })).not.toBeNull();
    }
    expect(adjustmentError({ type: 'AMOUNT', value: -2 })).toBeNull();
    expect(adjustmentLabel({ type: 'AMOUNT', value: -2 })).toBe(
      'Decrease by ₱2.00',
    );
    expect(isLargeIncrease(100, 125)).toBe(false);
    expect(isLargeIncrease(100, 125.01)).toBe(true);
  });

  it('groups hand-typed categories', () => {
    expect(categoryKey('  Hard  Ware ')).toBe(categoryKey('hard ware'));
    expect(categoryKey(null)).toBe('');
  });
});

describe('category margins', () => {
  it('counts a product once however many ways it is sold', () => {
    expect(simpleAverageMargin([[10, 20, 30], [40], [null]])).toBe(30);
    expect(simpleAverageMargin([[null]])).toBeNull();
  });

  it('weighs the overall margin by what was sold', () => {
    const entry = (id: string, price: number, cost: number | null) => ({
      product: { id },
      prices: [formatPricing({ price, cost }, 'UNIT')!],
    });
    const summary = summarizeMargins(
      [
        entry('a', 100, 50),
        entry('b', 100, 95),
        entry('c', 100, 110),
        entry('d', 100, null),
      ],
      new Map([
        [
          'a',
          { productId: 'a', revenue: 100, cost: 50, uncostedRevenue: 0 },
        ],
        [
          'b',
          { productId: 'b', revenue: 900, cost: 855, uncostedRevenue: 20 },
        ],
      ]),
      { critical: 5, low: 10, good: 20 },
    );
    expect(summary).toMatchObject({
      productCount: 4,
      noCostCount: 1,
      lowCount: 1,
      negativeCount: 1,
      simpleAverage: 15,
      weightedAverage: 9.5,
      grossProfit: 95,
      revenue: 1000,
      uncostedRevenue: 20,
      lowest: { product: { id: 'c' }, margin: -10 },
      highest: { product: { id: 'a' }, margin: 50 },
    });
  });
});

it('downloads changes that were being saved during the last download', () => {
  expect(catalogChangesSince('2026-01-01T00:01:00.000Z')).toEqual(
    new Date('2026-01-01T00:00:00.000Z'),
  );
  expect(catalogChangesSince(undefined)).toBeNull();
});
