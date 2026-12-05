import type { ClientResponse, FinTSClient } from '@davidvornholt/lib-fints';
import { Effect } from 'effect';
import {
  type CallFailure,
  callFailure,
  StatementParseError,
} from './errors/errors';

// The calls of bank-session.ts to lib-fints, each turning what lib-fints
// reports into a value or a typed failure.

// Long enough to say what went wrong, too short to carry a whole response.
const maxErrorLength = 160;

export const errorText = (value: unknown): string =>
  (value instanceof Error ? value.message : String(value)).slice(
    0,
    maxErrorLength,
  );

// lib-fints reports a failed exchange with the bank (a network error, a
// timeout, a failing HTTP status, an unreadable answer) and an answer it
// could not process (statements that do not parse) as a response with
// `success: false` and an `error`, instead of throwing. It keeps each
// response of a dialog under the segment it answers, and a call returns only
// the one for its order, or for the login in synchronize(), even when a later
// message of the same dialog, such as the SEPA account details or the dialog
// end, failed. So every response of the dialog is checked, and the first
// error is thrown as its original error, which fails the request like any
// other. Read as a reply, a failed response would pass for a refusal or for
// an account without bookings.
type DialogResponses = {
  readonly currentDialog?: {
    readonly responses?: ReadonlyMap<string, ClientResponse>;
  };
};

const dialogError = (client: FinTSClient): ClientResponse['error'] => {
  // The dialog is private to lib-fints. Should a release move it, every call
  // fails here, and so do the tests, instead of failures going unnoticed.
  const responses = (client as unknown as DialogResponses).currentDialog
    ?.responses;
  if (responses === undefined) {
    throw new Error("lib-fints's dialog responses could not be read");
  }
  return [...responses.values()].find(
    (response) => response.error !== undefined,
  )?.error;
};

const throwIfFailed = (error: ClientResponse['error']): void => {
  if (error !== undefined) {
    throw error.cause ?? new Error(error.message);
  }
};

const unlessFailed = async <A extends ClientResponse>(
  client: FinTSClient,
  run: () => Promise<A>,
): Promise<A> => {
  const response = await run();
  throwIfFailed(response.error ?? dialogError(client));
  return response;
};

export const attempt = <A>(
  label: string,
  run: () => Promise<A>,
): Effect.Effect<A, CallFailure> =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      callFailure(`${label} failed: ${errorText(cause)}`, cause),
  });

export const call = <A extends ClientResponse>(
  client: FinTSClient,
  label: string,
  run: () => Promise<A>,
): Effect.Effect<A, CallFailure> =>
  attempt(label, () => unlessFailed(client, run));

// lib-fints decides a transfer step from the bank's answers itself: a lost
// answer once the bank has the order comes back with `outcomeUncertain`, one
// before that is thrown, and a lost answer to the dialog end after the bank
// accepted the transfer still counts as accepted. So only the step's own
// response is checked, which carries the error when the dialog failed before
// the order went out, as in the login.
export const transferCall = <A extends ClientResponse>(
  label: string,
  run: () => Promise<A>,
): Effect.Effect<A, CallFailure> =>
  attempt(label, async () => {
    const response = await run();
    throwIfFailed(response.error);
    return response;
  });

// A statement response's error comes from lib-fints's statement parsers
// when its cause is a CamtParsingError, or a SyntaxError from the MT940
// tokenizer. Nothing else in a statement call fails with either, and both
// come after the bank sent statements, so after it took the PIN. Any other
// failure stays a CallFailure.
const isStatementParseFailure = (cause: unknown): boolean =>
  cause instanceof SyntaxError ||
  (cause instanceof Error && cause.name === 'CamtParsingError');

export const statementCall = <A extends ClientResponse>(
  client: FinTSClient,
  label: string,
  run: () => Promise<A>,
): Effect.Effect<A, CallFailure | StatementParseError> =>
  Effect.tryPromise({
    try: () => unlessFailed(client, run),
    catch: (cause) =>
      isStatementParseFailure(cause)
        ? new StatementParseError({
            message: `${label}: the bank's statements could not be read: ${errorText(cause)}`,
          })
        : callFailure(`${label} failed: ${errorText(cause)}`, cause),
  });
