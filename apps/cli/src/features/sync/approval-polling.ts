import { Clock, Duration, Effect } from 'effect';
import type { BankSession, Reply } from './bank-session';
import type { Approver, CallError } from './fetch';

// How `kontor login` waits for David's pushTAN approvals.

export type PollOptions = {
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

// Polls the bank at the pace its parameters ask for until David approves,
// declines, or the time runs out.
const pollForApproval = (
  session: BankSession,
  options: PollOptions,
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
      if (
        current._tag !== 'ApprovalRequested' ||
        current.reference !== reference
      ) {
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

// Another approval the bank asks for, as for the next page of statements
// after it approved the order, gets its own prompt and polls. When a status
// request fails, Kontor cannot tell whether David approved, so the approval
// counts as not given and blocks syncs until the next login.
export const waitForApproval =
  (session: BankSession, options: PollOptions): Approver =>
  (reply, poll) =>
    pollForApproval(session, options)(reply, poll).pipe(
      Effect.flatMap((current) =>
        current._tag === 'ApprovalRequested' &&
        current.reference !==
          (reply._tag === 'ApprovalRequested' ? reply.reference : undefined)
          ? waitForApproval(session, options)(current, poll)
          : Effect.succeed(current),
      ),
      Effect.catchTag(
        ['BankCallError', 'BankUnreachableError', 'BankReplyError'],
        (error) =>
          options
            .say(`Checking the approval failed: ${error.message}`)
            .pipe(Effect.as(reply)),
      ),
    );
