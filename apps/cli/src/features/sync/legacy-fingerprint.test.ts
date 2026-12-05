import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { addDays } from '@kontor/archive/dates';
import { Effect } from 'effect';
import { SqlClient } from 'effect/sql/SqlClient';
import { Mt940Parser } from 'lib-fints';
import {
  simulatedAccounts,
  simulatedBankCode,
} from '../../testing/bank-simulator/fixtures';
import { mt940Document } from '../../testing/bank-simulator/statements';
import { type Harness, startHarness } from '../../testing/harness';
import { testLogin } from '../../testing/login-options';
import { writeRun } from './archive-writes';
import { runLogin } from './login';
import { transactionRecords } from './mapping';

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

describe('an MT940 booking archived with lib-fints 1.5.3', () => {
  it(
    'is not archived again under the corrected year',
    async () => {
      const today = harness.today();
      // The last day of the month before last, booked two days later.
      const valueDate = addDays(monthStart(addDays(monthStart(today), -1)), -1);
      const booking = {
        bookingDate: addDays(valueDate, 2),
        valueDate,
        amountCents: -4200,
        counterpartyName: 'Stadtwerke',
        remittance: 'Abschlag Strom',
        bookingText: 'LASTSCHRIFT',
        bankReference: 'SIMLEGACY1',
      };
      const accounts = simulatedAccounts(today).map((account) =>
        account.statementFormat === 'mt940'
          ? { ...account, transactions: [...account.transactions, booking] }
          : account,
      );
      harness.bank.controls.setAccounts(accounts);
      const mt940 = accounts.find(
        (account) => account.statementFormat === 'mt940',
      );
      if (mt940 === undefined) {
        throw new Error('The simulated bank has no MT940 account');
      }
      const mt940Account = {
        iban: mt940.iban,
        bic: mt940.bic,
        accountNumber: mt940.accountNumber,
        subAccount: null,
        bankCode: simulatedBankCode,
        holder: null,
        product: mt940.product,
        currency: mt940.currency,
      };
      const [record] = transactionRecords(
        new Mt940Parser(
          mt940Document({
            account: mt940,
            bankCode: mt940Account.bankCode,
            transactions: [booking],
            statementNumber: 1,
            from: valueDate,
            to: booking.bookingDate,
          }),
        ).parse(),
        mt940Account,
        'mt940',
      );
      if (record?.legacyFingerprint === null || record === undefined) {
        throw new Error('The booking has no legacy fingerprint');
      }
      const legacyDate = `${Number(booking.bookingDate.slice(0, 4)) - 1}${booking.bookingDate.slice(4)}`;
      const at = new Date().toISOString();
      await harness.run(
        writeRun({
          id: crypto.randomUUID(),
          kind: 'sync',
          startedAt: at,
          finishedAt: at,
          outcome: 'ok',
          message: null,
          answers: [],
          accounts: [
            {
              account: mt940Account,
              balance: undefined,
              transactions: [
                {
                  ...record,
                  fingerprint: record.legacyFingerprint,
                  legacyFingerprint: null,
                  bookingDate: legacyDate,
                },
              ],
            },
          ],
          events: [],
          connection: undefined,
        }),
      );
      const report = await harness.run(runLogin(testLogin().options));
      expect(report.outcome).toBe('ok');
      expect(await rowsFor(booking.bankReference)).toEqual([
        { bookingDate: legacyDate },
      ]);
    },
    timeoutMs,
  );
});
