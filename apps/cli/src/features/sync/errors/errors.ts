import { Schema } from 'effect';

// The bank settings or secrets are missing or unusable, or lib-fints could
// not be set up with them. Kontor did not contact the bank.
export class BankSetupError extends Schema.TaggedError<BankSetupError>()(
  'BankSetupError',
  { message: Schema.String },
) {}

// A bank request that failed after it may have reached the bank: the reply
// was lost or unreadable, or lib-fints gave up on it. Kontor does not know
// what the bank made of the request, including whether it took the PIN.
export class BankCallError extends Schema.TaggedError<BankCallError>()(
  'BankCallError',
  { message: Schema.String },
) {}

// A bank request that never reached the bank, such as when the bank's
// address did not resolve or the connection was refused.
export class BankUnreachableError extends Schema.TaggedError<BankUnreachableError>()(
  'BankUnreachableError',
  { message: Schema.String },
) {}

// The bank answered a statement continuation without refusing it, so it
// took the PIN, but the answer does not lead on: the same continuation mark
// again, or more portions than lib-fints follows.
export class BankReplyError extends Schema.TaggedError<BankReplyError>()(
  'BankReplyError',
  { message: Schema.String },
) {}

export type CallFailure = BankCallError | BankUnreachableError | BankReplyError;

// Errors Bun's fetch raises before it sends anything: the bank's address did
// not resolve, or no connection to it could be opened.
const notSentCodes: ReadonlySet<unknown> = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ENETUNREACH',
  'EHOSTUNREACH',
]);

// The errors lib-fints reports for such a continuation. Both come only after
// it decoded the bank's reply and found neither a 9xxx answer nor a request
// for approval in it.
const decodedReplyErrors = [
  'Bank sent the same continuation mark again',
  'Bank still announces more data (code 3040) after',
];

// lib-fints's BankCommunicationError carries the connection's error as its
// cause, if there is one.
const connectionError = (cause: Error): Error =>
  cause.name === 'BankCommunicationError' && cause.cause instanceof Error
    ? cause.cause
    : cause;

// Any other failure may come after the bank received the request, without
// Kontor learning what the bank made of it.
export const callFailure = (message: string, cause: unknown): CallFailure => {
  if (!(cause instanceof Error)) {
    return new BankCallError({ message });
  }
  const connection = connectionError(cause);
  if ('code' in connection && notSentCodes.has(connection.code)) {
    return new BankUnreachableError({
      message: `${message} (This request never reached the bank. Check KONTOR_FINTS_URL and the internet connection.)`,
    });
  }
  if (decodedReplyErrors.some((start) => cause.message.startsWith(start))) {
    return new BankReplyError({ message });
  }
  return new BankCallError({ message });
};

// The bank sent statements lib-fints could not read.
export class StatementParseError extends Schema.TaggedError<StatementParseError>()(
  'StatementParseError',
  { message: Schema.String },
) {}

// `kontor login` will not try again after the bank refused the last attempt
// until the user says so, because three wrong PINs lock online banking.
export class LoginRefusedError extends Schema.TaggedError<LoginRefusedError>()(
  'LoginRefusedError',
  { message: Schema.String },
) {}

// A payment that cannot be proposed, approved or cancelled as asked, such as
// an approval whose IBAN or amount differs from the proposal. Nothing reached
// the bank.
export class PaymentError extends Schema.TaggedError<PaymentError>()(
  'PaymentError',
  { message: Schema.String },
) {}
