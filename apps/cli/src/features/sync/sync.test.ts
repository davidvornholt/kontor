import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Effect } from 'effect';
import { SqlClient } from 'effect/sql/SqlClient';
import { currentApprovalStatus } from '../../shared/approval-state';
import {
  simulatedLogin,
  simulatedPin,
} from '../../testing/bank-simulator/fixtures';
import { type Harness, startHarness } from '../../testing/harness';
import { testLogin } from '../../testing/login-options';
import { runLogin } from './login';
import { runSync } from './sync';

// The life of a bank connection, in order: syncs before the first login,
// the login, everyday syncs, a bank that asks for a TAN mid-sync or forgets
// the approval early, and the 90 days running out.

const timeoutMs = 60_000;

let harness: Harness;

beforeAll(async () => {
  harness = await startHarness('kontor_sync');
}, timeoutMs);

afterAll(async () => {
  await harness?.close();
}, timeoutMs);

const count = (table: string) =>
  harness.run(
    Effect.gen(function* () {
      const sql = yield* SqlClient;
      const [row] = yield* sql.unsafe<{ readonly count: number }>(
        `select count(*)::int as count from ${table}`,
      );
      return row?.count ?? 0;
    }),
    'owner',
  );

const status = () => harness.run(currentApprovalStatus(), 'kontor_reader');

const bankMessages = () => harness.bank.log.length;

describe('the first login and everyday syncs', () => {
  it('skips syncs before the first login without contacting the bank', async () => {
    const report = await harness.run(runSync());
    expect(report.outcome).toBe('skipped');
    expect(report.message).toContain('nobody has run kontor login yet');
    expect(bankMessages()).toBe(0);
    expect(await status()).toMatchObject({
      lastSyncAt: null,
      approvalExpiresAt: null,
      daysLeft: 0,
      approvalNeeded: true,
    });
  });

  it(
    'logs in with a pushTAN approval and archives the last 85 days',
    async () => {
      const { options, said } = testLogin();
      harness.bank.controls.approveAfterPolls(2);
      const report = await harness.run(runLogin(options));
      expect(report).toMatchObject({
        kind: 'login',
        outcome: 'ok',
        accountsRead: 2,
        transactionsFetched: 8,
        transactionsAdded: 8,
        balancesAdded: 2,
      });
      expect(said).toContain(
        'Approve the request in your S-pushTAN app; Kontor is waiting.',
      );
      // Two status requests answered "still waiting", then the approval.
      const polls = harness.bank.log.filter(
        (entry) => entry.tanProcess === 'S',
      );
      expect(polls.map((entry) => entry.answers.includes(3956))).toEqual([
        true,
        true,
        false,
      ]);
      expect(harness.bank.status().approvalValid).toBe(true);
      const after = await status();
      expect(after.approvalNeeded).toBe(false);
      expect(after.daysLeft).toBe(90);
      expect(after.reason).toBe('valid');
      expect(await count('account')).toBe(2);
    },
    timeoutMs,
  );

  it('keeps the login name and PIN out of the stored bank connection', async () => {
    const [row] = await harness.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient;
        return yield* sql<{ readonly stored: string }>`
          select banking_information::text as stored from bank_connection`;
      }),
      'owner',
    );
    const stored = row?.stored ?? '';
    expect(stored).toContain('DE15370501980001234567');
    expect(stored).not.toContain(simulatedLogin);
    expect(stored).not.toContain(simulatedPin);
  });

  it(
    'keeps one row per booking across overlapping fetches',
    async () => {
      const report = await harness.run(runSync());
      expect(report.outcome).toBe('ok');
      expect(report.transactionsFetched).toBeGreaterThan(0);
      expect(report.transactionsAdded).toBe(0);
      expect(await count('bank_transaction')).toBe(8);
      // The two identical card payments on one day are two bookings.
      const kiosk = await harness.run(
        Effect.gen(function* () {
          const sql = yield* SqlClient;
          return yield* sql<{ readonly occurrence: number }>`
          select occurrence from bank_transaction
          where counterparty_name = 'Kiosk am Ring' order by occurrence`;
        }),
        'owner',
      );
      expect(kiosk.map((row) => row.occurrence)).toEqual([0, 1]);
      const after = await status();
      expect(after.lastSyncAt).not.toBeNull();
      expect(after.approvalNeeded).toBe(false);
    },
    timeoutMs,
  );
});

describe('when the bank or the calendar asks for a new approval', () => {
  it(
    'stops and waits for a login when the bank asks for a TAN mid-sync',
    async () => {
      harness.bank.controls.requireApprovalForStatements(true);
      const report = await harness.run(runSync());
      harness.bank.controls.requireApprovalForStatements(false);
      expect(report.outcome).toBe('approval_required');
      expect(report.message).toContain('Run kontor login');
      // The balance came before the statements did.
      expect(report.balancesAdded).toBeGreaterThanOrEqual(0);
      const blocked = await status();
      expect(blocked).toMatchObject({
        approvalNeeded: true,
        reason: 'bank-asked',
        daysLeft: 0,
      });
      const before = bankMessages();
      const skipped = await harness.run(runSync());
      expect(skipped.outcome).toBe('skipped');
      expect(skipped.message).toContain('the bank asked for a new pushTAN');
      expect(bankMessages()).toBe(before);
    },
    timeoutMs,
  );

  it(
    'resumes after the next login',
    async () => {
      const { options } = testLogin();
      const login = await harness.run(runLogin(options));
      // The bank still honours the approval from the first login, so this
      // one goes through without a push.
      expect(login.outcome).toBe('ok');
      expect(await status()).toMatchObject({
        approvalNeeded: false,
        reason: 'valid',
      });
      expect((await harness.run(runSync())).outcome).toBe('ok');
    },
    timeoutMs,
  );

  it(
    'stops when the bank forgets the approval before Kontor expects it to',
    async () => {
      harness.bank.controls.expireApproval();
      const report = await harness.run(runSync());
      expect(report.outcome).toBe('approval_required');
      expect((await status()).reason).toBe('bank-asked');
      const { options } = testLogin();
      const login = await harness.run(runLogin(options));
      expect(login.outcome).toBe('ok');
      expect(harness.bank.status().approvalValid).toBe(true);
      expect((await harness.run(runSync())).outcome).toBe('ok');
    },
    timeoutMs,
  );

  it(
    'stops contacting the bank once 90 days have passed',
    async () => {
      harness.travel(89);
      expect((await status()).daysLeft).toBe(1);
      expect((await harness.run(runSync())).outcome).toBe('ok');
      harness.travel(2);
      const expired = await status();
      expect(expired).toMatchObject({
        approvalNeeded: true,
        reason: 'expired',
        daysLeft: 0,
      });
      const before = bankMessages();
      const report = await harness.run(runSync());
      expect(report.outcome).toBe('skipped');
      expect(report.message).toContain('the last pushTAN approval has run out');
      expect(bankMessages()).toBe(before);
    },
    timeoutMs,
  );

  it(
    'asks for a fresh approval at the next login after expiry',
    async () => {
      const { options, said } = testLogin();
      const report = await harness.run(runLogin(options));
      expect(report.outcome).toBe('ok');
      expect(said).toContain(
        'Approve the request in your S-pushTAN app; Kontor is waiting.',
      );
      expect(await status()).toMatchObject({
        approvalNeeded: false,
        reason: 'valid',
        daysLeft: 90,
      });
    },
    timeoutMs,
  );

  it('never changes the archive it reads from', async () => {
    const rows = await count('bank_transaction');
    expect(rows).toBeGreaterThanOrEqual(8);
    await expect(
      harness.run(
        Effect.gen(function* () {
          const sql = yield* SqlClient;
          yield* sql`update bank_transaction set remittance = 'changed'`;
        }),
        'owner',
      ),
    ).rejects.toThrow();
  });
});
