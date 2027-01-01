import { addDays } from '@kontor/archive/dates';
import { Duration, Effect } from 'effect';
import { currentApprovalStatus } from '../../shared/approval-state';
import { type Harness, startHarness } from '../../testing/harness';
import { testLogin } from '../../testing/login-options';
import { runLogin } from './login';
import { type ProposalInput, proposePayment } from './payment-proposals';
import { type ApproveOptions, approvePayment } from './payment-run';

// What the payment tests share: a harness against the simulated bank, an
// invoice to pay, and the steps of the payment path.

export const timeoutMs = 60_000;
export const currentAccount = 'DE15370501980001234567';
export const stadtwerke = 'DE02370501980001802057';

// How far back the simulated bank's bookings go, so that the archive shows
// the invoice's payee paid before.
const historyDays = 150;
// The simulated bank's online limit for a transfer, in cents.
const transferLimitCents = 100_000;

// The harness of the running test file, which starts it before its tests
// with startPaymentHarness() and closes it after them.
// eslint-disable-next-line import/no-mutable-exports -- Tests read the harness that the function below starts.
export let harness: Harness;

// A harness with a database of its own and a logged-in simulated bank.
export const startPaymentHarness = async (prefix: string): Promise<void> => {
  harness = await startHarness(prefix);
  const { options } = testLogin({
    historyFrom: addDays(harness.today(), -historyDays),
  });
  const login = await harness.run(runLogin(options));
  if (login.outcome !== 'ok') {
    throw new Error(`The simulated login ended with ${login.outcome}.`);
  }
};

// Before each test: the pushTAN is approved at the first status request.
export const resetPaymentBank = (): void => {
  harness.bank.controls.approveAfterPolls(1);
  harness.bank.controls.rejectApprovals(false);
  harness.bank.controls.setTransferLimit(transferLimitCents);
};

export const invoice: ProposalInput = {
  invoice:
    'Stadtwerke Köln, Rechnung 2026-4711 vom 1. Dezember, Mail vom 2. Dezember',
  payee: 'Stadtwerke Köln',
  iban: 'DE02 3705 0198 0001 8020 57',
  amount: '89.99',
  reference: 'Rechnung 2026-4711',
  from: currentAccount,
};

let references = 0;

// Each proposal gets a reference of its own, so none is an open duplicate
// of another.
export const propose = (overrides: Partial<ProposalInput> = {}) => {
  references += 1;
  return harness.run(
    proposePayment({
      ...invoice,
      reference: `Rechnung 2026-${references}`,
      ...overrides,
    }),
  );
};

export const approve = (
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

export const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('expected a failure');
    },
    (error: unknown) => String(error),
  );

export const sentSegments = () =>
  harness.bank.log.flatMap((entry) => entry.segments);

export const status = () =>
  harness.run(currentApprovalStatus(), 'kontor_reader');
