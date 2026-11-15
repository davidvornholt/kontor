import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createPool } from '@kontor/db/connections';
import { asRole } from '@kontor/db/testing';
import { Effect, Result } from 'effect';
import { simulatedPin } from '../../testing/bank-simulator/fixtures';
import { type Harness, startHarness } from '../../testing/harness';
import { testLogin } from '../../testing/login-options';
import { runLogin } from './login';
import type { RunReport } from './run-support';
import { runSync } from './sync';

// Syncs and logins that run at the same time. Each one decides from the
// archive whether it may contact the bank, so without one exclusive step for
// that decision and the bank contact, overlapping runs with a wrong PIN all
// decide yes and each send it: three wrong PINs lock online banking.

const timeoutMs = 60_000;

let harness: Harness;
// The test's own connections, as the database owner.
let pool: ReturnType<typeof createPool>;

beforeAll(async () => {
  harness = await startHarness('kontor_overlap');
  pool = createPool(harness.database.url);
}, timeoutMs);

afterAll(async () => {
  await pool?.end();
  await harness?.close();
}, timeoutMs);

const wrongPin = '13579';

// `kontor sync` as a process of its own, as the timer starts it. It runs in
// /tmp, so Bun loads no .env file from the checkout.
const syncProcess = () => {
  const { bank } = harness.settings;
  return Bun.spawn(['bun', `${import.meta.dir}/../../app/cli.ts`, 'sync'], {
    cwd: '/tmp',
    // Environment variable names, as podman passes them.
    env: Object.fromEntries([
      ['PATH', Bun.env.PATH ?? ''],
      ['DATABASE_URL', asRole(harness.database.url, 'kontor_sync')],
      ['KONTOR_FINTS_URL', bank.url],
      ['KONTOR_FINTS_BANK_CODE', bank.bankCode],
      ['KONTOR_FINTS_LOGIN_FILE', bank.loginFile],
      ['KONTOR_FINTS_PIN_FILE', bank.pinFile],
      ['KONTOR_FINTS_PRODUCT_ID_FILE', bank.productIdFile],
    ]),
    stdout: 'pipe',
    stderr: 'pipe',
  });
};

// Holds back every bank contact a run records, while reads go on, so the
// test can start several runs that are all past their checks before any
// reaches the bank. Without it the overlap depends on timing.
const holdBankContacts = async () => {
  const client = await pool.connect();
  await client.query('begin');
  await client.query('lock table bank_contact in share mode');
  return async () => {
    await client.query('commit');
    client.release();
  };
};

// Sessions of this test's database that wait for a table lock.
const waitingForLock = async (): Promise<number> => {
  const result = await pool.query<{ readonly n: number }>(
    "select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
  );
  return result.rows[0]?.n ?? 0;
};

const advisoryHere =
  "locktype = 'advisory' and database = (select oid from pg_database where datname = current_database())";

const until = async (
  done: () => Promise<boolean>,
  deadline = Date.now() + 10_000,
): Promise<void> => {
  if (await done()) {
    return;
  }
  if (Date.now() > deadline) {
    throw new Error('The runs did not get where the test needs them.');
  }
  await Bun.sleep(25);
  return until(done, deadline);
};

describe('runs that overlap', () => {
  it(
    'starts from a valid approval',
    async () => {
      const report = await harness.run(runLogin(testLogin().options));
      expect(report.outcome).toBe('ok');
    },
    timeoutMs,
  );

  it(
    'refuses a login while a sync talks to the bank',
    async () => {
      const release = await holdBankContacts();
      const sync = harness.run(runSync());
      const attempt = async () => {
        try {
          await until(async () => (await waitingForLock()) === 1);
          const before = harness.bank.log.length;
          const result = await harness.run(
            Effect.result(runLogin(testLogin().options)),
          );
          return { result, requests: harness.bank.log.length - before };
        } finally {
          await release();
        }
      };
      const { result: login, requests } = await attempt();
      expect(requests).toBe(0);
      expect((await sync).outcome).toBe('ok');
      if (Result.isSuccess(login)) {
        throw new Error('Kontor logged in during a sync');
      }
      expect(login.failure._tag).toBe('LoginRefusedError');
      expect(login.failure.message).toContain('talking to the bank');
    },
    timeoutMs,
  );

  it(
    'skips a sync while a login waits for an approval',
    async () => {
      harness.bank.controls.expireApproval();
      harness.bank.controls.approveAfterPolls(1);
      let during: RunReport | undefined;
      const { options } = testLogin({
        say: (line) =>
          line.startsWith('Approve')
            ? Effect.promise(async () => {
                during = await harness.run(runSync());
              })
            : Effect.void,
      });
      const login = await harness.run(runLogin(options));
      expect(login.outcome).toBe('ok');
      expect(during?.outcome).toBe('skipped');
      expect(during?.message).toContain('kontor login is talking to it');
      expect((await harness.run(runSync())).outcome).toBe('ok');
    },
    timeoutMs,
  );

  it(
    'lets only one of three overlapping syncs send a wrong PIN',
    async () => {
      await harness.writePin(wrongPin);
      const release = await holdBankContacts();
      const syncs = [syncProcess(), syncProcess(), syncProcess()];
      try {
        // Every sync either waits to record its bank contact or has ended.
        await until(
          async () =>
            (await waitingForLock()) +
              syncs.filter((sync) => sync.exitCode !== null).length ===
            syncs.length,
        );
      } finally {
        await release();
      }
      const reports = await Promise.all(
        syncs.map(async (sync) => {
          await sync.exited;
          return JSON.parse(await new Response(sync.stdout).text());
        }),
      );
      await harness.writePin(simulatedPin);
      expect(harness.bank.status()).toMatchObject({
        wrongPinsInARow: 1,
        locked: false,
      });
      expect(
        reports.map((report: RunReport) => report.outcome).toSorted(),
      ).toEqual(['bank_rejected', 'skipped', 'skipped']);
    },
    timeoutMs,
  );
});

describe('a sync whose lock session ends', () => {
  it(
    'stops before the bank if it has not recorded its contact yet',
    async () => {
      const login = testLogin({ retryAfterRejection: true });
      expect((await harness.run(runLogin(login.options))).outcome).toBe('ok');
      await harness.writePin(wrongPin);
      const release = await holdBankContacts();
      const syncs = [syncProcess()];
      try {
        await until(async () => (await waitingForLock()) === 1);
        // The lock's session dies, as when PostgreSQL ends one connection,
        // while the sync is past its status check.
        const advisoryLocks = async () => {
          const result = await pool.query<{ readonly n: number }>(
            `select count(*)::int as n from pg_locks where ${advisoryHere}`,
          );
          return result.rows[0]?.n ?? 0;
        };
        await pool.query(
          `select pg_terminate_backend(pid) from pg_locks where ${advisoryHere} and granted`,
        );
        await until(async () => (await advisoryLocks()) === 0);
        syncs.push(syncProcess());
        // Each sync either waits to record its bank contact or has ended.
        await until(
          async () =>
            (await waitingForLock()) +
              syncs.filter((sync) => sync.exitCode !== null).length ===
            syncs.length,
        );
      } finally {
        await release();
      }
      const [, second] = syncs;
      await Promise.all(syncs.map((sync) => sync.exited));
      await harness.writePin(simulatedPin);
      expect(harness.bank.status()).toMatchObject({
        wrongPinsInARow: 1,
        locked: false,
      });
      expect(
        JSON.parse(await new Response(second?.stdout).text()).outcome,
      ).toBe('bank_rejected');
    },
    timeoutMs,
  );
});
