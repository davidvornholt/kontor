import type { BankAccount, TransferResponse } from '@davidvornholt/lib-fints';
import { approvalStatus, readApprovalFacts } from '@kontor/archive/approval';
import { Clock, Duration, Effect } from 'effect';
import { SqlClient } from 'effect/sql/SqlClient';
import { Settings } from '../../shared/settings';
import { readBankConnection, writeRun } from './archive-writes';
import { type OnLockSession, withBankLock } from './bank-lock';
import { type BankAnswer, type BankSession, openSession } from './bank-session';
import { readCredentials } from './credentials';
import { type CallFailure, PaymentError } from './errors/errors';
import {
  compactIban,
  eurosOf,
  type PaymentRow,
  paymentCents,
  paymentView,
  readPayment,
} from './payment-proposals';
import {
  dropUnconfirmed,
  type Ending,
  eventsOf,
  failedEnding,
  nextAction,
  pushTanTimedOut,
  runMessageOf,
  tooManySteps,
} from './payment-steps';
import { nowIso } from './run-support';

// `kontor approve-payment`: the user approved a proposal in the thread, so Kontor
// sends the transfer. The bank checks the payee first (verification of
// payee); payment-steps.ts decides what follows each answer. On a match the
// bank asks the user for the pushTAN, their second approval. Each proposal reaches
// the bank at most once.

export type ApproveOptions = {
  readonly id: string;
  // The IBAN and amount the user approved, which must be the proposal's.
  readonly iban: string;
  readonly amount: string;
  readonly say: (line: string) => Effect.Effect<void>;
  readonly minPollInterval: Duration.Duration;
  readonly approvalTimeout: Duration.Duration;
};

// A transfer takes the order and the pushTAN, which a bank may ask for once
// more after the first; a bank that asks for more is not followed.
const maxSteps = 3;

type Transfer = {
  readonly session: BankSession;
  readonly options: ApproveOptions;
  // Every bank answer so far, for the run's record.
  readonly answers: Array<BankAnswer>;
};

const answered = (
  transfer: Transfer,
  response: TransferResponse,
): TransferResponse => {
  transfer.answers.push(
    ...response.bankAnswers.map(({ code, text }) => ({ code, text })),
  );
  return response;
};

// Ends the transfer at the bank and returns the ending, unclear unless
// lib-fints confirms that the bank cannot execute the transfer.
const drop = (
  transfer: Transfer,
  response: TransferResponse,
  ending: Ending,
): Effect.Effect<Ending> =>
  transfer.session.cancelTransfer(response.transferId).pipe(
    Effect.map((cancelled) =>
      cancelled === undefined || answered(transfer, cancelled).retrySafe
        ? ending
        : dropUnconfirmed(ending),
    ),
    Effect.catch(() => Effect.succeed(dropUnconfirmed(ending))),
  );

// Status requests Kontor sends when the bank sets no limit, as login does.
const defaultStatusRequests = 60;

// Asks the bank about the pushTAN at the pace and as often as its parameters
// allow, until the user approved or declined it; undefined when the time or the
// requests ran out. No request goes out after the deadline.
const awaitPushTan = Effect.fnUntraced(function* (
  transfer: Transfer,
  response: TransferResponse,
) {
  const { session, options } = transfer;
  yield* options.say(
    'Approve the transfer in your pushTAN app; Kontor is waiting.',
  );
  const timing = session.selectedTanMethod()?.decoupled;
  const wait = (seconds: number | undefined) =>
    Duration.max(Duration.seconds(seconds ?? 0), options.minPollInterval);
  const limit =
    timing?.maxStatusRequests !== undefined && timing.maxStatusRequests > 0
      ? timing.maxStatusRequests
      : defaultStatusRequests;
  const deadline =
    (yield* Clock.currentTimeMillis) +
    Duration.toMillis(options.approvalTimeout);
  const poll = (
    current: TransferResponse,
    sent: number,
  ): Effect.Effect<TransferResponse | undefined, CallFailure> =>
    Effect.gen(function* () {
      if (!current.requiresTan) {
        return current;
      }
      if (sent >= limit) {
        return;
      }
      const pause = wait(
        sent === 0
          ? timing?.waitingSecondsBeforeFirstStatusRequest
          : timing?.waitingSecondsBetweenStatusRequests,
      );
      const left = deadline - (yield* Clock.currentTimeMillis);
      if (Duration.toMillis(pause) >= left) {
        // The next request would go out after the deadline.
        yield* Effect.sleep(Duration.millis(Math.max(0, left)));
        return;
      }
      yield* Effect.sleep(pause);
      const next = yield* session.continueTransfer(current.tanReference ?? '');
      return yield* poll(answered(transfer, next), sent + 1);
    });
  return yield* poll(response, 0);
});

const drive = (
  transfer: Transfer,
  response: TransferResponse,
  steps: number,
): Effect.Effect<Ending, CallFailure> =>
  Effect.gen(function* () {
    if (steps >= maxSteps) {
      return yield* drop(transfer, response, tooManySteps(response.vop));
    }
    const action = nextAction(response, transfer.answers);
    if (action._tag === 'AwaitPushTan') {
      const next = yield* awaitPushTan(transfer, response);
      if (next === undefined) {
        return yield* drop(transfer, response, pushTanTimedOut(response.vop));
      }
      return yield* drive(transfer, next, steps + 1);
    }
    return action.drop
      ? yield* drop(transfer, response, action.ending)
      : action.ending;
  });

const sendTransfer = (
  transfer: Transfer,
  account: BankAccount,
  payment: PaymentRow,
): Effect.Effect<Ending> =>
  transfer.session
    .transfer(account, {
      name: payment.payeeName,
      iban: payment.payeeIban,
      amount: eurosOf(payment.amountCents),
      purpose: payment.reference,
      endToEndId: payment.endToEndId,
    })
    .pipe(
      Effect.flatMap((first) => drive(transfer, answered(transfer, first), 0)),
      Effect.catch((error: CallFailure) =>
        Effect.succeed(failedEnding(error, transfer.answers.length > 0)),
      ),
    );

// The run's record and the payment's outcome, together.
const finish = Effect.fn('finishPayment')(function* (
  run: {
    readonly id: string;
    readonly paymentId: string;
    readonly startedAt: string;
    readonly transfer: Transfer;
    readonly tanMethodId: number | undefined;
  },
  ending: Ending,
) {
  const sql = yield* SqlClient;
  const finishedAt = yield* nowIso;
  const { session, answers } = run.transfer;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* writeRun({
        id: run.id,
        kind: 'payment',
        startedAt: run.startedAt,
        finishedAt,
        outcome: ending.runOutcome,
        message: runMessageOf(ending),
        answers,
        accounts: [],
        events: eventsOf(ending, answers, finishedAt),
        connection: {
          bankingInformation: session.bankingInformation(),
          tanMethodId: run.tanMethodId,
          tanMediaName: session.tanMediaName(),
        },
      });
      yield* sql`
        update payment set
          status = ${ending.status},
          finished_at = ${finishedAt},
          sync_run_id = ${run.id},
          payee_check = ${ending.payeeCheck === null ? null : JSON.stringify(ending.payeeCheck)},
          message = ${ending.message}
        where id = ${run.paymentId}`;
    }),
  );
});

// Replaced when the run records how it ended, so it stays only after a run
// that died.
const submittedMessage =
  'Kontor sent this transfer and did not record how it ended. The user checks their banking app; Kontor does not propose it again.';

// The proposal the user approved, unchanged and not yet sent.
const approvedProposal = Effect.fn('approvedProposal')(function* (
  options: ApproveOptions,
) {
  const payment = yield* readPayment(options.id);
  if (payment.status !== 'proposed') {
    return yield* new PaymentError({
      message: `Payment ${payment.id} is ${payment.status}, not waiting for approval; a payment reaches the bank at most once.`,
    });
  }
  const cents = yield* paymentCents(options.amount);
  if (
    compactIban(options.iban) !== payment.payeeIban ||
    cents.toString() !== payment.amountCents
  ) {
    return yield* new PaymentError({
      message: `The IBAN or amount differs from payment ${payment.id}; nothing was sent. Show the proposal to the user again.`,
    });
  }
  return payment;
});

// A session that may send the transfer: the bank access is approved, and the
// bank allows transfers from the account and checks their payee.
const transferSession = Effect.fn('transferSession')(function* (
  payment: PaymentRow,
) {
  const settings = yield* Settings;
  const status = approvalStatus(
    yield* readApprovalFacts(),
    yield* Clock.currentTimeMillis,
    settings.approvalValidityDays,
  );
  if (status.approvalNeeded) {
    return yield* new PaymentError({
      message: `Kontor's bank access needs a new approval (${status.reason}), so nothing was sent. The user runs kontor login; the proposal stays open.`,
    });
  }
  const stored = yield* readBankConnection();
  if (stored === undefined) {
    return yield* new PaymentError({
      message: 'There is no bank connection yet. The user runs kontor login.',
    });
  }
  const session = yield* openSession(
    yield* readCredentials(settings.bank),
    stored,
  );
  const account = session
    .accounts()
    .find((candidate) => candidate.iban === payment.fromIban);
  if (account === undefined || !session.canTransferWithPayeeCheck(account)) {
    return yield* new PaymentError({
      message: `The bank's parameters do not allow transfers with a payee check from ${payment.fromIban}, so nothing was sent.`,
    });
  }
  return { session, account, tanMethodId: stored.tanMethodId };
});

const approveHoldingBankLock = Effect.fn('approveHoldingBankLock')(function* (
  options: ApproveOptions,
  onLockSession: OnLockSession,
) {
  const sql = yield* SqlClient;
  const payment = yield* approvedProposal(options);
  const { session, account, tanMethodId } = yield* transferSession(payment);
  const startedAt = yield* nowIso;
  const runId = crypto.randomUUID();
  // The claim and the bank contact commit together, on the lock's session
  // (see bank-lock.ts): a claimed payment always has its contact on record,
  // and a contact that fails leaves the proposal open.
  yield* onLockSession(sql`
    with claimed as (
      update payment set status = 'submitted', approved_at = ${startedAt},
        message = ${submittedMessage}
      where id = ${payment.id} and status = 'proposed'
      returning id
    )
    insert into bank_contact (id, started_at)
    select ${runId}, ${startedAt} from claimed`);
  // Only this run, holding the bank lock, can have submitted the payment.
  const claimed = yield* readPayment(payment.id);
  if (claimed.status !== 'submitted' || claimed.approvedAt === null) {
    return yield* new PaymentError({
      message: `Payment ${payment.id} was cancelled meanwhile; nothing was sent.`,
    });
  }
  yield* options.say('Sending the transfer; the bank checks the payee.');
  const transfer: Transfer = { session, options, answers: [] };
  const ending = yield* sendTransfer(transfer, account, payment);
  yield* finish(
    { id: runId, paymentId: payment.id, startedAt, transfer, tanMethodId },
    ending,
  );
  return paymentView(yield* readPayment(payment.id));
});

export const approvePayment = (options: ApproveOptions) =>
  withBankLock(
    (onLockSession) => approveHoldingBankLock(options, onLockSession),
    Effect.fail(
      new PaymentError({
        message:
          'A sync or login is talking to the bank. Try again in a minute; the proposal stays open.',
      }),
    ),
  );
