import { describe, expect, it } from 'vitest';
import { addDays, compareDates, dateInTimeZone, firstDayOfMonth, isIsoDate } from './dates';

describe('dates', () => {
  it('validates ISO dates', () => {
    expect(isIsoDate('2026-02-28')).toBe(true);
    expect(isIsoDate('2026-02-29')).toBe(false);
    expect(isIsoDate('2028-02-29')).toBe(true);
    expect(isIsoDate('2026-13-01')).toBe(false);
    expect(isIsoDate('26-01-01')).toBe(false);
  });

  it('adds days across month and year boundaries', () => {
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
  });

  it('compares', () => {
    expect(compareDates('2026-01-01', '2026-01-02')).toBe(-1);
    expect(compareDates('2026-01-02', '2026-01-02')).toBe(0);
  });

  it('resolves the calendar date in Cairo, not UTC', () => {
    // 2026-03-31 23:30 UTC is already 2026-04-01 in Cairo (UTC+2 or +3)
    const instant = new Date('2026-03-31T23:30:00Z');
    expect(dateInTimeZone(instant, 'UTC')).toBe('2026-03-31');
    expect(dateInTimeZone(instant, 'Africa/Cairo')).toBe('2026-04-01');
  });

  it('builds first day of month', () => {
    expect(firstDayOfMonth(2026, 3)).toBe('2026-03-01');
  });
});
