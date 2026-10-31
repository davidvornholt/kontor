import { Effect } from 'effect';
import { UsageError } from '../../shared/command-line';
import { isIsoDate } from '../../shared/dates';
import { type ParsedAmount, parseAmount } from '../../shared/money';

// The filters `transactions` and `totals` share, checked before any query
// runs so a mistyped value is a usage error, not an empty result.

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

export type RawFilter = {
  readonly account: string | undefined;
  readonly from: string | undefined;
  readonly to: string | undefined;
  readonly text: string | undefined;
  readonly counterparty: string | undefined;
  readonly amount: string | undefined;
  readonly minAmount: string | undefined;
  readonly maxAmount: string | undefined;
  readonly direction: string | undefined;
};

export const normalizeIban = (iban: string): string =>
  iban.replaceAll(/\s/gu, '').toUpperCase();

const nonEmpty = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
};

export const parseFilter = (
  raw: RawFilter,
): Effect.Effect<TransactionFilter, UsageError> => {
  const problems: Array<string> = [];
  const date = (option: string, value: string | undefined) => {
    if (value !== undefined && !isIsoDate(value)) {
      problems.push(`${option} must be a date like 2026-10-31, not "${value}"`);
    }
    return value;
  };
  const amount = (option: string, value: string | undefined) => {
    if (value === undefined) {
      return;
    }
    const parsed = parseAmount(value);
    if (parsed === undefined) {
      problems.push(`${option} must be an amount like 34.99, not "${value}"`);
    }
    return parsed;
  };
  const bound = (option: string, value: string | undefined) => {
    const parsed = amount(option, value);
    if (parsed?.signed === true) {
      problems.push(`${option} takes an amount without a sign`);
    }
    return parsed?.cents;
  };
  const direction = nonEmpty(raw.direction);
  if (direction !== undefined && direction !== 'in' && direction !== 'out') {
    problems.push(`--direction must be in or out, not "${direction}"`);
  }
  const filter: TransactionFilter = {
    account: raw.account === undefined ? undefined : normalizeIban(raw.account),
    from: date('--from', raw.from),
    to: date('--to', raw.to),
    text: nonEmpty(raw.text),
    counterparty: nonEmpty(raw.counterparty),
    amount: amount('--amount', raw.amount),
    minAmount: bound('--min-amount', raw.minAmount),
    maxAmount: bound('--max-amount', raw.maxAmount),
    direction:
      direction === 'in' || direction === 'out' ? direction : undefined,
  };
  if (
    filter.from !== undefined &&
    filter.to !== undefined &&
    filter.from > filter.to
  ) {
    problems.push('--from must not be after --to');
  }
  return problems.length === 0
    ? Effect.succeed(filter)
    : Effect.fail(new UsageError({ message: problems.join('; ') }));
};
