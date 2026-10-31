import { Duration } from 'effect';

// Calendar dates as `YYYY-MM-DD` strings, in the bank's time zone.

const berlinDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Berlin',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

// The calendar date a lib-fints `Date` stands for. lib-fints builds dates at
// local midnight (MT940), local noon (CAMT) or UTC midnight (balances);
// reading each in Berlin time gives the bank's date, as long as the process
// runs in a zone between UTC and Berlin, as Kontor's container and CI do.
export const bankDate = (date: Date): string => berlinDate.format(date);

export const bankToday = (millis: number): string => bankDate(new Date(millis));

const dayMillis = Duration.toMillis(Duration.days(1));

const isoDateLength = 10;

const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/u;

export const addDays = (isoDate: string, days: number): string =>
  new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * dayMillis)
    .toISOString()
    .slice(0, isoDateLength);

// lib-fints encodes a request date from `toISOString()`, the UTC date, so
// noon UTC keeps the calendar date whatever the process's time zone.
export const toFintsDate = (isoDate: string): Date =>
  new Date(`${isoDate}T12:00:00Z`);

export const isIsoDate = (value: string): boolean => {
  if (!isoDatePattern.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, isoDateLength) === value
  );
};

// The later of two calendar days.
export const laterDay = (left: string, right: string): string =>
  left.localeCompare(right) >= 0 ? left : right;

// The earliest of some calendar days.
export const earliestDay = (
  first: string,
  ...others: ReadonlyArray<string>
): string =>
  others.reduce(
    (earliest, day) => (day.localeCompare(earliest) < 0 ? day : earliest),
    first,
  );
