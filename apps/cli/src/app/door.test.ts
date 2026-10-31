import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { asRole } from '@kontor/db/testing';
import { Effect, Result } from 'effect';
import { runLogin } from '../features/sync/login';
import { runSync } from '../features/sync/sync';
import { simulatedAccounts } from '../testing/bank-simulator/fixtures';
import { type Harness, startHarness } from '../testing/harness';
import { testLogin } from '../testing/login-options';
import { runDoor } from './commands';

// The agent door against an archive filled through the simulated bank. The
// door runs as the read-only role, as on prod-1.

const timeoutMs = 60_000;

let harness: Harness;

beforeAll(async () => {
  harness = await startHarness('kontor_door');
  const report = await harness.run(runLogin(testLogin().options));
  if (report.outcome !== 'ok') {
    throw new Error(`The login failed: ${report.message}`);
  }
}, timeoutMs);

afterAll(async () => {
  await harness?.close();
}, timeoutMs);

// The JSON a read command returned, in the shape the test expects.
const door = async <A>(line: string): Promise<A> => {
  const outcome = await harness.run(runDoor(line), 'kontor_reader');
  if (outcome._tag !== 'Json') {
    throw new Error(`"${line}" printed instead of returning JSON`);
  }
  return outcome.value as A;
};

type Status = {
  readonly lastSyncAt: string | null;
  readonly approvalExpiresAt: string | null;
  readonly daysLeft: number;
  readonly approvalNeeded: boolean;
};

const byText = (left: string, right: string) => left.localeCompare(right);

const refusal = async (line: string) => {
  const result = await harness.run(
    Effect.result(runDoor(line)),
    'kontor_reader',
  );
  if (Result.isSuccess(result)) {
    throw new Error(`"${line}" went through the door`);
  }
  return result.failure;
};

type Transaction = {
  readonly amount: string;
  readonly counterpartyName: string | null;
};

type Total = {
  readonly group: string;
  readonly currency: string;
  readonly count: number;
  readonly incoming: string;
  readonly outgoing: string;
  readonly net: string;
};

type Transactions = {
  readonly transactions: ReadonlyArray<Transaction>;
  readonly more: boolean;
};

type Totals = { readonly totals: ReadonlyArray<Total> };

describe('what the agent door reads', () => {
  it(
    'answers status with Contract 6',
    async () => {
      // The login's fetch counts as the last sync.
      const status = await door<Status>('kontor status --json');
      expect(status).toMatchObject({ daysLeft: 90, approvalNeeded: false });
      expect(typeof status.lastSyncAt).toBe('string');
      expect(typeof status.approvalExpiresAt).toBe('string');
      await harness.run(runSync());
      const after = await door<Status>('status');
      expect(Date.parse(after.lastSyncAt ?? '')).toBeGreaterThan(
        Date.parse(status.lastSyncAt ?? ''),
      );
    },
    timeoutMs,
  );

  it(
    'runs the line sshd passes in SSH_ORIGINAL_COMMAND',
    async () => {
      const kontorDoor = async (line: string) => {
        const child = Bun.spawn(['bun', `${import.meta.dir}/cli.ts`, 'door'], {
          // Environment variable names, as sshd and podman pass them.
          env: Object.fromEntries([
            ['PATH', Bun.env.PATH ?? ''],
            ['DATABASE_URL', asRole(harness.database.url, 'kontor_reader')],
            ['SSH_ORIGINAL_COMMAND', line],
          ]),
          stdout: 'pipe',
          stderr: 'pipe',
        });
        return {
          exitCode: await child.exited,
          stdout: await new Response(child.stdout).text(),
          stderr: await new Response(child.stderr).text(),
        };
      };
      const status = await kontorDoor('status --json');
      expect(status.exitCode).toBe(0);
      expect(JSON.parse(status.stdout)).toMatchObject({
        approvalNeeded: false,
      });
      const sync = await kontorDoor('sync');
      expect(sync.exitCode).toBe(2);
      expect(JSON.parse(sync.stderr)).toMatchObject({
        error: { tag: 'UsageError' },
      });
    },
    timeoutMs,
  );

  it('lists accounts and their latest balances', async () => {
    const { accounts } = await door<{
      readonly accounts: ReadonlyArray<{ readonly iban: string }>;
    }>('accounts');
    expect(accounts.map((account) => account.iban).sort(byText)).toEqual([
      'DE02370501980001234567',
      'DE68370501980009876543',
    ]);
    const { balances } = await door<{
      readonly balances: ReadonlyArray<{
        readonly iban: string;
        readonly booked: string;
      }>;
    }>('balances');
    expect(
      balances.find((balance) => balance.iban === 'DE02370501980001234567')
        ?.booked,
    ).toBe('1234.56');
  });

  it('finds bookings by text, amount and direction', async () => {
    const amazon = await door<Transactions>('transactions --text amazon');
    expect(amazon.transactions.map((row) => row.amount).sort(byText)).toEqual([
      '-34.99',
      '34.99',
    ]);
    expect(amazon.more).toBe(false);
    const paid = await door<Transactions>(
      'transactions --amount 34.99 --direction out',
    );
    expect(paid.transactions.map((row) => row.amount)).toEqual(['-34.99']);
    const paypal = await door<Transactions>(
      'transactions --counterparty "PayPal Europe"',
    );
    expect(paypal.transactions).toHaveLength(1);
    const limited = await door<Transactions>('transactions --limit 1');
    expect(limited.transactions).toHaveLength(1);
    expect(limited.more).toBe(true);
  });

  it('computes totals exactly', async () => {
    const all = await door<Totals>('totals');
    expect(all.totals).toEqual([
      {
        group: 'all',
        currency: 'EUR',
        count: 8,
        incoming: '2734.99',
        outgoing: '-59.98',
        net: '2675.01',
      },
    ]);
    const kiosk = await door<Totals>(
      "totals --counterparty 'Kiosk am Ring' --group-by counterparty",
    );
    expect(kiosk.totals).toMatchObject([
      { group: 'Kiosk am Ring', count: 2, net: '-5.00' },
    ]);
    const account = await door<Totals>(
      'totals --account "DE68 3705 0198 0009 8765 43" --group-by account',
    );
    expect(account.totals).toMatchObject([
      { group: 'DE68370501980009876543', count: 2, net: '200.00' },
    ]);
  });
});

describe('balances that change between syncs', () => {
  it(
    'shows a balance again when it returns to an earlier value',
    async () => {
      const iban = 'DE02370501980001234567';
      const syncWithBalance = async (bookedCents: number) => {
        harness.bank.controls.setAccounts(
          simulatedAccounts(harness.today()).map((account) =>
            account.iban === iban ? { ...account, bookedCents } : account,
          ),
        );
        return (await harness.run(runSync())).balancesAdded;
      };
      // The login saw 1234.56. All syncs fall on one balance date.
      const changed = await syncWithBalance(123_556);
      const unchanged = await syncWithBalance(123_556);
      const returned = await syncWithBalance(123_456);
      expect([changed, unchanged, returned]).toEqual([1, 0, 1]);
      const booked = async (line: string) =>
        (
          await door<{
            readonly balances: ReadonlyArray<{ readonly booked: string }>;
          }>(line)
        ).balances.map((balance) => balance.booked);
      expect(await booked(`balances --history --account ${iban}`)).toEqual([
        '1234.56',
        '1235.56',
        '1234.56',
      ]);
      expect(await booked(`balances --account ${iban}`)).toEqual(['1234.56']);
    },
    timeoutMs,
  );
});

describe('what the agent door refuses', () => {
  it.each([
    'sync',
    'login',
    'migrate',
    'door',
    'idle',
    'kontor sync',
    '--database-url=postgres://elsewhere status',
    'status; sync',
    'bash -c id',
  ])('refuses "%s"', async (line) => {
    const failure = await refusal(line);
    expect(failure._tag).toBe('UsageError');
  });

  it('refuses control characters, unclosed quotes and bad values', async () => {
    expect((await refusal('status\nsync')).message).toContain(
      'control characters',
    );
    expect((await refusal("transactions --text 'open")).message).toContain(
      'unclosed',
    );
    expect((await refusal('transactions --from yesterday')).message).toContain(
      '--from',
    );
    expect((await refusal('transactions --limit 1001')).message).toContain(
      '1000',
    );
    expect((await refusal('totals --group-by day')).message).toContain(
      '--group-by',
    );
  });

  it('cannot write, even if a command tried to', async () => {
    const result = await harness.run(Effect.result(runSync()), 'kontor_reader');
    expect(Result.isFailure(result)).toBe(true);
  });
});
