import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import { addDays } from '@kontor/archive/dates';
import { Duration, Effect } from 'effect';
import { SqlClient } from 'effect/sql/SqlClient';
import { cancelPayment, proposePayment } from './payment-proposals';
import {
  approve,
  currentAccount,
  failure,
  harness,
  invoice,
  propose,
  resetPaymentBank,
  sentSegments,
  stadtwerke,
  startPaymentHarness,
  status,
  timeoutMs,
} from './payment-testing';
import { runSync } from './sync';

// The payment path against the simulated bank: an agent proposes, David
// approves in the thread (approve-payment) and then the pushTAN. Money moves
// only after both, and only when the payee check reports a match.

beforeAll(() => startPaymentHarness('kontor_payments'), timeoutMs);
beforeEach(resetPaymentBank);
afterAll(() => harness?.close(), timeoutMs);

describe('proposing a payment', () => {
  it('shows what David approves and sends nothing to the bank', async () => {
    const before = harness.bank.log.length;
    const payment = await propose();
    expect(payment).toMatchObject({
      status: 'proposed',
      invoice: invoice.invoice,
      payee: 'Stadtwerke Köln',
      iban: stadtwerke,
      amount: '89.99',
      currency: 'EUR',
      fromAccount: currentAccount,
      paidBefore: { times: 1, lastOn: addDays(harness.today(), -120) },
      verificationOfPayee: null,
    });
    expect(harness.bank.log.length).toBe(before);
    expect(sentSegments()).not.toContain('HKCCS');
  });

  it('shows an IBAN the archive never paid', async () => {
    const payment = await propose({
      payee: 'Hausverwaltung Sonnenschein GmbH',
      iban: 'DE02120300000000202051',
    });
    expect(payment.paidBefore).toEqual({ times: 0, lastOn: null });
  });

  it('refuses an IBAN with wrong check digits, a negative amount, and an open duplicate', async () => {
    expect(
      await failure(propose({ iban: 'DE03370501980001802057' })),
    ).toContain('check digits');
    expect(await failure(propose({ amount: '-89.99' }))).toContain(
      'positive number',
    );
    const reference = { reference: 'Rechnung doppelt' };
    await harness.run(proposePayment({ ...invoice, ...reference }));
    expect(
      await failure(harness.run(proposePayment({ ...invoice, ...reference }))),
    ).toContain('waiting for David');
  });

  it('points to a payment being sent instead of proposing it again', async () => {
    const payment = await propose();
    await harness.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient;
        yield* sql`update payment set status = 'submitted' where id = ${payment.id}`;
      }),
      'owner',
    );
    const message = await failure(
      harness.run(proposePayment({ ...invoice, reference: payment.reference })),
    );
    expect(message).toContain('being sent right now');
    expect(message).not.toContain('pays it himself');
  });

  it('needs the account to pay from when the archive holds several', async () => {
    expect(await failure(propose({ from: undefined }))).toContain('--from');
  });
});

describe('approving a payment', () => {
  it('sends it after the payee check matches and David approves the pushTAN', async () => {
    const payment = await propose();
    const { result, said } = await approve(payment);
    expect(result).toMatchObject({
      status: 'executed',
      verificationOfPayee: { result: 'match', code: 'RCVC' },
    });
    expect(said).toContain(
      'Approve the transfer in your S-pushTAN app; Kontor is waiting.',
    );
    expect(harness.bank.transfers.at(-1)).toMatchObject({
      creditorIban: stadtwerke,
      creditorName: 'Stadtwerke Köln',
      amountCents: 8999,
    });
    expect(sentSegments()).not.toContain('HKVPA');
  });

  it('sends a payment at most once', async () => {
    const payment = await propose();
    await approve(payment);
    const transfers = harness.bank.transfers.length;
    expect(await failure(approve(payment))).toContain('is executed');
    expect(harness.bank.transfers.length).toBe(transfers);
  });

  it('refuses an approval whose IBAN or amount differs from the proposal', async () => {
    const payment = await propose();
    const before = harness.bank.log.length;
    expect(await failure(approve({ ...payment, amount: '98.99' }))).toContain(
      'differs',
    );
    expect(
      await failure(approve({ ...payment, iban: 'DE02120300000000202051' })),
    ).toContain('differs');
    expect(harness.bank.log.length).toBe(before);
  });

  it('keeps a payment run out of the sync status and lets the next sync archive the transfer', async () => {
    const before = await status();
    const payment = await propose({ reference: 'Rechnung archiviert' });
    await approve(payment);
    const afterPayment = await status();
    expect(afterPayment).toEqual(before);
    expect(before.lastSyncOutcome).toBe('ok');
    expect(before.lastSyncAt).not.toBeNull();
    const report = await harness.run(runSync());
    expect(report.outcome).toBe('ok');
    const [booked] = await harness.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient;
        return yield* sql<{ readonly amountCents: string }>`
          select amount_cents::text from bank_transaction
          where remittance = 'Rechnung archiviert'`;
      }),
      'owner',
    );
    expect(booked?.amountCents).toBe('-8999');
  });
});

describe('bank parameters stored before lib-fints knew the payee check', () => {
  it('refuses the transfer until the next sync fetches the parameters again', async () => {
    // What lib-fints 1.5 stored: HKVPP allowed, but without its parameters,
    // under the bank's current parameter version.
    await harness.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient;
        yield* sql`
          update bank_connection set banking_information = jsonb_set(
            banking_information, '{bpd,allowedTransactions}',
            (select jsonb_agg(case when transaction->>'transId' = 'HKVPP'
                then transaction - 'params' else transaction end)
             from jsonb_array_elements(
               banking_information->'bpd'->'allowedTransactions') transaction))`;
      }),
      'owner',
    );
    const payment = await propose();
    expect(await failure(approve(payment))).toContain(
      'do not allow transfers with a payee check',
    );
    const report = await harness.run(runSync());
    expect(report.outcome).toBe('ok');
    const { result } = await approve(payment);
    expect(result).toMatchObject({ status: 'executed' });
  });
});

describe('a payee check that does not match', () => {
  it.each([
    ['a close match', 'Stadtwerk Köln', 'closeMatch'],
    ['no match', 'Mallory Betrug GmbH', 'noMatch'],
  ])('stops the payment at %s', async (_case, payee, result) => {
    const payment = await propose({ payee });
    const transfers = harness.bank.transfers.length;
    const { result: ended } = await approve(payment);
    expect(ended).toMatchObject({
      status: 'payee_mismatch',
      verificationOfPayee: { result },
    });
    expect(harness.bank.transfers.length).toBe(transfers);
    expect(sentSegments()).not.toContain('HKVPA');
  });

  it('stops the payment when the payee check was not possible', async () => {
    const payment = await propose({
      payee: 'Arbeitgeber GmbH',
      iban: 'DE89370400440532013000',
    });
    const { result } = await approve(payment);
    expect(result).toMatchObject({
      status: 'payee_mismatch',
      verificationOfPayee: { result: 'notApplicable', code: 'RVNA' },
    });
    expect(sentSegments()).not.toContain('HKVPA');
    const [run] = await harness.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient;
        return yield* sql<{
          readonly bankAnswers: ReadonlyArray<{ readonly code: number }>;
        }>`
          select bank_answers as "bankAnswers" from sync_run
          where kind = 'payment' order by started_at desc limit 1`;
      }),
    );
    expect(run?.bankAnswers.at(-1)?.code).toBe(100);
  });

  it('names the payee the bank holds for a close match, but not in the run the reader can see', async () => {
    const payment = await propose({ payee: 'Stadtwerk Köln' });
    const { result } = await approve(payment);
    expect(result.message).toContain('Stadtwerke Köln');
    expect(result.verificationOfPayee?.suggestedName).toBe('Stadtwerke Köln');
    const runs = await harness.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient;
        return yield* sql<{ readonly message: string | null }>`
          select message from sync_run where kind = 'payment'`;
      }),
      'kontor_reader',
    );
    expect(runs.length).toBeGreaterThan(0);
    expect(JSON.stringify(runs)).not.toContain('Stadtwerk');
  });
});

describe('the pushTAN', () => {
  // lib-fints counts a declined approval as an outcome it cannot be sure
  // of, because the bank still holds the order; Kontor reports it so.
  it('executes nothing when David declines it, and syncs go on', async () => {
    harness.bank.controls.rejectApprovals(true);
    const payment = await propose();
    const transfers = harness.bank.transfers.length;
    const { result } = await approve(payment);
    expect(result.status).toBe('outcome_unclear');
    expect(harness.bank.transfers.length).toBe(transfers);
    expect((await status()).approvalNeeded).toBe(false);
  });

  it('ends the transfer when no approval arrives in time', async () => {
    harness.bank.controls.approveAfterPolls(1_000_000);
    const payment = await propose();
    const transfers = harness.bank.transfers.length;
    const { result } = await approve(payment, {
      approvalTimeout: Duration.millis(50),
    });
    expect(result.status).toBe('outcome_unclear');
    expect(result.message).toContain('decline it');
    expect(harness.bank.transfers.length).toBe(transfers);
    // It may still be paid, so the same invoice is not proposed again.
    expect(
      await failure(
        harness.run(
          proposePayment({ ...invoice, reference: payment.reference }),
        ),
      ),
    ).toContain('may have been paid');
  });

  it('asks the bank no more often than its parameters allow', async () => {
    harness.bank.controls.approveAfterPolls(1_000_000);
    const payment = await propose();
    const before = harness.bank.log.length;
    const { result } = await approve(payment);
    const polls = harness.bank.log
      .slice(before)
      .filter((entry) => entry.tanProcess === 'S');
    expect(result.status).toBe('outcome_unclear');
    // The simulated bank allows ten status requests.
    expect(polls).toHaveLength(10);
  });
});

describe('what keeps a payment away from the bank', () => {
  it('leaves a cancelled proposal unsendable', async () => {
    const payment = await propose();
    expect((await harness.run(cancelPayment(payment.id))).status).toBe(
      'cancelled',
    );
    expect(await failure(approve(payment))).toContain('is cancelled');
  });

  it('stops syncs after the bank refused the transfer before checking the payee', async () => {
    harness.bank.controls.setTransferLimit(1000);
    const payment = await propose();
    const { result } = await approve(payment);
    expect(result.status).toBe('not_executed');
    expect(await status()).toMatchObject({
      approvalNeeded: true,
      reason: 'bank-rejected',
    });
    const proposal = await propose();
    expect(await failure(approve(proposal))).toContain('needs a new approval');
    expect((await harness.run(cancelPayment(proposal.id))).status).toBe(
      'cancelled',
    );
  });
});
