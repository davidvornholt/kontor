import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Effect } from 'effect';
import { SqlClient } from 'effect/sql/SqlClient';
import { currentApprovalStatus } from '../../shared/approval-state';
import { pushTanMediaName } from '../../testing/bank-simulator/bank-parameters';
import { type Harness, startHarness } from '../../testing/harness';
import { testLogin } from '../../testing/login-options';
import { runLogin } from './login';

// The simulated bank, like a Sparkasse, refuses a dialog that names a pushTAN
// device it does not know with 9955, so a login has to learn the device's
// name before it asks for the approval.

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

const status = () => harness.run(currentApprovalStatus(), 'kontor_reader');

const refusedDeviceName = () =>
  harness.bank.log.filter((entry) => entry.answers.includes(9955)).length;

describe('the pushTAN device name', () => {
  it(
    'is asked from the bank before the first approval',
    async () => {
      const { options } = testLogin();
      harness.bank.controls.approveAfterPolls(1);
      const report = await harness.run(runLogin(options));
      expect(report.outcome).toBe('ok');
      expect(refusedDeviceName()).toBe(0);
      expect(await storedDeviceName()).toBe(pushTanMediaName);
    },
    timeoutMs,
  );

  it(
    'is refused when David names a device the bank does not know',
    async () => {
      harness.bank.controls.expireApproval();
      const { options } = testLogin({ tanMedia: 'Altes Handy' });
      const report = await harness.run(runLogin(options));
      expect(report.outcome).toBe('bank_rejected');
      expect(report.message).toContain('9955');
      expect((await status()).reason).toBe('bank-rejected');
    },
    timeoutMs,
  );

  it(
    'is asked again when the stored connection has none',
    async () => {
      // As after a login the bank refused for lacking the name.
      await harness.run(
        Effect.gen(function* () {
          const sql = yield* SqlClient;
          yield* sql`update bank_connection set tan_media_name = null`;
        }),
        'owner',
      );
      const refusals = refusedDeviceName();
      const { options } = testLogin({ retryAfterRejection: true });
      harness.bank.controls.approveAfterPolls(1);
      const report = await harness.run(runLogin(options));
      expect(report.outcome).toBe('ok');
      expect(refusedDeviceName()).toBe(refusals);
      expect(await storedDeviceName()).toBe(pushTanMediaName);
    },
    timeoutMs,
  );
});
