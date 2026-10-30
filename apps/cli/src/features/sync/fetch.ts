import { Effect } from 'effect';
import type { BankAccount } from 'lib-fints';
import type { AccountData } from './archive-writes';
import type {
  BankAnswer,
  BankSession,
  FetchedStatements,
  Reply,
} from './bank-session';
import type { BankCallError, StatementParseError } from './errors/errors';
import {
  type AccountRecord,
  accountRecord,
  balanceRecord,
  mergeTransactionRecords,
  type TransactionRecord,
  transactionRecords,
} from './mapping';

// One pass over David's accounts: the balance, then the statements for the
// window the caller picks. The pass stops at the first request the bank
// will not serve, keeping what it read so far, so a sync that is asked for
// an approval halfway still archives the accounts before.

export type CallError = BankCallError | StatementParseError;

// What to do when the bank asks for an approval: a sync gives up at once (it
// has nobody to approve), a login waits for David's pushTAN approval.
export type Approver = <A>(
  reply: Reply<A>,
  poll: (reference: string) => Effect.Effect<Reply<A>, CallError>,
) => Effect.Effect<Reply<A>, CallError>;

export const giveUp: Approver = (reply) => Effect.succeed(reply);

export type Stop =
  | {
      readonly _tag: 'ApprovalNotGiven';
      readonly request: string;
      readonly answers: ReadonlyArray<BankAnswer>;
    }
  | {
      readonly _tag: 'Rejected';
      readonly request: string;
      readonly answers: ReadonlyArray<BankAnswer>;
    }
  | { readonly _tag: 'Failed'; readonly message: string };

export type PassResult = {
  readonly accounts: ReadonlyArray<AccountData>;
  readonly answers: ReadonlyArray<BankAnswer>;
  readonly stop: Stop | undefined;
  readonly warnings: ReadonlyArray<string>;
};

export type StatementWindow = { readonly from: string; readonly to: string };

// Rounds of re-requesting after a truncated approved response before Kontor
// gives up on the rest; each round may need another approval.
const maxStatementRounds = 12;

const stopFor = <A>(reply: Reply<A>, request: string): Stop | undefined => {
  if (reply._tag === 'ApprovalRequested') {
    return { _tag: 'ApprovalNotGiven', request, answers: reply.answers };
  }
  if (reply._tag === 'Rejected') {
    return { _tag: 'Rejected', request, answers: reply.answers };
  }
};

const resolved = <A>(
  reply: Reply<A>,
  poll: (reference: string) => Effect.Effect<Reply<A>, CallError>,
  approver: Approver,
): Effect.Effect<Reply<A>, CallError> =>
  reply._tag === 'ApprovalRequested'
    ? approver(reply, poll)
    : Effect.succeed(reply);

const latestBooking = (
  records: ReadonlyArray<TransactionRecord>,
): string | undefined =>
  records.reduce<string | undefined>(
    (latest, record) =>
      latest === undefined || record.bookingDate > latest
        ? record.bookingDate
        : latest,
    undefined,
  );

type StatementsResult = {
  readonly transactions: ReadonlyArray<TransactionRecord>;
  readonly answers: ReadonlyArray<BankAnswer>;
  readonly stop: Stop | undefined;
  readonly warnings: ReadonlyArray<string>;
};

// Statements for the window. A response to an approved order may stop at
// the bank's first page (lib-fints does not follow the continuation then),
// so Kontor asks again from the last day it received; the archive's
// fingerprints make the overlap harmless.
const fetchStatements = (request: {
  readonly session: BankSession;
  readonly account: BankAccount;
  readonly record: AccountRecord;
  readonly window: StatementWindow;
  readonly approver: Approver;
}): Effect.Effect<StatementsResult, CallError> =>
  Effect.gen(function* () {
    const { session, account, record, window, approver } = request;
    const batches: Array<ReadonlyArray<TransactionRecord>> = [];
    const answers: Array<BankAnswer> = [];
    const warnings: Array<string> = [];
    const result = (stop: Stop | undefined): StatementsResult => ({
      transactions: mergeTransactionRecords(batches),
      answers,
      stop,
      warnings,
    });
    let { from } = window;
    for (let round = 0; round < maxStatementRounds; round += 1) {
      const reply: Reply<FetchedStatements> = yield* resolved(
        yield* session.statements(account, from, window.to),
        (reference) => session.continueStatements(account, reference),
        approver,
      );
      answers.push(...reply.answers);
      if (reply._tag !== 'Done') {
        return result(stopFor(reply, `statements for ${record.iban}`));
      }
      const batch = transactionRecords(
        reply.value.statements,
        record,
        reply.value.format,
      );
      batches.push(batch);
      if (!reply.value.truncated) {
        return result(undefined);
      }
      const last = latestBooking(batch);
      if (last === undefined || last <= from) {
        warnings.push(
          `The bank sent part of the statements for ${record.iban} from ${from} and Kontor could not ask for the rest.`,
        );
        return result(undefined);
      }
      from = last;
    }
    warnings.push(
      `The statements for ${record.iban} were still incomplete after ${maxStatementRounds} requests; the archive ends at ${from}.`,
    );
    return result(undefined);
  });

type AccountStep = {
  readonly data: AccountData | undefined;
  readonly answers: ReadonlyArray<BankAnswer>;
  readonly warnings: ReadonlyArray<string>;
  readonly stop: Stop | undefined;
};

// The balance, then the statements, of one account.
const fetchAccount = (
  session: BankSession,
  account: BankAccount,
  windowFor: (account: AccountRecord) => StatementWindow,
  approver: Approver,
): Effect.Effect<AccountStep> =>
  Effect.gen(function* () {
    const record = accountRecord(account);
    const balanceReply = session.canGetBalance(account)
      ? yield* resolved(
          yield* session.balance(account),
          session.continueBalance,
          approver,
        )
      : undefined;
    const balanceAnswers = balanceReply?.answers ?? [];
    const balanceStop =
      balanceReply === undefined
        ? undefined
        : stopFor(balanceReply, `balance of ${record.iban}`);
    if (balanceStop !== undefined) {
      return {
        data: undefined,
        answers: balanceAnswers,
        warnings: [],
        stop: balanceStop,
      };
    }
    const balance =
      balanceReply?._tag === 'Done' && balanceReply.value !== undefined
        ? balanceRecord(balanceReply.value, record)
        : undefined;
    const statements = session.canGetStatements(account)
      ? yield* fetchStatements({
          session,
          account,
          record,
          window: windowFor(record),
          approver,
        })
      : undefined;
    return {
      data: {
        account: record,
        balance,
        transactions: statements?.transactions ?? [],
      },
      answers: [...balanceAnswers, ...(statements?.answers ?? [])],
      warnings: statements?.warnings ?? [],
      stop: statements?.stop,
    };
  }).pipe(
    Effect.catch(
      (error): Effect.Effect<AccountStep> =>
        Effect.succeed({
          data: undefined,
          answers: [],
          warnings: [],
          stop: { _tag: 'Failed', message: error.message },
        }),
    ),
  );

export const fetchAccounts = (
  session: BankSession,
  windowFor: (account: AccountRecord) => StatementWindow,
  approver: Approver,
): Effect.Effect<PassResult> =>
  Effect.gen(function* () {
    const accounts: Array<AccountData> = [];
    const answers: Array<BankAnswer> = [];
    const warnings: Array<string> = [];
    for (const account of session.accounts()) {
      const step = yield* fetchAccount(session, account, windowFor, approver);
      answers.push(...step.answers);
      warnings.push(...step.warnings);
      if (step.data !== undefined) {
        accounts.push(step.data);
      }
      if (step.stop !== undefined) {
        return { accounts, answers, stop: step.stop, warnings };
      }
    }
    return { accounts, answers, stop: undefined, warnings };
  });
