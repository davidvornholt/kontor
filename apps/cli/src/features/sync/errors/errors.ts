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

// Errors Bun's fetch raises before it sends anything: the bank's address did
// not resolve, or no connection to it could be opened. Any other failure may
// come after the bank received the request.
const notSentCodes: ReadonlySet<unknown> = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ENETUNREACH',
  'EHOSTUNREACH',
]);

export const callFailure = (
  message: string,
  cause: unknown,
): BankCallError | BankUnreachableError =>
  cause instanceof Error && 'code' in cause && notSentCodes.has(cause.code)
    ? new BankUnreachableError({ message })
    : new BankCallError({ message });

// The bank sent statements lib-fints could not read.
export class StatementParseError extends Schema.TaggedError<StatementParseError>()(
  'StatementParseError',
  { message: Schema.String },
) {}

// `kontor login` will not try again after the bank refused the last attempt
// until David says so, because three wrong PINs lock online banking.
export class LoginRefusedError extends Schema.TaggedError<LoginRefusedError>()(
  'LoginRefusedError',
  { message: Schema.String },
) {}
