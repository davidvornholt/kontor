import { describe, expect, it } from 'bun:test';
import {
  addDays,
  bankToday,
  earliestDay,
  isIsoDate,
  laterDay,
  toFintsDate,
} from './dates';

describe('calendar days', () => {
  it('adds days across months, years and daylight saving changes', () => {
    expect(addDays('2026-10-24', 2)).toBe('2026-10-26');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-10-31', -85)).toBe('2026-08-07');
  });

  it('checks dates strictly', () => {
    expect(isIsoDate('2026-02-28')).toBe(true);
    expect(isIsoDate('2026-02-30')).toBe(false);
    expect(isIsoDate('2026-2-3')).toBe(false);
    expect(isIsoDate('yesterday')).toBe(false);
  });

  it('takes today in the bank time zone', () => {
    // 23:30 UTC on 30 October is already 31 October in Berlin.
    expect(bankToday(Date.parse('2026-10-30T23:30:00Z'))).toBe('2026-10-31');
    expect(bankToday(Date.parse('2026-07-01T21:59:00Z'))).toBe('2026-07-01');
    expect(bankToday(Date.parse('2026-07-01T22:00:00Z'))).toBe('2026-07-02');
  });

  it('keeps the calendar date of a request', () => {
    expect(toFintsDate('2026-10-31').toISOString().slice(0, 10)).toBe(
      '2026-10-31',
    );
  });

  it('orders days', () => {
    expect(laterDay('2026-01-02', '2025-12-31')).toBe('2026-01-02');
    expect(earliestDay('2026-05-01', '2026-04-30', '2027-01-01')).toBe(
      '2026-04-30',
    );
    expect(earliestDay('2026-05-01')).toBe('2026-05-01');
  });
});
