import { resolvePendingBaseline } from './inventory-variances.service';

describe('variance baseline while the store is open', () => {
  it('starts from the stock on screen when a product is counted again', () => {
    // System 10, counted 8, then 2 sold and the shelf counted again at 6.
    const baseline = resolvePendingBaseline(8, 8);
    expect(8 + (6 - baseline)).toBe(6);
  });

  it('stores the stock on screen for a new count, not the stock at save time', () => {
    expect(resolvePendingBaseline(20, 26)).toBe(20);
  });

  it('uses the live stock only when the screen did not send a baseline', () => {
    expect(resolvePendingBaseline(undefined, 26)).toBe(26);
  });

  it('keeps a negative stock figure as the baseline', () => {
    expect(resolvePendingBaseline(-4, 0)).toBe(-4);
    expect(resolvePendingBaseline(undefined, -4)).toBe(-4);
  });

  it('lifts negative stock to the counted quantity', () => {
    const baseline = resolvePendingBaseline(-4, -4);
    const counted = 6;
    expect(-4 + (counted - baseline)).toBe(6);
  });

  it('applies the original difference after sales and a delivery', () => {
    const baseline = resolvePendingBaseline(20, 20);
    const counted = 18;
    const afterSaleAndDelivery = 20 - 4 + 10;
    expect(afterSaleAndDelivery + (counted - baseline)).toBe(24);
  });
});
