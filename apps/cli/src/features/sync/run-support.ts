import { addDays, bankToday, laterDay } from '@kontor/archive/dates';
import { Clock, Effect } from 'effect';
import type {
  AccountData,
  ApprovalEventRecord,
  SyncOutcome,
  WriteSummary,
} from './archive-writes';
import type { BankAnswer } from './bank-session';
import type { StatementWindow, Stop } from './fetch';
import type { AccountRecord } from './mapping';

// Pieces sync and login share: the clock, the statement window, and how a
// run reports what happened.

export const nowIso = Clock.currentTimeMillis.pipe(
  Effect.map((millis) => new Date(millis).toISOString()),
);

export const today = Clock.currentTimeMillis.pipe(Effect.map(bankToday));

// How far back an unattended fetch reaches: inside the 90 days a bank serves
// without a fresh approval, with a margin for time zones and the bank's
// notion of "today".
export const exemptionDays = 85;

// How far a fetch reaches before the latest archived booking, so bookings
// the bank adds late (with an earlier booking date) are still picked up.
export const overlapDays = 14;

export const standardFrom = (
  todayDate: string,
  lastBooking: string | undefined,
): string => {
  const floor = addDays(todayDate, -exemptionDays);
  if (lastBooking === undefined) {
    return floor;
  }
  const overlapping = addDays(lastBooking, -overlapDays);
  return laterDay(overlapping, floor);
};

export const standardWindow =
  (todayDate: string, lastBookings: ReadonlyMap<string, string>) =>
  (account: AccountRecord): StatementWindow => ({
    from: standardFrom(todayDate, lastBookings.get(account.iban)),
    to: todayDate,
  });

// FinTS answers below 3000 report success; from 3000 on they warn or refuse.
const firstWarningCode = 3000;

export const describeAnswers = (answers: ReadonlyArray<BankAnswer>): string =>
  answers
    .filter((answer) => answer.code >= firstWarningCode)
    .map((answer) => `${answer.code} ${answer.text}`)
    .join('; ');

export type RunReport = {
  readonly kind: 'sync' | 'login';
  readonly outcome: SyncOutcome;
  readonly message: string | null;
  readonly accountsRead: number;
  readonly transactionsFetched: number;
  readonly transactionsAdded: number;
  readonly balancesAdded: number;
};

export const runReport = (options: {
  readonly kind: 'sync' | 'login';
  readonly outcome: SyncOutcome;
  readonly message: string | null;
  readonly accounts: ReadonlyArray<AccountData>;
  readonly summary: WriteSummary;
}): RunReport => ({
  kind: options.kind,
  outcome: options.outcome,
  message: options.message,
  accountsRead: options.accounts.length,
  transactionsFetched: options.accounts.reduce(
    (total, data) => total + data.transactions.length,
    0,
  ),
  transactionsAdded: options.summary.transactionsAdded,
  balancesAdded: options.summary.balancesAdded,
});

// How a pass that stopped early ends the run. A refusal, an approval nobody
// gave, or a request whose answer never arrived blocks unattended syncs
// until the next login.
export const stopOutcome = (
  stop: Stop,
  at: string,
): {
  readonly outcome: SyncOutcome;
  readonly message: string;
  readonly events: ReadonlyArray<ApprovalEventRecord>;
} => {
  if (stop._tag === 'Failed') {
    return { outcome: 'error', message: stop.message, events: [] };
  }
  if (stop._tag === 'Unclear') {
    return {
      outcome: 'error',
      message: `${stop.message}. Kontor does not know what the bank made of the request, so it stops syncing: if the PIN was wrong, the bank counted it, and three wrong PINs lock online banking. Check the PIN, then run kontor login.`,
      events: [{ kind: 'outcome_unclear', at, detail: stop.message }],
    };
  }
  const detail = `${stop.request}: ${describeAnswers(stop.answers)}`;
  if (stop._tag === 'ApprovalNotGiven') {
    return {
      outcome: 'approval_required',
      message: `The bank asked for a pushTAN approval (${detail}). Run kontor login.`,
      events: [{ kind: 'sca_requested', at, detail }],
    };
  }
  return {
    outcome: 'bank_rejected',
    message: `The bank refused the request (${detail}). If it names the PIN or login name, correct that secret first: three wrong PINs lock online banking. Then run kontor login --retry-after-rejection.`,
    events: [{ kind: 'bank_rejected', at, detail }],
  };
};
