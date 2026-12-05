import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Mt940Parser } from '@davidvornholt/lib-fints';
import { addDays } from '@kontor/archive/dates';
import { Effect } from 'effect';
import { SqlClient } from 'effect/sql/SqlClient';
import {
  simulatedAccounts,
  simulatedBankCode,
} from '../../testing/bank-simulator/fixtures';
import {
  mt940Document,
  type SimulatedAccount,
  type SimulatedTransaction,
} from '../../testing/bank-simulator/statements';
import { type Harness, startHarness } from '../../testing/harness';
import { testLogin } from '../../testing/login-options';
import { writeRun } from './archive-writes';
import { fingerprintOf } from './fingerprint';
import { runLogin } from './login';
import { type TransactionRecord, transactionRecords } from './mapping';

// lib-fints up to 1.5.3 put an MT940 booking whose entry month comes after
// its value month a year early, and the year is part of the fingerprint. A
// booking archived that way must not come back as a second row.

const timeoutMs = 60_000;

let harness: Harness;

beforeAll(async () => {
  harness = await startHarness('kontor_legacy_fingerprint');
}, timeoutMs);

afterAll(async () => {
  await harness?.close();
}, timeoutMs);

const monthStart = (date: string) => `${date.slice(0, 7)}-01`;

const mt940Account = (accounts: ReadonlyArray<SimulatedAccount>) => {
  const account = accounts.find(
    (candidate) => candidate.statementFormat === 'mt940',
  );
  if (account === undefined) {
    throw new Error('The simulated bank has no MT940 account');
  }
  return account;
};

const recordOf = (account: SimulatedAccount) => ({
  iban: account.iban,
  bic: account.bic,
  accountNumber: account.accountNumber,
  subAccount: null,
  bankCode: simulatedBankCode,
  holder: null,
  product: account.product,
  currency: account.currency,
});

// The bookings as Kontor maps them from the bank's MT940 statement.
const parsed = (
  account: SimulatedAccount,
  bookings: ReadonlyArray<SimulatedTransaction>,
): ReadonlyArray<TransactionRecord> =>
  transactionRecords(
    new Mt940Parser(
      mt940Document({
        account,
        bankCode: simulatedBankCode,
        transactions: bookings,
        statementNumber: 1,
        from: bookings[0]?.valueDate ?? '',
        to: bookings.at(-1)?.bookingDate ?? '',
      }),
    ).parse(),
    recordOf(account),
    'mt940',
  );

// The row a run with lib-fints 1.5.3 archived for the record: the same
// booking under the year 1.5.3 gave it.
const asArchivedBefore = (
  record: TransactionRecord,
  bookingDate: string,
): TransactionRecord => ({
  ...record,
  fingerprint: fingerprintOf({ ...record, bookingDate }),
  occurrence: 0,
  legacy: null,
  bookingDate,
});

const write = (
  account: SimulatedAccount,
  transactions: ReadonlyArray<TransactionRecord>,
) => {
  const at = new Date().toISOString();
  return harness.run(
    writeRun({
      id: crypto.randomUUID(),
      kind: 'sync',
      startedAt: at,
      finishedAt: at,
      outcome: 'ok',
      message: null,
      answers: [],
      accounts: [
        { account: recordOf(account), balance: undefined, transactions },
      ],
      events: [],
      connection: undefined,
    }),
  );
};

const rowsFor = (bankReference: string) =>
  harness.run(
    Effect.gen(function* () {
      const sql = yield* SqlClient;
      return yield* sql<{ readonly bookingDate: string }>`
        select booking_date::text as booking_date from bank_transaction
        where bank_reference = ${bankReference}`;
    }),
    'kontor_reader',
  );

const payment = {
  amountCents: -4200,
  counterpartyName: 'Stadtwerke',
  remittance: 'Abschlag Strom',
  bookingText: 'LASTSCHRIFT',
};

describe('an MT940 booking archived with lib-fints 1.5.3', () => {
  it(
    'is not archived again under the corrected year',
    async () => {
      const today = harness.today();
      // The last day of the month before last, booked two days later.
      const valueDate = addDays(monthStart(addDays(monthStart(today), -1)), -1);
      const bookingDate = addDays(valueDate, 2);
      const booking = {
        ...payment,
        bookingDate,
        valueDate,
        bankReference: 'SIMLEGACY1',
      };
      const accounts = simulatedAccounts(today).map((simulated) =>
        simulated.statementFormat === 'mt940'
          ? { ...simulated, transactions: [...simulated.transactions, booking] }
          : simulated,
      );
      harness.bank.controls.setAccounts(accounts);
      const account = mt940Account(accounts);
      const [record] = parsed(account, [booking]);
      if (record === undefined) {
        throw new Error('The statement holds no booking');
      }
      const yearBefore = `${Number(bookingDate.slice(0, 4)) - 1}${bookingDate.slice(4)}`;
      await write(account, [asArchivedBefore(record, yearBefore)]);
      const report = await harness.run(runLogin(testLogin().options));
      expect(report.outcome).toBe('ok');
      expect(await rowsFor(booking.bankReference)).toEqual([
        { bookingDate: yearBefore },
      ]);
    },
    timeoutMs,
  );

  it(
    'leaves a second booking that 1.5.3 gave the same fingerprint',
    async () => {
      const account = mt940Account(simulatedAccounts(harness.today()));
      // 1.5.3 put both into 2023, where 29 February rolls over to 1 March.
      const [leapDay, nextDay] = parsed(account, [
        {
          ...payment,
          valueDate: '2024-01-31',
          bookingDate: '2024-02-29',
          bankReference: 'SIMLEAP1',
        },
        {
          ...payment,
          valueDate: '2024-01-31',
          bookingDate: '2024-03-01',
          bankReference: 'SIMLEAP2',
        },
      ]);
      if (leapDay === undefined || nextDay === undefined) {
        throw new Error('The statement holds fewer than two bookings');
      }
      await write(account, [asArchivedBefore(leapDay, '2023-03-01')]);
      const first = await write(account, [leapDay, nextDay]);
      const again = await write(account, [leapDay, nextDay]);
      expect(first.transactionsAdded).toBe(1);
      expect(again.transactionsAdded).toBe(0);
      expect(await rowsFor('SIMLEAP2')).toEqual([
        { bookingDate: '2024-03-01' },
      ]);
    },
    timeoutMs,
  );
});
