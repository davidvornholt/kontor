import { isSqlError } from 'effect/sql/SqlError';

// The SQL client says only that a query failed and keeps PostgreSQL's own
// answer, such as `relation "sync_run" does not exist` before the first
// migration, in the cause. Whoever sets Kontor up needs that answer.
const insufficientPrivilege = '42501';

const hint = (cause: object): string =>
  'code' in cause && cause.code === insufficientPrivilege
    ? ' (login, sync and payments need the database role kontor_sync. With the Compose setup, run them with kontor-bank instead of kontor.)'
    : '';

export const errorMessage = (error: { readonly message: string }): string => {
  if (!isSqlError(error)) {
    return error.message;
  }
  const { cause } = error.reason;
  if (typeof cause !== 'object' || cause === null || !('message' in cause)) {
    return error.message;
  }
  const answer = cause.message;
  return typeof answer === 'string' && answer !== '' && answer !== error.message
    ? `${error.message}: ${answer}${hint(cause)}`
    : error.message;
};
