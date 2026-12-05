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
import { currentApprovalStatus } from '../../shared/approval-state';
import { type Harness, startHarness } from '../../testing/harness';
import { testLogin } from '../../testing/login-options';
import { runLogin } from './login';
import {
  cancelPayment,
  type ProposalInput,
  proposePayment,
} from './payment-proposals';
import { type ApproveOptions, approvePayment } from './payment-run';
import { runSync } from './sync';

// The payment path against the simulated bank: an agent proposes, David
// approves in the thread (approve-payment) and then the pushTAN. Money moves
// only after both, and only when the payee check reports a match.

const timeoutMs = 60_000;
const currentAccount = 'DE15370501980001234567';
const stadtwerke = 'DE02370501980001802057';

let harness: Harness;

beforeAll(async () => {
  harness = await startHarness('kontor_payments');
  const { options } = testLogin({
    historyFrom: addDays(harness.today(), -150),
  });
  const login = await harness.run(runLogin(options));
  if (login.outcome !== 'ok') {
    throw new Error(`The simulated login ended with ${login.outcome}.`);
  }
}, timeoutMs);

beforeEach(() => {
  harness.bank.controls.approveAfterPolls(1);
  harness.bank.controls.rejectApprovals(false);
  harness.bank.controls.setTransferLimit(100_000);
});

afterAll(async () => {
  await harness?.close();
}, timeoutMs);

const invoice: ProposalInput = {
  invoice: 'Stadtwerke Köln, Rechnung 2026-4711 vom 1. Dezember, Mail an David',
  payee: 'Stadtwerke Köln',
  iban: 'DE02 3705 0198 0001 8020 57',
  amount: '89.99',
  reference: 'Rechnung 2026-4711',
  from: currentAccount,
};

let references = 0;

// Each proposal gets a reference of its own, so none is an open duplicate
// of another.
const propose = (overrides: Partial<ProposalInput> = {}) => {
  references += 1;
  return harness.run(
    proposePayment({
      ...invoice,
      reference: `Rechnung 2026-${references}`,
      ...overrides,
    }),
  );
};

const approve = (
  payment: {
    readonly id: string;
    readonly iban: string;
    readonly amount: string;
  },
  overrides: Partial<ApproveOptions> = {},
) => {
  const said: Array<string> = [];
  return harness
    .run(
      approvePayment({
        id: payment.id,
        iban: payment.iban,
        amount: payment.amount,
        say: (line) =>
          Effect.sync(() => {
            said.push(line);
          }),
        minPollInterval: Duration.millis(1),
        approvalTimeout: Duration.seconds(10),
        ...overrides,
      }),
    )
    .then((result) => ({ result, said }));
};

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('expected a failure');
    },
    (error: unknown) => String(error),
  );

const sentSegments = () => harness.bank.log.flatMap((entry) => entry.segments);

const status = () => harness.run(currentApprovalStatus(), 'kontor_reader');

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

  it('counts a transfer the bank accepted as executed when the dialog end gets no answer', async () => {
    const payment = await propose();
    const transfers = harness.bank.transfers.length;
    harness.bank.controls.failMessagesWith('HKEND');
    const { result } = await approve(payment);
    harness.bank.controls.failMessagesWith(undefined);
    expect(result).toMatchObject({ status: 'executed' });
    expect(harness.bank.transfers.length).toBe(transfers + 1);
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

describe('a payment whose bank answer is lost', () => {
  beforeAll(async () => {
    const { options } = testLogin({ retryAfterRejection: true });
    const login = await harness.run(runLogin(options));
    if (login.outcome !== 'ok') {
      throw new Error(`The simulated login ended with ${login.outcome}.`);
    }
  }, timeoutMs);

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
