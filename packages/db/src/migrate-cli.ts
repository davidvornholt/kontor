import process from 'node:process';
import { Effect } from 'effect';
import { createPool } from './connections.ts';
import { migrateDatabase } from './migrate.ts';

const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl === '') {
  throw new Error('DATABASE_URL is not set.');
}
const pool = createPool(databaseUrl);
try {
  await Effect.runPromise(migrateDatabase(pool));
} finally {
  await pool.end();
}
