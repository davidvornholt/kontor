import { addDays } from '@kontor/archive/dates';
import { camtFormat } from './bank-parameters';
import {
  camtDocument,
  mt940Document,
  type SimulatedAccount,
  type SimulatedTransaction,
} from './statements';
import {
  type Answer,
  type ResponseSegment,
  segment,
  segmentAnswers,
} from './wire';

// Business orders: balances (HKSAL) and statements (HKCAZ, HKKAZ), each
// answered from the simulated accounts. Statements come in pages of
// `pageSize` bookings; every page but the last carries a 3040 answer with a
// continuation mark, as a Sparkasse does for long date ranges.

// How the bank answers a statement order that carries a continuation mark:
// with the next page, with a refusal, with the same mark again, as a bank
// stuck on one page would, or with a request for approval before the next
// page, once per dialog.
export type ContinuationAnswer =
  | 'next-page'
  | 'refusal'
  | 'same-mark'
  | 'approval';

// Statements of this format arrive in a shape lib-fints cannot parse.
export type BrokenStatements = 'none' | 'camt' | 'mt940';

export type OrderContext = {
  readonly bankCode: string;
  readonly today: string;
  readonly pageSize: number;
  readonly continuations: ContinuationAnswer;
  readonly brokenStatements: BrokenStatements;
  readonly accounts: ReadonlyArray<SimulatedAccount>;
};

export type OrderResult = {
  readonly answers: ReadonlyArray<Answer>;
  readonly segments: ReadonlyArray<ResponseSegment>;
};

const done: Answer = { code: 20, text: 'Der Auftrag wurde ausgeführt.' };

const rejected = (text: string): OrderResult => ({
  answers: [{ code: 9010, text }],
  segments: [],
});

const isoDate = (value: unknown): string | undefined =>
  value instanceof Date ? value.toISOString().slice(0, 10) : undefined;

// The account an order names, by IBAN (international account group) or by
// account number (national, older segment versions).
const findAccount = (
  context: OrderContext,
  account: unknown,
): SimulatedAccount | undefined => {
  if (typeof account !== 'object' || account === null) {
    return undefined;
  }
  const { iban, accountNumber } = account as {
    readonly iban?: string;
    readonly accountNumber?: string;
  };
  return context.accounts.find(
    (candidate) =>
      (iban !== undefined && candidate.iban === iban) ||
      (iban === undefined && candidate.accountNumber === accountNumber),
  );
};

const money = (cents: number) => ({ value: cents / 100, currency: 'EUR' });

export const balanceOrder = (
  context: OrderContext,
  request: { readonly account?: unknown },
): OrderResult => {
  const account = findAccount(context, request.account);
  if (account === undefined) {
    return rejected('Konto nicht gefunden.');
  }
  const limit = account.creditLimitCents ?? 0;
  return {
    answers: [done],
    segments: [
      segment('HISAL', 7, {
        account: { iban: account.iban, bic: account.bic },
        product: account.product,
        currency: account.currency,
        balance: {
          creditDebit: account.bookedCents < 0 ? 'D' : 'C',
          amount: money(Math.abs(account.bookedCents)),
          date: new Date(`${context.today}T00:00:00Z`),
        },
        ...(limit > 0
          ? {
              creditLimit: money(limit),
              availableAmount: money(Math.max(0, account.bookedCents + limit)),
            }
          : {}),
      }),
    ],
  };
};

export type StatementRequest = {
  readonly segId: 'HKCAZ' | 'HKKAZ';
  readonly account?: unknown;
  readonly from?: unknown;
  readonly to?: unknown;
  readonly continuationMark?: unknown;
};

// Whether a statement order reaches further back than the 90 days a bank
// may serve without a fresh approval.
export const reachesBeyondExemption = (
  context: OrderContext,
  request: StatementRequest,
): boolean => {
  const from = isoDate(request.from);
  return from === undefined || from < addDays(context.today, -90);
};

const pagePrefix = /^SIM-PAGE-/u;

const pageOf = (mark: unknown): number => {
  if (typeof mark !== 'string' || mark === '') {
    return 0;
  }
  const page = Number(mark.replace(pagePrefix, ''));
  return Number.isInteger(page) && page > 0 ? page : -1;
};

const inRange = (
  transactions: ReadonlyArray<SimulatedTransaction>,
  from: string,
  to: string,
) =>
  transactions
    .filter((entry) => entry.bookingDate >= from && entry.bookingDate <= to)
    .toSorted((left, right) =>
      left.bookingDate.localeCompare(right.bookingDate),
    );

// One page of statements in the order's format.
const statementSegment = (
  context: OrderContext,
  segId: StatementRequest['segId'],
  page: {
    readonly account: SimulatedAccount;
    readonly portion: ReadonlyArray<SimulatedTransaction>;
    readonly page: number;
    readonly from: string;
    readonly to: string;
  },
): ResponseSegment => {
  const { account, portion, from, to } = page;
  if (segId === 'HKCAZ') {
    return segment('HICAZ', 1, {
      account: { iban: account.iban, bic: account.bic },
      camtDescriptor: camtFormat,
      bookedTransactions: [
        context.brokenStatements === 'camt'
          ? '<Document><BkToCstmrAcctRpt>'
          : camtDocument({
              account,
              transactions: portion,
              reportId: `SIM-${account.accountNumber}-${page.page + 1}`,
              from,
              to,
            }),
      ],
    });
  }
  return segment('HIKAZ', 7, {
    bookedTransactions:
      context.brokenStatements === 'mt940'
        ? // An opening balance without its date.
          ':20:STARTUMS\r\n:25:x\r\n:28C:1\r\n:60F:C\r\n-'
        : mt940Document({
            account,
            bankCode: context.bankCode,
            transactions: portion,
            statementNumber: page.page + 1,
            from,
            to,
          }),
  });
};

export const statementOrder = (
  context: OrderContext,
  request: StatementRequest,
): OrderResult => {
  const account = findAccount(context, request.account);
  if (account === undefined) {
    return rejected('Konto nicht gefunden.');
  }
  if (request.segId === 'HKCAZ' && account.statementFormat !== 'camt') {
    return rejected('Geschäftsvorfall für dieses Konto nicht zugelassen.');
  }
  const from = isoDate(request.from) ?? addDays(context.today, -365);
  const to = isoDate(request.to) ?? context.today;
  const page = pageOf(request.continuationMark);
  if (page < 0 || (page > 0 && context.continuations === 'refusal')) {
    return rejected('Aufsetzpunkt ungültig.');
  }
  const transactions = inRange(account.transactions, from, to);
  if (transactions.length === 0) {
    return {
      answers: [{ code: 3010, text: 'Es liegen keine Umsätze vor.' }],
      segments: [],
    };
  }
  const pages = Math.ceil(transactions.length / context.pageSize);
  const portion = transactions.slice(
    page * context.pageSize,
    (page + 1) * context.pageSize,
  );
  const stuck = page > 0 && context.continuations === 'same-mark';
  const more = stuck || page + 1 < pages;
  const answers: Array<Answer> = more
    ? [
        {
          code: 3040,
          text: 'Es liegen weitere Informationen vor.',
          params: [`SIM-PAGE-${stuck ? page : page + 1}`],
        },
      ]
    : [done];
  const data = statementSegment(context, request.segId, {
    account,
    portion,
    page,
    from,
    to,
  });
  return { answers, segments: [data] };
};

// Wraps an order result for the response: its answers as the HIRMS for the
// order segment, then its data.
export const orderResponse = (
  result: OrderResult,
  refSegNr: number,
): ReadonlyArray<ResponseSegment> => [
  segmentAnswers(result.answers, refSegNr),
  ...result.segments,
];
