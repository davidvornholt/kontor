import { Effect } from 'effect';
import { SqlClient } from 'effect/sql/SqlClient';
import type { SqlError } from 'effect/sql/SqlError';
import type { Statement } from 'effect/sql/Statement';

// Sync and login each decide from the archive whether Kontor may contact the
// bank. Runs that decide at the same time all go ahead, because none has
// recorded its contact yet, and with a wrong PIN three of them lock online
// banking. So a run holds this lock from before it reads the approval status
// until it has recorded how the bank answered, and a run that finds it taken
// leaves the bank alone. It is a PostgreSQL session lock, so it covers every
// process on the archive and ends with the session of a run that dies.
//
// A session can also end while its run goes on, and then another run can
// take the lock. So a sync records its bank contact on the lock's own
// session: once that session is gone the record fails and the sync stops
// short of the bank, and once the record is in, it blocks every other sync
// whatever becomes of the lock.

// "kontor" in ASCII. Nothing else takes advisory locks on this database.
const bankLockKey = 0x6b_6f_6e_74_6f_72;

// Runs one statement on the session that holds the lock.
export type OnLockSession = <A>(
  statement: Statement<A>,
) => Effect.Effect<void, SqlError>;

export const withBankLock = <A, E, R, B, E2, R2>(
  run: (onLockSession: OnLockSession) => Effect.Effect<A, E, R>,
  busy: Effect.Effect<B, E2, R2>,
): Effect.Effect<A | B, E | E2 | SqlError, R | R2 | SqlClient> =>
  Effect.scoped(
    Effect.gen(function* () {
      const sql = yield* SqlClient;
      // A connection of its own, because the lock belongs to the session
      // and a pooled query may run on any connection.
      const connection = yield* sql.reserve;
      const [row] = yield* connection.executeValues(
        `select pg_try_advisory_lock(${bankLockKey})`,
        [],
      );
      if (row?.[0] !== true) {
        return yield* busy;
      }
      // The pool keeps the connection, so the lock must go before it does.
      // If unlocking fails, the session ends with the process.
      yield* Effect.addFinalizer(() =>
        Effect.ignore(
          connection.executeValues(
            `select pg_advisory_unlock(${bankLockKey})`,
            [],
          ),
        ),
      );
      return yield* run((statement) => {
        const [text, params] = statement.compile();
        return Effect.asVoid(connection.execute(text, params, undefined));
      });
    }),
  );
