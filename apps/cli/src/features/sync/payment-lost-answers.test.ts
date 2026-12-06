import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import {
  approve,
  harness,
  propose,
  resetPaymentBank,
  startPaymentHarness,
  status,
  timeoutMs,
} from './payment-testing';

// A payment whose bank answer is lost, against the simulated bank. The
// transfer dialog's login stops syncs, so it runs last.

beforeAll(() => startPaymentHarness('kontor_payment_answers'), timeoutMs);
beforeEach(resetPaymentBank);
afterAll(() => harness?.close(), timeoutMs);

describe('a payment whose bank answer is lost', () => {
  // lib-fints counts a transfer the bank accepted as accepted, also when the
  // answer to the dialog end is lost after it.
  it('counts a transfer the bank accepted as executed when the dialog end gets no answer', async () => {
    const payment = await propose();
    const transfers = harness.bank.transfers.length;
    harness.bank.controls.failMessagesWith('HKEND');
    const { result } = await approve(payment);
    harness.bank.controls.failMessagesWith(undefined);
    expect(result).toMatchObject({ status: 'executed' });
    expect(harness.bank.transfers.length).toBe(transfers + 1);
  });

  // lib-fints reports a lost answer once the bank has the order as an
  // uncertain outcome. The PIN went through before, so syncs go on.
  it('reports a lost pushTAN status answer as unclear', async () => {
    harness.bank.controls.failStatusRequests(true);
    const payment = await propose();
    const transfers = harness.bank.transfers.length;
    const { result } = await approve(payment);
    harness.bank.controls.failStatusRequests(false);
    expect(result.status).toBe('outcome_unclear');
    // The payee check of lib-fints's answer, which a thrown error would lack.
    expect(result.verificationOfPayee?.result).toBe('match');
    expect(harness.bank.transfers.length).toBe(transfers);
    expect((await status()).approvalNeeded).toBe(false);
  });

  // lib-fints returns a failed response, not an error, when the dialog
  // fails before the order goes out. Kontor does not know whether the bank
  // took the PIN, so syncs stop as after a sync's lost answer.
  it('stops syncs after the login of the transfer dialog got no answer', async () => {
    harness.bank.controls.failMessagesWith('HKIDN');
    const payment = await propose();
    const transfers = harness.bank.transfers.length;
    const { result } = await approve(payment);
    harness.bank.controls.failMessagesWith(undefined);
    expect(result.status).toBe('outcome_unclear');
    expect(harness.bank.transfers.length).toBe(transfers);
    expect(await status()).toMatchObject({
      approvalNeeded: true,
      reason: 'outcome-unclear',
    });
  });
});
