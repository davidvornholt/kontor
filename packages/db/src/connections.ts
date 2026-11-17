/**
 * The database connections a process opens, configured in one place.
 *
 * Migrations use a `pg` pool, because Drizzle's migrator runs on
 * node-postgres. Queries use the Effect SQL client, which speaks the Postgres
 * wire protocol itself and opens a pool of its own. Both pools stay small:
 * CLI runs are short, and the web page has a single reader.
 *
 * Whoever creates a pool closes it: `pool.end()` for the `pg` pool, and the
 * scope the layer was built in for the Effect client.
 */

import { PgClient } from '@effect/sql-pg';
import { Cause, Effect, type Layer, Redacted, String as Str } from 'effect';
import type { SqlClient } from 'effect/sql/SqlClient';
import type { SqlError } from 'effect/sql/SqlError';
import pg from 'pg';

import { preservePostgresDates } from './postgres-date.ts';

const pgPoolSize = 2;
const sqlClientPoolSize = 2;
const idleTimeout = '10 seconds';

/**
 * The `pg` pool. pg emits an idle connection's failure on the pool, and an
 * unhandled 'error' event is fatal, so this listener keeps it visible rather
 * than fatal.
 */
export const createPool = (connectionString: string): pg.Pool => {
  preservePostgresDates();
  const pool = new pg.Pool({ connectionString, max: pgPoolSize });
  pool.on('error', (error) => {
    Effect.runSync(
      Effect.logError(
        'Postgres pool error on an idle client.',
        Cause.die(error),
      ),
    );
  });
  return pool;
};

/**
 * The Effect SQL client and its pool. Building the layer opens no connection,
 * and closing the scope it was built in closes the pool. Column names are
 * snake_case in the database and camelCase in TypeScript; the client
 * translates identifiers it writes and result rows it reads, but leaves JSON
 * values alone, because their keys are the ones lib-fints uses.
 */
export const pgClientLayer = (
  connectionString: string,
): Layer.Layer<PgClient.PgClient | SqlClient, SqlError> =>
  PgClient.layer({
    url: Redacted.make(connectionString),
    maxConnections: sqlClientPoolSize,
    idleTimeout,
    transformQueryNames: Str.camelToSnake,
    transformResultNames: Str.snakeToCamel,
    transformJson: false,
  });
