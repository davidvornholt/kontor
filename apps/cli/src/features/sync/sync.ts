import { Effect, Result } from 'effect';
import { currentApprovalStatus } from '../../shared/approval-state';
import { Settings } from '../../shared/settings';
import {
  readBankConnection,
  readLastBookings,
  recordBankContact,
  type SyncOutcome,
  writeRun,
} from './archive-writes';
import { type OnLockSession, withBankLock } from './bank-lock';
import { openSession } from './bank-session';
import { readCredentials } from './credentials';
import { fetchAccounts, giveUp } from './fetch';
import {
  nowIso,
  runReport,
  standardWindow,
  stopOutcome,
  today,
} from './run-support';

// `kontor sync`, run by the timer on the server: reads balances and recent
// statements without anyone at hand to approve anything. It contacts the
// bank only while the last approval is still valid and nothing since has
// blocked syncing, so it never repeats a login the bank refused (three wrong
// PINs lock online banking). FinTS leaves it to the bank when to ask for a
// new approval, so a dialog the sync opens can still make the bank send a
// pushTAN request before Kontor's 90-day count expects one. Kontor then
// records the request and stops syncing until the next login. It does the
// same when it cannot tell how the bank answered: when a reply is lost or
// unreadable, or the run dies before it records the answer. While another
// sync or a login talks to the bank, it records a skipped run instead, as
// the timer on the server skips one while kontor-login runs.

const reasonText: Record<string, string> = {
  'never-approved': 'no kontor login has succeeded yet',
  expired: 'the last pushTAN approval has run out',
  'bank-asked': 'the bank asked for a new pushTAN approval',
  'bank-rejected': 'the bank refused the last attempt',
  'outcome-unclear':
    'an earlier sync did not learn what the bank made of its request, which may have carried a wrong PIN; check the PIN first',
};

// A run that never reached the bank.
const recordWithoutBank = (options: {
  readonly id: string;
  readonly startedAt: string;
  readonly outcome: 'skipped' | 'error';
  readonly message: string;
}) =>
  Effect.gen(function* () {
    const finishedAt = yield* nowIso;
    const summary = yield* writeRun({
      id: options.id,
      kind: 'sync',
      startedAt: options.startedAt,
      finishedAt,
      outcome: options.outcome,
      message: options.message,
      answers: [],
      accounts: [],
      events: [],
      connection: undefined,
    });
    return runReport({
      kind: 'sync',
      outcome: options.outcome,
      message: options.message,
      accounts: [],
      summary,
    });
  });

const syncHoldingBankLock = Effect.fn('syncHoldingBankLock')(function* (
  id: string,
  startedAt: string,
  onLockSession: OnLockSession,
) {
  const settings = yield* Settings;
  const status = yield* currentApprovalStatus();
  if (status.approvalNeeded) {
    return yield* recordWithoutBank({
      id,
      startedAt,
      outcome: 'skipped',
      message: `Kontor did not contact the bank: ${reasonText[status.reason] ?? status.reason}. Run kontor login.`,
    });
  }
  const stored = yield* readBankConnection();
  if (stored === undefined) {
    return yield* recordWithoutBank({
      id,
      startedAt,
      outcome: 'skipped',
      message:
        'Kontor did not contact the bank: there is no bank connection yet. Run kontor login.',
    });
  }
  const opened = yield* readCredentials(settings.bank).pipe(
    Effect.flatMap((credentials) => openSession(credentials, stored)),
    Effect.result,
  );
  if (Result.isFailure(opened)) {
    return yield* recordWithoutBank({
      id,
      startedAt,
      outcome: 'error',
      message: opened.failure.message,
    });
  }
  const session = opened.success;
  // openSession starts from nothing when the stored parameters belong to
  // another bank code. Such a session knows no accounts, so the sync would
  // read none, succeed, and replace the stored parameters with empty ones.
  if (session.selectedTanMethod() === undefined) {
    return yield* recordWithoutBank({
      id,
      startedAt,
      outcome: 'error',
      message:
        'Kontor did not contact the bank: the last login was for another bank code. Correct KONTOR_FINTS_BANK_CODE, or run kontor login if you changed banks.',
    });
  }
  if (session.needsTanMediaName()) {
    return yield* recordWithoutBank({
      id,
      startedAt,
      outcome: 'skipped',
      message:
        'Kontor did not contact the bank: the bank needs the name of the pushTAN device, and Kontor does not know it. Run kontor login.',
    });
  }
  const lastBookings = yield* readLastBookings();
  yield* recordBankContact(id, yield* nowIso, onLockSession);
  const pass = yield* fetchAccounts(
    session,
    standardWindow(yield* today, lastBookings),
    giveUp,
  );
  const finishedAt = yield* nowIso;
  const ended =
    pass.stop === undefined
      ? { outcome: 'ok' as SyncOutcome, message: null, events: [] }
      : stopOutcome(pass.stop, finishedAt);
  const summary = yield* writeRun({
    id,
    kind: 'sync',
    startedAt,
    finishedAt,
    outcome: ended.outcome,
    message: ended.message,
    answers: pass.answers,
    accounts: pass.accounts,
    events: ended.events,
    connection: {
      bankingInformation: session.bankingInformation(),
      tanMethodId: stored.tanMethodId,
      tanMediaName: session.tanMediaName(),
    },
  });
  return runReport({
    kind: 'sync',
    outcome: ended.outcome,
    message: ended.message,
    accounts: pass.accounts,
    summary,
  });
});

export const runSync = Effect.fn('runSync')(function* () {
  const id = crypto.randomUUID();
  const startedAt = yield* nowIso;
  return yield* withBankLock(
    (onLockSession) => syncHoldingBankLock(id, startedAt, onLockSession),
    recordWithoutBank({
      id,
      startedAt,
      outcome: 'skipped',
      message:
        'Kontor did not contact the bank: another sync or kontor login is talking to it.',
    }),
  );
});
