import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Effect } from 'effect';
import { SqlClient } from 'effect/sql/SqlClient';
import { currentApprovalStatus } from '../../shared/approval-state';
import {
  defaultTanMedia,
  pushTanMediaName,
} from '../../testing/bank-simulator/bank-parameters';
import { type Harness, startHarness } from '../../testing/harness';
import { testLogin } from '../../testing/login-options';
import { runLogin } from './login';
import { runSync } from './sync';

// The simulated bank, like some real ones, refuses a dialog that names a pushTAN
// device it does not know with 9955, so a login has to learn the device's
// name before it asks for the approval. It lists the devices only in a dialog
// whose approval request refers to that list, and refuses one without strong
// authentication with 9075.

const timeoutMs = 60_000;

let harness: Harness;

beforeAll(async () => {
  harness = await startHarness('kontor_tan_media');
}, timeoutMs);

afterAll(async () => {
  await harness?.close();
}, timeoutMs);

const storedDeviceName = async () => {
  const [row] = await harness.run(
    Effect.gen(function* () {
      const sql = yield* SqlClient;
      return yield* sql<{ readonly name: string | null }>`
        select tan_media_name as name from bank_connection`;
    }),
    'owner',
  );
  return row?.name;
};

// As a connection stored before Kontor learned the name.
const forgetDeviceName = () =>
  harness.run(
    Effect.gen(function* () {
      const sql = yield* SqlClient;
      yield* sql`update bank_connection set tan_media_name = null`;
    }),
    'owner',
  );

// As parameters stored before the bank said which accounts are SEPA accounts,
// which makes lib-fints ask for the SEPA details in the next dialog.
const forgetSepaDetails = () =>
  harness.run(
    Effect.gen(function* () {
      const sql = yield* SqlClient;
      yield* sql`
        update bank_connection set banking_information = jsonb_set(
          banking_information,
          '{upd,bankAccounts}',
          (select jsonb_agg(account - 'isSepaAccount')
             from jsonb_array_elements(banking_information->'upd'->'bankAccounts') account))`;
    }),
    'owner',
  );

const status = () => harness.run(currentApprovalStatus(), 'kontor_reader');

const refusedDeviceName = () =>
  harness.bank.log.filter((entry) => entry.answers.includes(9955)).length;

// Answer 3955: the bank sent an approval request to the device.
const approvalRequests = () =>
  harness.bank.log.filter((entry) => entry.answers.includes(3955)).length;

const refusedInDeviceDialog = () =>
  harness.bank.log.filter((entry) => entry.answers.includes(9010)).length;

const refusedAsOutdated = () =>
  harness.bank.log.filter((entry) => entry.answers.includes(9075)).length;

describe('the pushTAN device name', () => {
  it(
    'is asked from the bank before the first approval',
    async () => {
      const { options } = testLogin();
      harness.bank.controls.approveAfterPolls(1);
      const report = await harness.run(runLogin(options));
      expect(report.outcome).toBe('ok');
      expect(refusedDeviceName()).toBe(0);
      expect(refusedAsOutdated()).toBe(0);
      expect(await storedDeviceName()).toBe(pushTanMediaName);
    },
    timeoutMs,
  );

  it(
    'keeps syncs from contacting the bank while it is unknown',
    async () => {
      await forgetDeviceName();
      expect((await status()).approvalNeeded).toBe(false);
      const before = harness.bank.log.length;
      const report = await harness.run(runSync());
      expect(report.outcome).toBe('skipped');
      expect(report.message).toContain('pushTAN device');
      expect(harness.bank.log.length).toBe(before);
    },
    timeoutMs,
  );

  it(
    'stops the login when the bank lists several active devices',
    async () => {
      harness.bank.controls.setTanMedia([
        { name: pushTanMediaName, status: 1 },
        { name: 'iPad', status: 1 },
      ]);
      const requests = approvalRequests();
      const { options } = testLogin();
      const report = await harness.run(runLogin(options));
      harness.bank.controls.setTanMedia(defaultTanMedia);
      expect(report.outcome).toBe('error');
      expect(report.message).toContain('--tan-media');
      expect(approvalRequests()).toBe(requests);
      expect(await storedDeviceName()).toBeNull();
    },
    timeoutMs,
  );

  it(
    'is not kept when the bank does not know it',
    async () => {
      harness.bank.controls.expireApproval();
      const { options } = testLogin({ tanMedia: 'Altes Handy' });
      const report = await harness.run(runLogin(options));
      expect(report.outcome).toBe('bank_rejected');
      expect(report.message).toContain('9955');
      expect((await status()).reason).toBe('bank-rejected');
      expect(await storedDeviceName()).toBeNull();
    },
    timeoutMs,
  );

  it(
    'is asked again on the retry, skipping devices that are not active',
    async () => {
      harness.bank.controls.setTanMedia([
        { name: 'Altes Handy', status: 2 },
        { name: pushTanMediaName, status: 1 },
      ]);
      const refusals = refusedDeviceName();
      const { options } = testLogin({ retryAfterRejection: true });
      harness.bank.controls.approveAfterPolls(1);
      const report = await harness.run(runLogin(options));
      harness.bank.controls.setTanMedia(defaultTanMedia);
      expect(report.outcome).toBe('ok');
      expect(refusedDeviceName()).toBe(refusals);
      expect(await storedDeviceName()).toBe(pushTanMediaName);
    },
    timeoutMs,
  );

  it(
    'is asked in a dialog of its own, even when other details are missing',
    async () => {
      await forgetDeviceName();
      await forgetSepaDetails();
      const { options } = testLogin();
      harness.bank.controls.approveAfterPolls(1);
      const report = await harness.run(runLogin(options));
      expect(report.outcome).toBe('ok');
      expect(refusedInDeviceDialog()).toBe(0);
      expect(await storedDeviceName()).toBe(pushTanMediaName);
    },
    timeoutMs,
  );
});
