import { dayDate, dayNumber } from './financials.range';
import { buildSeries, type DayActivity } from './financials.series';

function activity(
  from: string,
  days: number,
  revenue: (offset: number) => number,
): Map<string, DayActivity> {
  return new Map(
    Array.from({ length: days }, (_, offset) => [
      dayDate(dayNumber(from) + offset),
      {
        revenue: revenue(offset),
        orders: 10,
        cogs: revenue(offset) / 2,
        purchases: 0,
        expenses: 0,
      },
    ]),
  );
}

describe('report series', () => {
  it('evens out the weekend with a 7-day average', () => {
    // 100 on weekdays and 450 at the weekend: 200 a day over a week.
    const { bucket, points } = buildSeries({
      start: '2026-11-30',
      days: 14,
      today: '2026-12-23',
      firstSaleDay: '2026-10-05',
      activity: activity('2026-10-05', 70, (day) => (day % 7 > 4 ? 450 : 100)),
    });
    expect(bucket).toBe('day');
    expect(points).toHaveLength(14);
    expect(points[0]).toMatchObject({ from: '2026-11-30', revenue: 100 });
    expect(points[5]).toMatchObject({ from: '2026-12-05', revenue: 450 });
    for (const point of points) {
      expect(point.average).toEqual({
        revenue: 200,
        grossProfit: 100,
        orders: 10,
      });
      expect(point.previousAverage?.revenue).toBe(200);
      expect(point.partial).toBe(false);
    }
  });

  it('leaves today out of the average, because it is not over', () => {
    const { points } = buildSeries({
      start: '2026-12-17',
      days: 7,
      today: '2026-12-23',
      firstSaleDay: '2026-01-01',
      activity: activity('2026-12-01', 23, (day) => (day === 22 ? 5 : 100)),
    });
    const [yesterday, today] = points.slice(-2);
    expect(yesterday).toMatchObject({
      partial: false,
      average: { revenue: 100 },
    });
    expect(today).toMatchObject({ partial: true, revenue: 5, average: null });
    expect(today.previousAverage?.revenue).toBe(100);
  });

  it('has no average until the shop has sold for a week', () => {
    const { points } = buildSeries({
      start: '2026-12-01',
      days: 10,
      today: '2026-12-23',
      firstSaleDay: '2026-12-01',
      activity: activity('2026-12-01', 10, () => 100),
    });
    expect(points.map((point) => point.average?.revenue ?? null)).toEqual([
      ...Array<null>(6).fill(null),
      100,
      100,
      100,
      100,
    ]);
    expect(points.every((point) => point.previousAverage === null)).toBe(true);
  });

  it('counts a day without sales as a day', () => {
    const { points } = buildSeries({
      start: '2026-12-08',
      days: 1,
      today: '2026-12-23',
      firstSaleDay: '2026-11-01',
      activity: activity('2026-12-08', 1, () => 700),
    });
    expect(points[0].average).toEqual({
      revenue: 100,
      grossProfit: 50,
      orders: 1.4,
    });
  });

  it('draws a long period by week with a 4-week average', () => {
    const { bucket, averageDays, points } = buildSeries({
      start: '2026-08-01',
      days: 100,
      today: '2026-12-23',
      firstSaleDay: '2026-01-01',
      activity: activity('2026-06-01', 200, () => 100),
    });
    expect({ bucket, averageDays }).toEqual({
      bucket: 'week',
      averageDays: 28,
    });
    // 100 days: two left over, then 14 full weeks ending on the last day.
    expect(points).toHaveLength(15);
    expect(points[0]).toMatchObject({
      from: '2026-08-01',
      to: '2026-08-02',
      revenue: 200,
      partial: true,
      average: { revenue: 700 },
    });
    expect(points[14]).toMatchObject({
      from: '2026-11-02',
      to: '2026-11-08',
      revenue: 700,
      partial: false,
      average: { revenue: 700, grossProfit: 350, orders: 70 },
    });
    expect(points.reduce((sum, point) => sum + point.revenue, 0)).toBe(10000);
  });

  it('has no average for a shop with no sales', () => {
    const { points } = buildSeries({
      start: '2026-12-01',
      days: 2,
      today: '2026-12-23',
      firstSaleDay: null,
      activity: new Map(),
    });
    expect(points).toHaveLength(2);
    expect(points[1]).toMatchObject({ revenue: 0, average: null });
  });
});
