/**
 * Test databases: each test file gets a freshly migrated database of its
 * own and drops it afterwards, so tests never see each other's rows and the
 * append-only triggers never get in the way of cleanup.
 */

import { join } from 'node:path';
import process from 'node:process';
import { Effect } from 'effect';
import { createPool } from './connections.ts';
import { migrateDatabase } from './migrate.ts';

export type ArchiveRole = 'kontor_sync' | 'kontor_reader';

// The connecting user must be a superuser or a member of the roles, as the
// dev and CI database users are.
export const testDatabaseUrl = (): string => {
  const configured = process.env.DATABASE_URL;
  if (configured !== undefined && configured !== '') {
    return configured;
  }
  const loaded = Bun.spawnSync([
    process.execPath,
    `--env-file=${join(process.cwd(), '.env.local')}`,
    '-e',
    'process.stdout.write(process.env.DATABASE_URL ?? "")',
  ]);
  const fromFile = loaded.exitCode === 0 ? loaded.stdout.toString() : '';
  if (fromFile === '') {
    throw new Error(
      'DATABASE_URL is required for database tests; run `just dev-env-generate` and `just dev-db-start`.',
    );
  }
  return fromFile;
};

/** The same database, with every session switched to `role` at startup. */
export const asRole = (url: string, role: ArchiveRole): string => {
  const withRole = new URL(url);
  withRole.searchParams.set('options', `-c role=${role}`);
  return withRole.toString();
};

export type TestDatabase = {
  readonly url: string;
  readonly drop: () => Promise<void>;
};

// Roles belong to the whole cluster, and test files in different packages
// migrate at the same time. On a fresh cluster, as in CI, two migrations can
// both find a role missing and both create it, so the loser fails. Creating
// the roles here first, tolerating a concurrent creation, leaves the
// migration nothing to create.
const ensureArchiveRoles = async (
  admin: ReturnType<typeof createPool>,
): Promise<void> => {
  await admin.query(`
    do $$
    begin
      begin
        create role kontor_sync nologin;
      exception
        when duplicate_object or unique_violation then null;
      end;
      begin
        create role kontor_reader nologin;
      exception
        when duplicate_object or unique_violation then null;
      end;
    end
    $$`);
};

/**
 * Readies a new, empty database on a test server: creates the cluster's
 * archive roles if they are missing, then migrates the database.
 */
export const prepareTestDatabase = async (url: string): Promise<void> => {
  const pool = createPool(url);
  try {
    await ensureArchiveRoles(pool);
    await Effect.runPromise(migrateDatabase(pool));
  } finally {
    await pool.end();
  }
};

export const createTestDatabase = async (
  prefix: string,
): Promise<TestDatabase> => {
  const adminUrl = testDatabaseUrl();
  const admin = createPool(adminUrl);
  const name = `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`;
  await admin.query(`create database "${name}"`);
  const target = new URL(adminUrl);
  target.pathname = `/${name}`;
  const url = target.toString();
  await prepareTestDatabase(url);
  return {
    url,
    drop: async () => {
      try {
        await admin.query(`drop database "${name}" with (force)`);
      } finally {
        await admin.end();
      }
    },
  };
};
