import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Effect, Result } from 'effect';
import { runLogin } from '../features/sync/login';
import { type Harness, startHarness } from '../testing/harness';
import { testLogin } from '../testing/login-options';
import { runDoor } from './commands';
import { runPaymentDoor } from './payment-commands';

// The payment door against the simulated bank, running as the sync role as
// it would on the server, and the read-only agent door, which sees no payments.

const timeoutMs = 60_000;

let harness: Harness;

beforeAll(async () => {
  harness = await startHarness('kontor_payment_door');
  const report = await harness.run(runLogin(testLogin().options));
  if (report.outcome !== 'ok') {
    throw new Error(`The login failed: ${report.message}`);
  }
}, timeoutMs);

afterAll(async () => {
  await harness?.close();
}, timeoutMs);

const refusal = async (
  effect: ReturnType<typeof runDoor>,
  role: 'kontor_sync' | 'kontor_reader',
) => {
  const result = await harness.run(Effect.result(effect), role);
  if (Result.isSuccess(result)) {
    throw new Error('the command went through the door');
  }
  return result.failure.message;
};

describe('the payment door', () => {
  it('proposes a payment from an agent’s command line', async () => {
    const outcome = await harness.run(
      runPaymentDoor(
        "kontor propose-payment --invoice 'Rechnung 4711 der Stadtwerke' --payee 'Stadtwerke Köln' --iban 'DE02 3705 0198 0001 8020 57' --amount 89,99 --reference 'Rechnung 4711' --from DE15370501980001234567",
      ),
    );
    expect(outcome).toMatchObject({
      _tag: 'Json',
      value: {
        payment: {
          status: 'proposed',
          amount: '89.99',
          iban: 'DE02370501980001802057',
        },
      },
    });
  });

  it('serves no read or bank command', async () => {
    expect(
      await refusal(
        runPaymentDoor('transactions --text amazon'),
        'kontor_sync',
      ),
    ).toContain('not available through this door');
    expect(await refusal(runPaymentDoor('sync'), 'kontor_sync')).toContain(
      'not available through this door',
    );
  });

  it('is not reachable through the read-only door', async () => {
    expect(await refusal(runDoor('payments'), 'kontor_reader')).toContain(
      'not available through this door',
    );
  });
});
