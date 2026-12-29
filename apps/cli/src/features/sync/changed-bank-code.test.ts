import { afterAll, beforeAll, expect, it } from 'bun:test';
import { Effect } from 'effect';
import { currentApprovalStatus } from '../../shared/approval-state';
import { Settings } from '../../shared/settings';
import { type Harness, startHarness } from '../../testing/harness';
import { testLogin } from '../../testing/login-options';
import { runLogin } from './login';
import { runSync } from './sync';

const timeoutMs = 60_000;

let harness: Harness;

beforeAll(async () => {
  harness = await startHarness('kontor_changed_bank_code');
}, timeoutMs);

afterAll(async () => {
  await harness?.close();
}, timeoutMs);

it(
  'fails a sync whose bank code changed since the login, and recovers when it is corrected',
  async () => {
    await harness.run(runLogin(testLogin().options));
    const before = await harness.run(currentApprovalStatus(), 'kontor_reader');
    const messages = harness.bank.log.length;
    const { settings } = harness;
    const report = await harness.run(
      runSync().pipe(
        Effect.provideService(Settings, {
          ...settings,
          bank: { ...settings.bank, bankCode: '99999999' },
        }),
      ),
    );
    expect(report.outcome).toBe('error');
    expect(report.message).toContain('KONTOR_FINTS_BANK_CODE');
    expect(harness.bank.log.length).toBe(messages);
    expect(
      await harness.run(currentApprovalStatus(), 'kontor_reader'),
    ).toMatchObject({
      lastSyncAt: before.lastSyncAt,
      lastSyncOutcome: 'error',
    });
    expect(await harness.run(runSync())).toMatchObject({
      outcome: 'ok',
      accountsRead: 2,
    });
  },
  timeoutMs,
);
