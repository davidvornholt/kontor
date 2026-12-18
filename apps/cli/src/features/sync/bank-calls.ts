import type { ClientResponse } from '@davidvornholt/lib-fints';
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
// `success: false` and an `error`, instead of throwing, also when a later
// message of the same dialog failed, but not the dialog end or the SEPA
// account details of a synchronisation, which only add data. The error is thrown as its original error, which fails the
// request like any other. Read as a reply, a failed response would pass for a
// refusal or for an account without bookings.
const unlessFailed = async <A extends ClientResponse>(
  run: () => Promise<A>,
): Promise<A> => {
  const response = await run();
  if (response.error !== undefined) {
    throw response.error.cause ?? new Error(response.error.message);
  }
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
  label: string,
  run: () => Promise<A>,
): Effect.Effect<A, CallFailure> => attempt(label, () => unlessFailed(run));

// A transfer step reports what became of the transfer itself: once the order
// went out, a lost answer comes back with `outcomeUncertain` and its cause in
// `error`, which the payment path records as unclear together with the payee
// check. A failed response without it failed before the order went out, as in
// the login, and fails the request like any other.
export const transferCall = <
  A extends ClientResponse & { readonly outcomeUncertain: boolean },
>(
  label: string,
  run: () => Promise<A>,
): Effect.Effect<A, CallFailure> =>
  attempt(label, async () => {
    const response = await run();
    return response.outcomeUncertain
      ? response
      : unlessFailed(async () => response);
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
  label: string,
  run: () => Promise<A>,
): Effect.Effect<A, CallFailure | StatementParseError> =>
  Effect.tryPromise({
    try: () => unlessFailed(run),
    catch: (cause) =>
      isStatementParseFailure(cause)
        ? new StatementParseError({
            message: `${label}: the bank's statements could not be read: ${errorText(cause)}`,
          })
        : callFailure(`${label} failed: ${errorText(cause)}`, cause),
  });
