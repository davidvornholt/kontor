import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Duration, Effect } from 'effect';
import { currentApprovalStatus } from '../../shared/approval-state';
import { Settings } from '../../shared/settings';
import { simulatedPin } from '../../testing/bank-simulator/fixtures';
import { type Harness, startHarness } from '../../testing/harness';
import { testLogin } from '../../testing/login-options';
import { runLogin } from './login';
import { runSync } from './sync';

// A sync that sent the PIN and never learned what the bank made of it may
// have used a wrong PIN, so the timer must not try again: three wrong PINs
// lock online banking. Only a failure Kontor knows happened before the bank
// saw anything, such as a refused connection, or after the bank took the
// PIN, such as statements it sent that Kontor cannot read, lets the next
// sync go ahead.

const timeoutMs = 60_000;

let harness: Harness;

beforeAll(async () => {
  harness = await startHarness('kontor_unclear_outcome');
}, timeoutMs);

afterAll(async () => {
  await harness?.close();
}, timeoutMs);

const status = () => harness.run(currentApprovalStatus(), 'kontor_reader');

const wrongPin = '13579';

const login = async () => {
  await harness.writePin(simulatedPin);
  return (await harness.run(runLogin(testLogin().options))).outcome;
};

// The next unattended sync, and how many requests it sent the bank.
const nextSync = async () => {
  const before = harness.bank.log.length;
  const report = await harness.run(runSync());
  return { report, requests: harness.bank.log.length - before };
};

const blocked = {
  report: { outcome: 'skipped' },
  requests: 0,
};

// A bank address nothing listens on.
const closedAddress = () => {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => new Response(''),
  });
  const url = `http://127.0.0.1:${server.port}/`;
  server.stop(true);
  return url;
};

const syncAt = (url: string) =>
  Effect.gen(function* () {
    const settings = yield* Settings;
    return yield* runSync().pipe(
      Effect.provideService(
        Settings,
        Settings.of({ ...settings, bank: { ...settings.bank, url } }),
      ),
    );
  });

describe('a sync whose bank contact ends without a clear answer', () => {
  it(
    'starts from a valid approval',
    async () => {
      expect(await login()).toBe('ok');
      expect((await status()).approvalNeeded).toBe(false);
    },
    timeoutMs,
  );

  it(
    'stops syncing after a reply Kontor cannot decode',
    async () => {
      await harness.writePin(wrongPin);
      harness.bank.controls.loseReplies('garbled');
      const report = await harness.run(runSync());
      harness.bank.controls.loseReplies('none');
      const next = await nextSync();
      expect(next).toMatchObject(blocked);
      expect(next.report.message).toContain('Run kontor login');
      expect(harness.bank.status().wrongPinsInARow).toBe(1);
      expect(await status()).toMatchObject({
        approvalNeeded: true,
        reason: 'outcome-unclear',
      });
      expect(report.outcome).toBe('error');
      expect(report.message).toContain('kontor login');
    },
    timeoutMs,
  );

  it(
    'syncs again after kontor login',
    async () => {
      expect(await login()).toBe('ok');
      expect((await harness.run(runSync())).outcome).toBe('ok');
    },
    timeoutMs,
  );

  it.each(['truncated', 'redirected'] as const)(
    'stops syncing after a %s reply',
    async (mode) => {
      await harness.writePin(wrongPin);
      harness.bank.controls.loseReplies(mode);
      const report = await harness.run(runSync());
      harness.bank.controls.loseReplies('none');
      expect(report.outcome).toBe('error');
      expect(await nextSync()).toMatchObject(blocked);
      expect(harness.bank.status().wrongPinsInARow).toBe(1);
      expect(await status()).toMatchObject({
        approvalNeeded: true,
        reason: 'outcome-unclear',
      });
      expect(await login()).toBe('ok');
    },
    timeoutMs,
  );

  it(
    'stops syncing after a run that died before it recorded the answer',
    async () => {
      await harness.writePin(wrongPin);
      harness.bank.controls.loseReplies('withheld');
      const died = harness.run(
        runSync().pipe(Effect.timeout(Duration.seconds(2))),
      );
      await expect(died).rejects.toThrow();
      harness.bank.controls.loseReplies('none');
      expect(await nextSync()).toMatchObject(blocked);
      expect(harness.bank.status().wrongPinsInARow).toBe(1);
      expect(await status()).toMatchObject({
        approvalNeeded: true,
        reason: 'outcome-unclear',
      });
      expect(await login()).toBe('ok');
    },
    timeoutMs,
  );

  it(
    'keeps syncing after a connection the bank never accepted',
    async () => {
      await harness.writePin(wrongPin);
      const before = harness.bank.log.length;
      const report = await harness.run(syncAt(closedAddress()));
      expect(report.outcome).toBe('error');
      expect(harness.bank.log.length).toBe(before);
      expect((await status()).approvalNeeded).toBe(false);
      await harness.writePin(simulatedPin);
      expect((await harness.run(runSync())).outcome).toBe('ok');
    },
    timeoutMs,
  );
});

describe('a sync whose statements Kontor cannot read', () => {
  it.each(['camt', 'mt940'] as const)(
    'keeps syncing after %s statements Kontor cannot read',
    async (format) => {
      harness.bank.controls.breakStatements(format);
      const before = harness.bank.log.length;
      const report = await harness.run(runSync());
      harness.bank.controls.breakStatements('none');
      expect(report.outcome).toBe('error');
      expect(report.message).toContain(
        "the bank's statements could not be read",
      );
      // lib-fints ends the dialog the unreadable reply came in.
      expect(harness.bank.log.slice(before).at(-1)?.segments).toContain(
        'HKEND',
      );
      expect(await status()).toMatchObject({
        approvalNeeded: false,
        lastSyncOutcome: 'error',
      });
      expect((await harness.run(runSync())).outcome).toBe('ok');
    },
    timeoutMs,
  );
});

// lib-fints reports a statement request whose answer is lost as a failed
// response without bank answers or statements, not as an error. Read as a
// reply, it would pass for the bank refusing the request or for an account
// without bookings, so the sync would not stop as for any other lost answer.
describe('a sync whose statement answer is lost', () => {
  it.each(['garbled', 'truncated', 'redirected'] as const)(
    'fails after a %s statement answer as after any lost answer',
    async (mode) => {
      expect(await login()).toBe('ok');
      harness.bank.controls.loseReplies(mode, { onlyForStatements: true });
      const report = await harness.run(runSync());
      harness.bank.controls.loseReplies('none');
      expect(report.outcome).toBe('error');
      expect(report.message).toContain('Statement request failed');
      expect(await nextSync()).toMatchObject(blocked);
      expect(await status()).toMatchObject({
        approvalNeeded: true,
        reason: 'outcome-unclear',
      });
    },
    timeoutMs,
  );
});

// lib-fints returns the answer to the order even when a later message of
// the same dialog got no answer. Kontor fails the request all the same.
describe('a bank contact whose later message gets no answer', () => {
  it(
    'fails a sync whose dialog end gets no answer',
    async () => {
      expect(await login()).toBe('ok');
      harness.bank.controls.failMessagesWith('HKEND');
      const report = await harness.run(runSync());
      harness.bank.controls.failMessagesWith(undefined);
      expect(report.outcome).toBe('error');
      expect(report.message).toContain('503');
    },
    timeoutMs,
  );
});
