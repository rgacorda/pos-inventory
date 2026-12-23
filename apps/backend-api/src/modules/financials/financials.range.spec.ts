import { BadRequestException } from '@nestjs/common';
import {
  businessCalendarDay,
  parseRange,
  reportWindow,
  zonedTimeToUtc,
} from './financials.range';

const MANILA = 'Asia/Manila';

describe('financials date range', () => {
  it('places a Manila wall-clock time on the matching UTC instant', () => {
    const start = zonedTimeToUtc(2026, 11, 1, 0, 0, 0, 0, MANILA);
    expect(start.toISOString()).toBe('2026-10-31T16:00:00.000Z');

    const end = zonedTimeToUtc(2026, 11, 30, 23, 59, 59, 999, MANILA);
    expect(end.toISOString()).toBe('2026-11-30T15:59:59.999Z');
  });

  it('keeps the full Manila calendar day, including the evening', () => {
    // 9:28 PM on 14 Nov 2026 in Manila.
    const evening = new Date('2026-11-14T13:28:00.000Z');
    expect(businessCalendarDay(evening, 0, MANILA)).toEqual({
      date: '2026-11-14',
      start: '2026-11-14 00:00:00',
      end: '2026-11-15 00:00:00',
    });
    expect(businessCalendarDay(evening, -1, MANILA)).toEqual({
      date: '2026-11-13',
      start: '2026-11-13 00:00:00',
      end: '2026-11-14 00:00:00',
    });

    // 12:30 AM on 15 Nov in Manila is still 14 Nov in UTC.
    const afterMidnight = new Date('2026-11-14T16:30:00.000Z');
    expect(businessCalendarDay(afterMidnight, 0, MANILA).date).toBe(
      '2026-11-15',
    );

    const firstOfMonth = new Date('2026-11-01T13:00:00.000Z');
    expect(businessCalendarDay(firstOfMonth, -1, MANILA).date).toBe(
      '2026-10-31',
    );
  });

  it('includes the whole selected day when the end instant is Manila midnight', () => {
    // A date picker in Manila sets 30 Nov 00:00, which serializes to the previous UTC evening.
    const range = parseRange(
      '2026-10-31T16:00:00.000Z',
      '2026-11-29T16:00:00.000Z',
      MANILA,
    );

    expect(range.startDate).toBe('2026-10-31T16:00:00.000Z');
    expect(range.endDate).toBe('2026-11-30T15:59:59.999Z');
  });

  it('leaves an explicit end-of-day instant unchanged', () => {
    const range = parseRange(
      '2026-10-31T16:00:00.000Z',
      '2026-11-30T15:59:59.999Z',
      MANILA,
    );

    expect(range.endDate).toBe('2026-11-30T15:59:59.999Z');
  });

  it('treats a date-only end as the end of that Manila day', () => {
    const range = parseRange('2026-11-01', '2026-11-30', MANILA);
    expect(range.startDate).toBe('2026-10-31T16:00:00.000Z');
    expect(range.endDate).toBe('2026-11-30T15:59:59.999Z');
  });

  it('rejects an end date before the start date', () => {
    expect(() => parseRange('2026-11-30', '2026-11-01', MANILA)).toThrow(
      BadRequestException,
    );
  });

  it('compares a finished period with the same number of days before it', () => {
    const window = reportWindow(
      parseRange('2026-11-01', '2026-11-30', MANILA),
      new Date('2026-12-23T04:00:00.000Z'),
      MANILA,
    );
    expect(window.days).toBe(30);
    expect(window.end.toISOString()).toBe('2026-11-30T15:59:59.999Z');
    // 2 October 00:00 to 31 October 23:59 in Manila.
    expect(window.previousStart.toISOString()).toBe('2026-10-01T16:00:00.000Z');
    expect(window.previousEnd.toISOString()).toBe('2026-10-31T15:59:59.999Z');
  });

  it('stops a running period now, and the one before it at the same time of day', () => {
    // Noon on 23 December in Manila.
    const now = new Date('2026-12-23T04:00:00.000Z');
    const window = reportWindow(
      parseRange('2026-12-17', '2026-12-23', MANILA),
      now,
      MANILA,
    );
    expect(window.days).toBe(7);
    expect(window.end).toEqual(now);
    expect(window.previousStart.toISOString()).toBe('2026-12-09T16:00:00.000Z');
    expect(window.previousEnd.toISOString()).toBe('2026-12-16T04:00:00.000Z');
  });

  it('counts days across a clock change', () => {
    const window = reportWindow(
      parseRange('2026-03-08', '2026-03-14', 'America/New_York'),
      new Date('2026-12-23T04:00:00.000Z'),
      'America/New_York',
    );
    expect(window.days).toBe(7);
    // Midnight on 1 March, before the clocks went forward.
    expect(window.previousStart.toISOString()).toBe('2026-03-01T05:00:00.000Z');
  });

  it('rejects a missing or unparseable date', () => {
    expect(() => parseRange(undefined, '2026-11-30', MANILA)).toThrow(
      BadRequestException,
    );
    expect(() => parseRange('2026-11-01', 'yesterday', MANILA)).toThrow(
      BadRequestException,
    );
    expect(() => parseRange('2026-02-31', '2026-03-01', MANILA)).toThrow(
      BadRequestException,
    );
  });
});
