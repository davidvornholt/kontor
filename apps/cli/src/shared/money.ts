// Amounts are whole cents in bigint from the bank parser to the database and
// back, so no total Kontor reports ever passes through floating point.

const amountPattern =
  /^(?<sign>[+-]?)(?<whole>\d{1,12})(?:[.,](?<fraction>\d{1,2}))?$/u;

const centsPerUnit = 100n;
const centDigits = 2;

export type ParsedAmount = {
  readonly cents: bigint;
  // Whether the text carried an explicit sign; an unsigned amount matches
  // money in and out.
  readonly signed: boolean;
};

// Parses "34.99", "-34,99" or "+12" as typed on a command line.
export const parseAmount = (text: string): ParsedAmount | undefined => {
  const match = amountPattern.exec(text.trim());
  if (match === null) {
    return;
  }
  const { sign = '', whole = '0', fraction = '' } = match.groups ?? {};
  const cents =
    BigInt(whole) * centsPerUnit + BigInt(fraction.padEnd(centDigits, '0'));
  return { cents: sign === '-' ? -cents : cents, signed: sign !== '' };
};

// lib-fints parses amounts into numbers with at most two decimals, which
// rounding brings back to exact cents.
export const centsFromNumber = (value: number): bigint =>
  BigInt(Math.round(value * Number(centsPerUnit)));

export const formatCents = (cents: bigint): string => {
  const negative = cents < 0n;
  const absolute = negative ? -cents : cents;
  const whole = absolute / centsPerUnit;
  const fraction = (absolute % centsPerUnit)
    .toString()
    .padStart(centDigits, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
};
