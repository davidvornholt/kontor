import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/node-postgres';
import { PgDialect } from 'drizzle-orm/pg-core';
import { Effect, Schema } from 'effect';
import type { Pool } from 'pg';

export class DatabaseMigrationError extends Schema.TaggedError<DatabaseMigrationError>()(
  'DatabaseMigrationError',
  { message: Schema.String, cause: Schema.Defect() },
) {}

export const migrationFolder = decodeURIComponent(
  new URL('../drizzle', import.meta.url).pathname,
);

/** Applies every committed migration that has not run yet. */
export const migrateDatabase = (pool: Pool) =>
  Effect.tryPromise({
    try: async () => {
      const database = drizzle(pool);
      const session = database._.session as unknown as Parameters<
        PgDialect['migrate']
      >[1];
      await new PgDialect().migrate(
        readMigrationFiles({ migrationsFolder: migrationFolder }),
        session,
        { migrationsFolder: migrationFolder },
      );
    },
    catch: (cause) =>
      new DatabaseMigrationError({
        message: 'The Kontor database migrations failed.',
        cause,
      }),
  });
