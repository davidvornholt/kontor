import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Duration, Effect, Result } from 'effect';
import { currentApprovalStatus } from '../../shared/approval-state';
import { simulatedPin } from '../../testing/bank-simulator/fixtures';
import { type Harness, startHarness } from '../../testing/harness';
import { testLogin } from '../../testing/login-options';
import { type LoginOptions, runLogin } from './login';
import { runSync } from './sync';

// What protects the user's online banking: three wrong PINs in a row lock it,
// so after one refusal Kontor contacts the bank again only when the user says
// so. An approval declined or left unanswered in the app, at any point of a
// login, stops syncing until the next login.

const timeoutMs = 60_000;

let harness: Harness;

beforeAll(async () => {
  harness = await startHarness('kontor_login_safety');
}, timeoutMs);

afterAll(async () => {
  await harness?.close();
}, timeoutMs);

const status = () => harness.run(currentApprovalStatus(), 'kontor_reader');

const refusedLogin = async (options: LoginOptions) => {
  const result = await harness.run(Effect.result(runLogin(options)));
  if (Result.isSuccess(result)) {
    throw new Error('Kontor logged in');
  }
  return result.failure;
};

describe('logins that do not go through', () => {
  // The first dialog asks for the SEPA account details after the login. They
  // only add to the accounts the bank's user parameters already list, so
  // lib-fints lets a dialog go on without them, as it must for banks that
  // refuse them in the first synchronisation. It does not do so while it
  // waits for an approval, so the bank answers again before that starts. The
  // login runs on a bank and a database of its own, because the tests below
  // start without a login.
  it(
    'logs in when the SEPA account details get no answer in the first dialog',
    async () => {
      const own = await startHarness('kontor_login_sepa');
      try {
        own.bank.controls.failMessagesWith('HKSPA');
        const { options, said } = testLogin();
        const report = await own.run(
          runLogin({
            ...options,
            say: (line) =>
              options.say(line).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    if (line.startsWith('Approve the request')) {
                      own.bank.controls.failMessagesWith(undefined);
                    }
                  }),
                ),
              ),
          }),
        );
        expect(report.outcome).toBe('ok');
        expect(said).toContain(
          'Approve the request in your pushTAN app; Kontor is waiting.',
        );
      } finally {
        await own.close();
      }
    },
    timeoutMs,
  );

  it(
    'gives up on an approval nobody gives in time',
    async () => {
      harness.bank.controls.approveAfterPolls(1_000_000);
      const { options, said } = testLogin({
        approvalTimeout: Duration.millis(200),
      });
      const report = await harness.run(runLogin(options));
      harness.bank.controls.approveAfterPolls(1);
      expect(report.outcome).toBe('approval_required');
      expect(said).toContain('No approval arrived in time.');
      expect(harness.bank.status().approvalValid).toBe(false);
      expect((await status()).approvalNeeded).toBe(true);
    },
    timeoutMs,
  );

  it(
    'ends the login when the user declines the push',
    async () => {
      harness.bank.controls.rejectApprovals(true);
      const { options } = testLogin();
      const report = await harness.run(runLogin(options));
      harness.bank.controls.rejectApprovals(false);
      expect(report.outcome).toBe('bank_rejected');
      expect(harness.bank.status().approvalValid).toBe(false);
      expect((await status()).reason).toBe('bank-rejected');
    },
    timeoutMs,
  );

  it(
    'refuses a second login after a refusal unless the user asks for one',
    async () => {
      const before = harness.bank.log.length;
      const { options } = testLogin();
      const refused = await refusedLogin(options);
      expect(refused._tag).toBe('LoginRefusedError');
      expect(refused.message).toContain('--retry-after-rejection');
      expect(harness.bank.log.length).toBe(before);
    },
    timeoutMs,
  );

  it(
    'logs in when the user retries',
    async () => {
      const { options } = testLogin({ retryAfterRejection: true });
      const report = await harness.run(runLogin(options));
      expect(report.outcome).toBe('ok');
      expect((await status()).reason).toBe('valid');
    },
    timeoutMs,
  );
});

describe('a wrong PIN', () => {
  it(
    'stops syncing after one refusal, so the bank never sees three',
    async () => {
      await harness.writePin('13579');
      const report = await harness.run(runSync());
      expect(report.outcome).toBe('bank_rejected');
      expect(harness.bank.status().wrongPinsInARow).toBe(1);
      expect(await status()).toMatchObject({
        approvalNeeded: true,
        reason: 'bank-rejected',
      });
      const before = harness.bank.log.length;
      for (const _ of [1, 2, 3]) {
        // biome-ignore lint/performance/noAwaitInLoops: the syncs run one after another, as the timer runs them.
        const skipped = await harness.run(runSync());
        expect(skipped.outcome).toBe('skipped');
        expect(skipped.message).toContain('the bank refused the last attempt');
      }
      const refused = await refusedLogin(testLogin().options);
      expect(refused._tag).toBe('LoginRefusedError');
      expect(harness.bank.log.length).toBe(before);
      expect(harness.bank.status()).toMatchObject({
        wrongPinsInARow: 1,
        locked: false,
      });
    },
    timeoutMs,
  );

  it('never puts the PIN in the bank log', () => {
    const logged = JSON.stringify(harness.bank.log);
    expect(logged).not.toContain(simulatedPin);
    expect(logged).not.toContain('13579');
  });

  it(
    'syncs again once the user fixed the PIN and logged in',
    async () => {
      await harness.writePin(simulatedPin);
      const { options } = testLogin({ retryAfterRejection: true });
      const login = await harness.run(runLogin(options));
      expect(login.outcome).toBe('ok');
      expect(harness.bank.status().wrongPinsInARow).toBe(0);
      expect((await harness.run(runSync())).outcome).toBe('ok');
    },
    timeoutMs,
  );

  it(
    'refuses a placeholder PIN before contacting the bank',
    async () => {
      await harness.writePin('REPLACE_WITH_FINTS_PIN');
      const before = harness.bank.log.length;
      const report = await harness.run(runSync());
      await harness.writePin(simulatedPin);
      expect(report.outcome).toBe('error');
      expect(report.message).toContain('placeholder');
      expect(harness.bank.log.length).toBe(before);
    },
    timeoutMs,
  );
});

describe('an approval the login asks for while it reads the accounts', () => {
  it(
    'stops syncing when the user declines it',
    async () => {
      harness.bank.controls.requireApprovalForStatements(true);
      harness.bank.controls.rejectApprovals(true);
      const report = await harness.run(runLogin(testLogin().options));
      harness.bank.controls.rejectApprovals(false);
      harness.bank.controls.requireApprovalForStatements(false);
      expect(report.outcome).toBe('bank_rejected');
      expect(await status()).toMatchObject({
        approvalNeeded: true,
        reason: 'bank-rejected',
      });
      const before = harness.bank.log.length;
      const sync = await harness.run(runSync());
      expect(sync.outcome).toBe('skipped');
      expect(harness.bank.log.length).toBe(before);
      expect(report.message).toContain('kontor login --retry-after-rejection');
    },
    timeoutMs,
  );

  it(
    'stops syncing when Kontor cannot check it',
    async () => {
      const retry = testLogin({ retryAfterRejection: true });
      expect((await harness.run(runLogin(retry.options))).outcome).toBe('ok');
      expect((await status()).approvalNeeded).toBe(false);
      harness.bank.controls.requireApprovalForStatements(true);
      harness.bank.controls.failStatusRequests(true);
      const { options, said } = testLogin();
      const report = await harness.run(runLogin(options));
      harness.bank.controls.failStatusRequests(false);
      harness.bank.controls.requireApprovalForStatements(false);
      expect(report.outcome).toBe('approval_required');
      expect(said.join('\n')).toContain('Checking the approval failed');
      expect(await status()).toMatchObject({
        approvalNeeded: true,
        reason: 'bank-asked',
      });
      const before = harness.bank.log.length;
      const sync = await harness.run(runSync());
      expect(sync.outcome).toBe('skipped');
      expect(harness.bank.log.length).toBe(before);
      expect(report.message).toContain('Run kontor login');
    },
    timeoutMs,
  );
});
