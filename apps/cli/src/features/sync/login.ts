import { approvalStatus, readApprovalFacts } from '@kontor/archive/approval';
import { addDays, earliestDay } from '@kontor/archive/dates';
import { Clock, Duration, Effect } from 'effect';
import { Settings } from '../../shared/settings';
import {
  type ApprovalEventRecord,
  readBankConnection,
  readLastBookings,
  type SyncOutcome,
  writeRun,
} from './archive-writes';
import { withBankLock } from './bank-lock';
import {
  type BankAnswer,
  type BankSession,
  openSession,
  type Reply,
  type TanMethod,
} from './bank-session';
import { readCredentials } from './credentials';
import { LoginRefusedError } from './errors/errors';
import {
  type Approver,
  type CallError,
  fetchAccounts,
  type PassResult,
} from './fetch';
import type { AccountRecord } from './mapping';
import {
  describeAnswers,
  nowIso,
  runReport,
  standardFrom,
  stopOutcome,
  today,
} from './run-support';

// `kontor login`, run by David at a terminal on prod-1: the one command that
// waits for a pushTAN approval. On first use it fetches the bank's
// parameters and picks the decoupled (S-pushTAN) method; then it opens a
// dialog the bank may ask David to approve, and reads the accounts like a
// sync, waiting for approvals the bank asks for along the way, such as for
// bookings older than 90 days.

export type LoginOptions = {
  // Fetch bookings from this day on (needs an approval beyond 90 days).
  readonly historyFrom: string | undefined;
  // The pushTAN device name, when the bank wants one before it lists them.
  readonly tanMedia: string | undefined;
  // Allow another attempt after the bank refused the last one.
  readonly retryAfterRejection: boolean;
  // Forget the stored bank parameters and start as on first use.
  readonly fresh: boolean;
  readonly say: (line: string) => Effect.Effect<void>;
  readonly minPollInterval: Duration.Duration;
  readonly approvalTimeout: Duration.Duration;
};

const seconds = (value: number | undefined): Duration.Duration =>
  Duration.seconds(Math.max(0, value ?? 0));

const longer = (
  left: Duration.Duration,
  right: Duration.Duration,
): Duration.Duration => (Duration.isGreaterThan(left, right) ? left : right);

// Status requests Kontor sends when the bank does not set a limit.
const defaultStatusRequests = 60;

const pushName = /push/iu;

// The bank's answer to a pushTAN device name it does not know.
const unknownDeviceCode = 9955;

// Polls the bank at the pace its parameters ask for until David approves,
// declines, or the time runs out.
const pollForApproval = (
  session: BankSession,
  options: LoginOptions,
): Approver =>
  Effect.fnUntraced(function* <A>(
    reply: Reply<A>,
    poll: (reference: string) => Effect.Effect<Reply<A>, CallError>,
  ) {
    if (reply._tag !== 'ApprovalRequested' || reply.reference === undefined) {
      return reply;
    }
    const { reference } = reply;
    const timing = session.selectedTanMethod()?.decoupled;
    const deadline =
      (yield* Clock.currentTimeMillis) +
      Duration.toMillis(options.approvalTimeout);
    const limit =
      timing?.maxStatusRequests !== undefined && timing.maxStatusRequests > 0
        ? timing.maxStatusRequests
        : defaultStatusRequests;
    yield* options.say(
      'Approve the request in your S-pushTAN app; Kontor is waiting.',
    );
    yield* Effect.sleep(
      longer(
        seconds(timing?.waitingSecondsBeforeFirstStatusRequest),
        options.minPollInterval,
      ),
    );
    let current: Reply<A> = reply;
    for (let request = 0; request < limit; request += 1) {
      current = yield* poll(reference);
      if (current._tag !== 'ApprovalRequested') {
        return current;
      }
      if ((yield* Clock.currentTimeMillis) >= deadline) {
        break;
      }
      yield* Effect.sleep(
        longer(
          seconds(timing?.waitingSecondsBetweenStatusRequests),
          options.minPollInterval,
        ),
      );
    }
    yield* options.say('No approval arrived in time.');
    return current;
  });

// When a status request fails, Kontor cannot tell whether David approved, so
// the approval counts as not given and blocks syncs until the next login.
const waitForApproval =
  (session: BankSession, options: LoginOptions): Approver =>
  (reply, poll) =>
    pollForApproval(session, options)(reply, poll).pipe(
      Effect.catchTag(
        ['BankCallError', 'BankUnreachableError', 'BankReplyError'],
        (error) =>
          options
            .say(`Checking the approval failed: ${error.message}`)
            .pipe(Effect.as(reply)),
      ),
    );

// The decoupled method the bank offers this user; S-pushTAN at a Sparkasse.
const pushTanMethod = (
  methods: ReadonlyArray<TanMethod>,
): TanMethod | undefined => {
  const decoupled = methods.filter((method) => method.isDecoupled);
  return decoupled.find((method) => pushName.test(method.name)) ?? decoupled[0];
};

type Progress = {
  readonly answers: Array<BankAnswer>;
  readonly events: Array<ApprovalEventRecord>;
};

type Ending = {
  readonly outcome: SyncOutcome;
  readonly message: string | null;
};

const rejectedEnding = (
  progress: Progress,
  answers: ReadonlyArray<BankAnswer>,
  at: string,
): Ending => {
  const detail = describeAnswers(answers);
  progress.events.push({ kind: 'bank_rejected', at, detail });
  return {
    outcome: 'bank_rejected',
    message: `The bank refused the login (${detail}). If it names the PIN or login name, correct that secret before trying again: three wrong PINs lock online banking.`,
  };
};

// Fetches the bank's parameters on first use and selects S-pushTAN.
const firstContact = (
  session: BankSession,
  progress: Progress,
): Effect.Effect<Ending | undefined, never, never> =>
  Effect.gen(function* () {
    const reply = yield* session.synchronize();
    progress.answers.push(...reply.answers);
    if (reply._tag !== 'Done') {
      return rejectedEnding(progress, reply.answers, yield* nowIso);
    }
    const method = pushTanMethod(session.availableTanMethods());
    if (method === undefined) {
      return {
        outcome: 'error' as const,
        message: `The bank offers no decoupled TAN method (S-pushTAN) for this login; it offers: ${session
          .availableTanMethods()
          .map((offered) => `${offered.id} ${offered.name}`)
          .join(', ')}.`,
      };
    }
    yield* session.selectTanMethod(method.id);
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed({ outcome: 'error' as const, message: error.message }),
    ),
  );

// A bank that needs the pushTAN device's name refuses a dialog opened
// without the right one, so Kontor asks for the device list first, in a
// dialog that needs no approval.
const nameTanMedium = (
  session: BankSession,
  progress: Progress,
): Effect.Effect<Ending | undefined> =>
  Effect.gen(function* () {
    if (!session.needsTanMediaName()) {
      return;
    }
    const reply = yield* session.tanMedia();
    progress.answers.push(...reply.answers);
    if (reply._tag !== 'Done') {
      return rejectedEnding(progress, reply.answers, yield* nowIso);
    }
    const [only, ...others] = reply.value;
    if (only === undefined || others.length > 0) {
      return {
        outcome: 'error' as const,
        message:
          only === undefined
            ? 'The bank needs the name of the pushTAN device but lists none. Run kontor login --tan-media with the name the S-pushTAN app shows.'
            : `The bank lists several TAN devices: ${reply.value.join(', ')}. Run kontor login --tan-media with the one that should receive the approvals.`,
      };
    }
    session.setTanMediaName(only);
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed({ outcome: 'error' as const, message: error.message }),
    ),
  );

// Opens a dialog with strong authentication: the bank either asks for an
// approval, which David gives in the app, or confirms the last one holds.
const authenticate = (
  session: BankSession,
  progress: Progress,
  options: LoginOptions,
): Effect.Effect<Ending | undefined> =>
  Effect.gen(function* () {
    const first: Reply<undefined> = yield* session.synchronize();
    progress.answers.push(...first.answers);
    const reply =
      first._tag === 'ApprovalRequested'
        ? yield* waitForApproval(session, options)(
            first,
            session.continueSynchronize,
          )
        : first;
    if (reply !== first) {
      progress.answers.push(...reply.answers);
    }
    const at = yield* nowIso;
    if (reply._tag === 'Rejected') {
      return rejectedEnding(progress, reply.answers, at);
    }
    if (reply._tag === 'ApprovalRequested') {
      progress.events.push({
        kind: 'sca_requested',
        at,
        detail: 'kontor login: the approval was not confirmed',
      });
      return {
        outcome: 'approval_required' as const,
        message:
          'The bank asked for a pushTAN approval and Kontor could not confirm it. Run kontor login again.',
      };
    }
    progress.events.push(
      first._tag === 'ApprovalRequested'
        ? { kind: 'approved', at, detail: null }
        : {
            kind: 'confirmed',
            at,
            detail: 'The bank did not ask for a new approval.',
          },
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed({ outcome: 'error' as const, message: error.message }),
    ),
  );

const loginWindow =
  (
    todayDate: string,
    lastBookings: ReadonlyMap<string, string>,
    historyFrom: string | undefined,
  ) =>
  (account: AccountRecord) => {
    const last = lastBookings.get(account.iban);
    // After a long pause, close the gap since the last archived booking.
    return {
      from: earliestDay(
        standardFrom(todayDate, last),
        ...(last === undefined ? [] : [addDays(last, -1)]),
        ...(historyFrom === undefined ? [] : [historyFrom]),
      ),
      to: todayDate,
    };
  };

const loginHoldingBankLock = Effect.fn('loginHoldingBankLock')(function* (
  options: LoginOptions,
) {
  const settings = yield* Settings;
  const id = crypto.randomUUID();
  const startedAt = yield* nowIso;
  const status = approvalStatus(
    yield* readApprovalFacts(),
    yield* Clock.currentTimeMillis,
    settings.approvalValidityDays,
  );
  if (status.reason === 'bank-rejected' && !options.retryAfterRejection) {
    return yield* new LoginRefusedError({
      message:
        'The bank refused the last attempt (see kontor status). If the PIN or login name was wrong, correct the secret first: three wrong PINs lock online banking. Then run kontor login --retry-after-rejection.',
    });
  }
  const stored = options.fresh ? undefined : yield* readBankConnection();
  const credentials = yield* readCredentials(settings.bank);
  const session = yield* openSession(credentials, stored);
  const progress: Progress = { answers: [], events: [] };
  const needsFirstContact =
    stored === undefined || session.selectedTanMethod() === undefined;
  yield* options.say('Contacting the bank.');
  const setup = needsFirstContact
    ? yield* firstContact(session, progress)
    : undefined;
  if (options.tanMedia !== undefined) {
    session.setTanMediaName(options.tanMedia);
  }
  const authenticated =
    setup ??
    (yield* nameTanMedium(session, progress)) ??
    (yield* authenticate(session, progress, options));
  const pass: PassResult =
    authenticated === undefined
      ? yield* fetchAccounts(
          session,
          loginWindow(
            yield* today,
            yield* readLastBookings(),
            options.historyFrom,
          ),
          waitForApproval(session, options),
        )
      : { accounts: [], answers: [], stop: undefined };
  const finishedAt = yield* nowIso;
  // A refusal or an approval nobody gave while reading the accounts blocks
  // syncs until the next login, as one during authentication does.
  const stopped =
    pass.stop === undefined ? undefined : stopOutcome(pass.stop, finishedAt);
  const ended: Ending = authenticated ??
    stopped ?? { outcome: 'ok', message: null };
  const method = session.selectedTanMethod();
  // A device name the bank called unknown is not kept, so the next login
  // asks for the list again.
  const unknownDevice = [...progress.answers, ...pass.answers].some(
    (answer) => answer.code === unknownDeviceCode,
  );
  const summary = yield* writeRun({
    id,
    kind: 'login',
    startedAt,
    finishedAt,
    outcome: ended.outcome,
    message: ended.message,
    answers: [...progress.answers, ...pass.answers],
    accounts: pass.accounts,
    events: [...progress.events, ...(stopped?.events ?? [])],
    connection:
      method === undefined
        ? undefined
        : {
            bankingInformation: session.bankingInformation(),
            tanMethodId: method.id,
            tanMediaName: unknownDevice ? undefined : session.tanMediaName(),
          },
  });
  return runReport({
    kind: 'login',
    outcome: ended.outcome,
    message: ended.message,
    accounts: pass.accounts,
    summary,
  });
});

// Stops at once while a sync talks to the bank, as kontor-login on prod-1 does.
export const runLogin = (options: LoginOptions) =>
  withBankLock(
    () => loginHoldingBankLock(options),
    new LoginRefusedError({
      message:
        'A sync or another kontor login is talking to the bank. Try again in a minute.',
    }),
  );
