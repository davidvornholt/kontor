import { isSqlError } from 'effect/sql/SqlError';

// The SQL client says only that a query failed and keeps PostgreSQL's own
// answer, such as `relation "sync_run" does not exist` before the first
// migration, in the cause. Whoever sets Kontor up needs that answer.
export const errorMessage = (error: { readonly message: string }): string => {
  if (!isSqlError(error)) {
    return error.message;
  }
  const { cause } = error.reason;
  const answer =
    typeof cause === 'object' && cause !== null && 'message' in cause
      ? cause.message
      : undefined;
  return typeof answer === 'string' && answer !== '' && answer !== error.message
    ? `${error.message}: ${answer}`
    : error.message;
};
