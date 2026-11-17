import type { ParsedAmount } from './money';

// What a search over the archived bookings can ask for. Each front end
// checks its own input and builds one of these.

export type Direction = 'in' | 'out';

export type TransactionFilter = {
  readonly account: string | undefined;
  readonly from: string | undefined;
  readonly to: string | undefined;
  readonly text: string | undefined;
  readonly counterparty: string | undefined;
  readonly amount: ParsedAmount | undefined;
  // Bounds on the amount's absolute value, in cents.
  readonly minAmount: bigint | undefined;
  readonly maxAmount: bigint | undefined;
  readonly direction: Direction | undefined;
};

export const normalizeIban = (iban: string): string =>
  iban.replaceAll(/\s/gu, '').toUpperCase();
