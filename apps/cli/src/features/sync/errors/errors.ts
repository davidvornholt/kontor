import { Schema } from 'effect';

// The bank settings or secrets are missing or unusable, or lib-fints could
// not be set up with them. Kontor did not contact the bank.
export class BankSetupError extends Schema.TaggedError<BankSetupError>()(
  'BankSetupError',
  { message: Schema.String },
) {}

// A bank request failed before the bank answered, such as a network error.
export class BankCallError extends Schema.TaggedError<BankCallError>()(
  'BankCallError',
  { message: Schema.String },
) {}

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
