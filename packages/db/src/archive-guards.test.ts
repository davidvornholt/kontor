import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import type pg from 'pg';
import { createPool } from './connections.ts';
import { asRole, createTestDatabase, type TestDatabase } from './testing.ts';

const timeoutMs = 30_000;
const runId = '00000000-0000-4000-8000-000000000001';

let database: TestDatabase;
let owner: pg.Pool;
let sync: pg.Pool;
let reader: pg.Pool;

beforeAll(async () => {
  database = await createTestDatabase('kontor_guards');
  owner = createPool(database.url);
  sync = createPool(asRole(database.url, 'kontor_sync'));
  reader = createPool(asRole(database.url, 'kontor_reader'));
  await sync.query(
    `insert into sync_run (id, kind, started_at, finished_at, outcome)
     values ($1, 'sync', now(), now(), 'ok')`,
    [runId],
  );
  await sync.query(
    `insert into account (iban, account_number, bank_code, currency, first_sync_run_id)
     values ('DE02120300000000202051', '202051', '12030000', 'EUR', $1)`,
    [runId],
  );
}, timeoutMs);

afterAll(async () => {
  await Promise.all([owner?.end(), sync?.end(), reader?.end()]);
  await database?.drop();
}, timeoutMs);

const archiveTables = [
  'sync_run',
  'approval_event',
  'account',
  'balance_observation',
  'bank_transaction',
  'bank_contact',
] as const;

describe('append-only archive', () => {
  it('rejects updates and deletes even from the owner', async () => {
    await expect(
      owner.query(`update account set holder = 'someone else'`),
    ).rejects.toThrow('append-only');
    await expect(owner.query('delete from sync_run')).rejects.toThrow(
      'append-only',
    );
  });

  it.each(archiveTables)('rejects truncating %s', async (table) => {
    await expect(owner.query(`truncate ${table} cascade`)).rejects.toThrow(
      'append-only',
    );
  });

  it('lets the sync role insert but not change archive rows', async () => {
    await expect(
      sync.query(`update sync_run set message = 'changed'`),
    ).rejects.toThrow('permission denied');
    await expect(sync.query('delete from account')).rejects.toThrow(
      'permission denied',
    );
  });

  it('lets the sync role keep the one bank connection row current', async () => {
    await sync.query(
      `insert into bank_connection (banking_information, updated_at)
       values ('{}', now())
       on conflict (id) do update set banking_information = excluded.banking_information`,
    );
    const updated = await sync.query(
      'update bank_connection set tan_method_id = 923 returning tan_method_id',
    );
    expect(updated.rows.map((row) => row.tan_method_id)).toEqual([923]);
    await expect(
      sync.query(
        `insert into bank_connection (id, banking_information, updated_at) values (2, '{}', now())`,
      ),
    ).rejects.toThrow('bank_connection_single_row');
  });
});

describe('read-only role', () => {
  it('reads the archive', async () => {
    const accounts = await reader.query('select iban from account');
    expect(accounts.rows).toEqual([{ iban: 'DE02120300000000202051' }]);
  });

  it.each(archiveTables)('cannot insert into %s', async (table) => {
    await expect(
      reader.query(`insert into ${table} default values`),
    ).rejects.toThrow('permission denied');
  });

  it('cannot see the bank connection state', async () => {
    await expect(reader.query('select * from bank_connection')).rejects.toThrow(
      'permission denied',
    );
  });
});
