import { allocateDeduction, splitSaleQuantity } from './sale-stock';

describe('sale stock', () => {
  it.each([
    [10, 3, 3, 0],
    [0, 3, 0, 3],
    [2, 5, 2, 3],
    [5, 5, 5, 0],
    [-4, 2, 0, 2],
  ])('stock %i, sold %i', (stock, quantity, deducted, shortage) => {
    expect(splitSaleQuantity(stock, quantity)).toMatchObject({
      deducted,
      shortage,
    });
  });

  it('fills lines in order and never takes more than was deducted', () => {
    expect(allocateDeduction([3, 3, 1], 4)).toEqual([3, 1, 0]);
    expect(allocateDeduction([2, 1], 3)).toEqual([2, 1]);
  });
});
