import { dayDate, dayNumber } from './financials.range';

export interface DayActivity {
  revenue: number;
  orders: number;
  cogs: number;
  purchases: number;
  expenses: number;
}

/** Per day on a daily chart, per week on a weekly one. */
export interface SeriesAverage {
  revenue: number;
  grossProfit: number;
  orders: number;
}

export interface SeriesPoint extends DayActivity {
  /** First and last calendar day, YYYY-MM-DD. */
  from: string;
  to: string;
  grossProfit: number;
  /** Today, or a week cut short by the start of the period or by today. */
  partial: boolean;
  average: SeriesAverage | null;
  /** The average at the same point of the period before. */
  previousAverage: SeriesAverage | null;
}

export interface Series {
  bucket: 'day' | 'week';
  averageDays: number;
  points: SeriesPoint[];
}

/** Longer periods are drawn by week, or the bars become too thin to read. */
export const MAX_DAILY_POINTS = 92;

/** Days of history needed before the period to start its first average. */
export const AVERAGE_LOOKBACK_DAYS = 28;

const NO_ACTIVITY: DayActivity = {
  revenue: 0,
  orders: 0,
  cogs: 0,
  purchases: 0,
  expenses: 0,
};

/**
 * One point per day or week, with a trailing average.
 *
 * Grocery sales follow the day of the week, so an average must cover whole
 * weeks: 7 days for daily points, and 28 for weekly ones. Otherwise the line
 * moves with the weekend instead of with the business. Today is never averaged,
 * because it is not over. There is no average until the shop has been selling
 * for that long, since days before the first sale are not slow days.
 */
export function buildSeries({
  start,
  days,
  today,
  firstSaleDay,
  activity,
}: {
  /** First calendar day of the period. */
  start: string;
  days: number;
  today: string;
  firstSaleDay: string | null;
  activity: Map<string, DayActivity>;
}): Series {
  const weekly = days > MAX_DAILY_POINTS;
  const size = weekly ? 7 : 1;
  const averageDays = weekly ? 28 : 7;
  const first = dayNumber(start);
  const last = first + days - 1;
  const now = dayNumber(today);
  const opened = firstSaleDay ? dayNumber(firstSaleDay) : Infinity;

  const total = (from: number, to: number): DayActivity => {
    const sum = { ...NO_ACTIVITY };
    for (let day = from; day <= to; day += 1) {
      const row = activity.get(dayDate(day));
      if (!row) continue;
      sum.revenue += row.revenue;
      sum.orders += row.orders;
      sum.cogs += row.cogs;
      sum.purchases += row.purchases;
      sum.expenses += row.expenses;
    }
    return sum;
  };

  const averageAt = (day: number): SeriesAverage | null => {
    if (!weekly && day >= now) return null;
    const to = Math.min(day, now - 1);
    const from = to - averageDays + 1;
    if (from < opened) return null;
    const sum = total(from, to);
    const share = size / averageDays;
    return {
      revenue: money(sum.revenue * share),
      grossProfit: money((sum.revenue - sum.cogs) * share),
      orders: Math.round(sum.orders * share * 10) / 10,
    };
  };

  const points: SeriesPoint[] = [];
  // Weeks are counted back from the end, so the latest one is complete.
  for (let to = last; to >= first; to -= size) {
    const from = Math.max(first, to - size + 1);
    const sum = total(from, to);
    points.unshift({
      from: dayDate(from),
      to: dayDate(to),
      revenue: money(sum.revenue),
      orders: sum.orders,
      cogs: money(sum.cogs),
      purchases: money(sum.purchases),
      expenses: money(sum.expenses),
      grossProfit: money(sum.revenue - sum.cogs),
      partial: to >= now || to - from + 1 < size,
      average: averageAt(to),
      previousAverage: averageAt(to - days),
    });
  }
  return { bucket: weekly ? 'week' : 'day', averageDays, points };
}

function money(amount: number): number {
  return Math.round(amount * 100) / 100;
}
