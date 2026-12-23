import { dailySalesRate } from './sales-rate';

describe('daily sales rate', () => {
  const base = {
    units: 56,
    today: '2026-12-23',
    createdDay: '2026-01-01',
    lastSoldDay: '2026-12-22',
    soldOut: false,
  };

  it('spreads the units over the last 28 whole days', () => {
    expect(dailySalesRate(base)).toBe(2);
  });

  it('leaves out the days a sold-out product could not sell', () => {
    // The window opens on 25 November, so it was on the shelf for 14 days.
    expect(
      dailySalesRate({ ...base, soldOut: true, lastSoldDay: '2026-12-08' }),
    ).toBe(4);
  });

  it('leaves out the days before a new product was added', () => {
    expect(dailySalesRate({ ...base, createdDay: '2026-12-09' })).toBe(4);
  });

  it('never works from less than a week', () => {
    expect(
      dailySalesRate({
        ...base,
        units: 7,
        soldOut: true,
        lastSoldDay: '2026-11-25',
      }),
    ).toBe(1);
    expect(
      dailySalesRate({ ...base, units: 7, createdDay: '2026-12-23' }),
    ).toBe(1);
  });

  it('is zero when more came back than was sold', () => {
    expect(dailySalesRate({ ...base, units: -2 })).toBe(0);
    expect(dailySalesRate({ ...base, units: 0 })).toBe(0);
  });
});
