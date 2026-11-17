import { isIsoDate } from '@kontor/archive/dates';
import { normalizeIban, type TransactionFilter } from '@kontor/archive/filter';
import { parseAmount } from '@kontor/archive/money';

// The booking search as the page's form sends it, in the query string, so a
// search can be bookmarked and the back button works. Values the form
// cannot have sent are named in `problems` and leave the filter untouched.

export type SearchParams = Readonly<
  Record<string, string | ReadonlyArray<string> | undefined>
>;

export type BookingSearch = {
  // What the form shows again, as typed.
  readonly values: {
    readonly text: string;
    readonly account: string;
    readonly from: string;
    readonly to: string;
    readonly amount: string;
    readonly direction: string;
  };
  readonly filter: TransactionFilter;
  readonly problems: ReadonlyArray<string>;
  // Whether any field was filled in.
  readonly active: boolean;
};

const single = (params: SearchParams, name: string): string => {
  const value = params[name];
  return (typeof value === 'string' ? value : (value?.[0] ?? '')).trim();
};

const orUndefined = (value: string): string | undefined =>
  value === '' ? undefined : value;

export const parseBookingSearch = (params: SearchParams): BookingSearch => {
  const values = {
    text: single(params, 'text'),
    account: single(params, 'account'),
    from: single(params, 'from'),
    to: single(params, 'to'),
    amount: single(params, 'amount'),
    direction: single(params, 'direction'),
  };
  const problems: Array<string> = [];
  const date = (label: string, value: string) => {
    if (value !== '' && !isIsoDate(value)) {
      problems.push(`${label} must be a date like 2026-10-31.`);
      return;
    }
    return orUndefined(value);
  };
  const amount = values.amount === '' ? undefined : parseAmount(values.amount);
  if (values.amount !== '' && amount === undefined) {
    problems.push('Amount must be a sum like 34.99 or -34.99.');
  }
  const direction =
    values.direction === 'in' || values.direction === 'out'
      ? values.direction
      : undefined;
  if (values.direction !== '' && direction === undefined) {
    problems.push('Direction must be money in or money out.');
  }
  const from = date('From', values.from);
  const to = date('To', values.to);
  if (from !== undefined && to !== undefined && from > to) {
    problems.push('From must not be after To.');
  }
  return {
    values,
    filter: {
      account:
        values.account === '' ? undefined : normalizeIban(values.account),
      from,
      to,
      text: orUndefined(values.text),
      counterparty: undefined,
      amount,
      minAmount: undefined,
      maxAmount: undefined,
      direction,
    },
    problems,
    active: Object.values(values).some((value) => value !== ''),
  };
};

export const emptyFilter: TransactionFilter = parseBookingSearch({}).filter;
