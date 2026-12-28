import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Effect } from 'effect';
import { runLogin } from '../features/sync/login';
import { simulatedAccounts } from '../testing/bank-simulator/fixtures';
import { type Harness, startHarness } from '../testing/harness';
import { testLogin } from '../testing/login-options';
import { runDoor } from './commands';

// A first login that ends before it has read every account. Kontor keeps what
// it read, so a Kontor that has never synced (`lastSyncAt` null) can still
// hold bookings. `lastSyncOutcome` stays null only until Kontor records its
// first run, whatever the outcome, which is how /wrap tells a Kontor nobody
// has logged in to from one that waits for an approval.

const timeoutMs = 60_000;

let harness: Harness;

beforeAll(async () => {
  harness = await startHarness('kontor_unfinished_first_login');
}, timeoutMs);

afterAll(async () => {
  await harness?.close();
}, timeoutMs);

const door = async <A>(line: string): Promise<A> => {
  const outcome = await harness.run(runDoor(line), 'kontor_reader');
  if (outcome._tag !== 'Json') {
    throw new Error(`"${line}" printed instead of returning JSON`);
  }
  return outcome.value as A;
};

type Status = {
  readonly lastSyncAt: string | null;
  readonly approvalNeeded: boolean;
  readonly reason: string;
  readonly lastSyncOutcome: string | null;
};

type Accounts = { readonly accounts: ReadonlyArray<{ readonly iban: string }> };

type Transactions = {
  readonly transactions: ReadonlyArray<{ readonly iban: string }>;
};

const approvalPrompt =
  'Approve the request in your pushTAN app; Kontor is waiting.';

describe('a first login that ends before every account is read', () => {
  it('reports no run at all before anyone logs in', async () => {
    expect(await door<Status>('status --json')).toMatchObject({
      lastSyncAt: null,
      approvalNeeded: true,
      reason: 'never-approved',
      lastSyncOutcome: null,
    });
  });

  it(
    'keeps the bookings it read and still asks for an approval',
    async () => {
      const [current, savings] = simulatedAccounts(harness.today());
      if (current === undefined || savings === undefined) {
        throw new Error(
          'The simulated bank has a current and a savings account',
        );
      }
      // The bank asks for an approval for the login and for each account's
      // statements. The user gives the first two and leaves the savings
      // account's unanswered.
      harness.bank.controls.requireApprovalForStatements(true);
      let prompts = 0;
      const { options } = testLogin({
        say: (line) =>
          Effect.sync(() => {
            if (line === approvalPrompt) {
              prompts += 1;
              if (prompts === 3) {
                harness.bank.controls.approveAfterPolls(1_000_000);
              }
            }
          }),
      });
      const report = await harness.run(runLogin(options));
      harness.bank.controls.approveAfterPolls(1);
      harness.bank.controls.requireApprovalForStatements(false);
      expect(prompts).toBe(3);
      expect(report.outcome).toBe('approval_required');
      expect(report.message).toContain(`statements for ${savings.iban}`);
      const { accounts } = await door<Accounts>('accounts');
      expect(accounts.map((account) => account.iban)).toContain(current.iban);
      const { transactions } = await door<Transactions>('transactions');
      expect(transactions.length).toBeGreaterThan(0);
      expect(new Set(transactions.map((booking) => booking.iban))).toEqual(
        new Set([current.iban]),
      );
      expect(await door<Status>('status --json')).toMatchObject({
        lastSyncAt: null,
        approvalNeeded: true,
        reason: 'bank-asked',
        lastSyncOutcome: 'approval_required',
      });
    },
    timeoutMs,
  );
});
