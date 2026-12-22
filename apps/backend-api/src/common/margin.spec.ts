import {
  applyMarkup,
  formatPricing,
  grossMargin,
  marginLevel,
  markupForPrice,
  productPricing,
} from '@pos/shared-utils';
import { priceDifferences } from './price-history';

describe('gross margins', () => {
  it('divides profit by the price, not by the cost', () => {
    // ₱80 sold at ₱100 is a 25% markup and a 20% margin.
    expect(grossMargin(100, 80)).toBe(20);
    expect(grossMargin(80, 100)).toBe(-25);
  });

  it('works out each format from its own pieces and price', () => {
    const wire = {
      cost: '11.25',
      price: '15.00',
      packQuantity: 10,
      packPrice: '140.00',
      halfPackQuantity: 5,
      halfPackPrice: '75.00',
    };
    expect(productPricing(wire)).toEqual([
      expect.objectContaining({ format: 'UNIT', cost: 11.25, margin: 25 }),
      expect.objectContaining({ format: 'PACK', cost: 112.5, margin: 19.64 }),
      expect.objectContaining({ format: 'HALF_PACK', cost: 56.25, margin: 25 }),
    ]);
  });

  it('skips formats a product is not sold in', () => {
    expect(
      productPricing({ cost: 5, price: 6, packQuantity: 12 }).map(
        (entry) => entry.format,
      ),
    ).toEqual(['UNIT']);
    expect(formatPricing({ cost: 5, packPrice: 60 }, 'PACK')).toBeNull();
  });

  it('shows no margin without a cost instead of 100%', () => {
    const [unit] = productPricing({ cost: null, price: 10 });
    expect(unit).toMatchObject({ cost: null, profit: null, margin: null });
    expect(marginLevel(unit.margin)).toBe('NO_COST');
  });

  it('puts the limits in the higher level', () => {
    const levels = [-0.01, 0, 4.99, 5, 9.99, 10, 19.99, 20].map((margin) =>
      marginLevel(margin),
    );
    expect(levels).toEqual([
      'NEGATIVE',
      'CRITICAL',
      'CRITICAL',
      'LOW',
      'LOW',
      'ACCEPTABLE',
      'ACCEPTABLE',
      'GOOD',
    ]);
    expect(marginLevel(20, { critical: 10, low: 25, good: 30 })).toBe('LOW');
  });
});

describe('markup saved with a typed price', () => {
  it('keeps a percent a percent and an amount an amount', () => {
    expect(markupForPrice(120, 100, { markupPercentage: '10.00' })).toEqual({
      markupPercentage: 20,
      markupFixed: null,
    });
    expect(markupForPrice(120, 100, { markupFixed: '5.00' })).toEqual({
      markupPercentage: null,
      markupFixed: 20,
    });
  });

  it('gives the typed price back when a delivery recalculates it', () => {
    for (const [price, cost, current] of [
      [17, 12.75, { markupPercentage: 15 }],
      [153.35, 131.4, { markupPercentage: 10, markupFixed: 2 }],
      [44, 40, { markupFixed: 3.86 }],
      [5000, 1, { markupPercentage: 50 }],
    ] as const) {
      const next = markupForPrice(price, cost, current);
      const again = applyMarkup(cost, next.markupPercentage, next.markupFixed);
      // Percents are stored to two decimals.
      expect(Math.abs(again - price)).toBeLessThanOrEqual(
        cost * 0.00005 + 0.005,
      );
    }
  });

  it('adds none to a price that had none', () => {
    expect(markupForPrice(120, 100, {})).toEqual({
      markupPercentage: null,
      markupFixed: null,
    });
  });
});

describe('price differences', () => {
  const before = { cost: 10, price: 12, packQuantity: 10, packPrice: 110 };

  it('lists only the prices that changed, with their cost then and now', () => {
    expect(
      priceDifferences(before, {
        ...before,
        cost: '11.00',
        packPrice: '125.00',
      }),
    ).toEqual([
      {
        format: 'PACK',
        previousQuantity: 10,
        newQuantity: 10,
        previousPrice: 110,
        newPrice: 125,
        previousCost: 100,
        newCost: 110,
      },
    ]);
  });

  it('records a format that was added or removed', () => {
    const [removed] = priceDifferences(before, { cost: 10, price: 12 });
    expect(removed).toMatchObject({ previousPrice: 110, newPrice: null });
  });
});
