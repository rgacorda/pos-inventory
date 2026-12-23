import { dayNumber } from './financials.range';

/** Whole days of sales used to work out how fast a product sells. */
export const RATE_DAYS = 28;

/** Fewer days than this say too little about a normal week. */
const MIN_DAYS = 7;

/**
 * Units a product sells on a day it is available, over the last 28 whole days.
 *
 * A product that sold out stopped selling because the shelf was empty, so the
 * days after its last sale are left out. The same goes for the days before a
 * new product was added. Counting them would make it look slow and leave the
 * next order too small.
 */
export function dailySalesRate({
  units,
  today,
  createdDay,
  lastSoldDay,
  soldOut,
}: {
  /** Units sold in the last 28 whole days, less the units returned. */
  units: number;
  today: string;
  createdDay: string | null;
  lastSoldDay: string | null;
  soldOut: boolean;
}): number {
  if (!(units > 0)) return 0;
  const yesterday = dayNumber(today) - 1;
  const windowStart = yesterday - RATE_DAYS + 1;
  const from = createdDay
    ? Math.max(windowStart, dayNumber(createdDay))
    : windowStart;
  const to =
    soldOut && lastSoldDay
      ? Math.min(yesterday, dayNumber(lastSoldDay))
      : yesterday;
  const days = Math.min(RATE_DAYS, Math.max(MIN_DAYS, to - from + 1));
  return Math.round((units / days) * 100) / 100;
}
