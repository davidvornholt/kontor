import type { BankAccount } from '@davidvornholt/lib-fints';
import { Effect } from 'effect';
import type { AccountData } from './archive-writes';
import type { BankAnswer, BankSession, Reply } from './bank-session';
import type { CallFailure, StatementParseError } from './errors/errors';
import {
  type AccountRecord,
  accountRecord,
  balanceRecord,
  type TransactionRecord,
  transactionRecords,
} from './mapping';

// One pass over the user's accounts: the balance, then the statements for the
// window the caller picks. The pass stops at the first request the bank
// will not serve, or whose statements Kontor cannot read, keeping what
// it read so far, so a sync that is asked for an approval halfway still
// archives the accounts before.

export type CallError = CallFailure | StatementParseError;

// What to do when the bank asks for an approval: a sync gives up at once (it
// has nobody to approve), a login waits for the user's pushTAN approval.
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
  // A request that failed after it may have reached the bank: the bank may
  // have served it, or refused the PIN, without Kontor learning which.
  | { readonly _tag: 'Unclear'; readonly message: string }
  | { readonly _tag: 'Failed'; readonly message: string };

export type PassResult = {
  readonly accounts: ReadonlyArray<AccountData>;
  readonly answers: ReadonlyArray<BankAnswer>;
  readonly stop: Stop | undefined;
};

export type StatementWindow = { readonly from: string; readonly to: string };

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

type StatementsResult = {
  readonly transactions: ReadonlyArray<TransactionRecord>;
  readonly answers: ReadonlyArray<BankAnswer>;
  readonly stop: Stop | undefined;
};

// Statements for the window. lib-fints follows the bank's 3040 pages itself,
// also in the response to an approved order and across an approval the bank
// asks for between pages, so one request brings the whole window.
const fetchStatements = (request: {
  readonly session: BankSession;
  readonly account: BankAccount;
  readonly record: AccountRecord;
  readonly window: StatementWindow;
  readonly approver: Approver;
}): Effect.Effect<StatementsResult, CallError> =>
  Effect.gen(function* () {
    const { session, account, record, window, approver } = request;
    const reply = yield* resolved(
      yield* session.statements(account, window.from, window.to),
      (reference) => session.continueStatements(account, reference),
      approver,
    );
    return reply._tag === 'Done'
      ? {
          transactions: transactionRecords(
            reply.value.statements,
            record,
            reply.value.format,
          ),
          answers: reply.answers,
          stop: undefined,
        }
      : {
          transactions: [],
          answers: reply.answers,
          stop: stopFor(reply, `statements for ${record.iban}`),
        };
  });

type AccountStep = {
  readonly data: AccountData | undefined;
  readonly answers: ReadonlyArray<BankAnswer>;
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
      stop: statements?.stop,
    };
  }).pipe(
    Effect.catch(
      (error): Effect.Effect<AccountStep> =>
        Effect.succeed({
          data: undefined,
          answers: [],
          stop: {
            _tag: error._tag === 'BankCallError' ? 'Unclear' : 'Failed',
            message: error.message,
          },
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
    for (const account of session.accounts()) {
      const step = yield* fetchAccount(session, account, windowFor, approver);
      answers.push(...step.answers);
      if (step.data !== undefined) {
        accounts.push(step.data);
      }
      if (step.stop !== undefined) {
        return { accounts, answers, stop: step.stop };
      }
    }
    return { accounts, answers, stop: undefined };
  });
