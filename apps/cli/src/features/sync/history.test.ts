import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Effect } from 'effect';
import { SqlClient } from 'effect/sql/SqlClient';
import { currentApprovalStatus } from '../../shared/approval-state';
import { addDays } from '../../shared/dates';
import { simulatedAccounts } from '../../testing/bank-simulator/fixtures';
import { type Harness, startHarness } from '../../testing/harness';
import { testLogin } from '../../testing/login-options';
import { runLogin } from './login';
import { runSync } from './sync';

// Statements that arrive in pages (the bank's 3040 "more to come"),
// including pages the bank refuses or never finishes, and a login that
// reaches past the 90 days the bank serves without a fresh approval. Two
// bookings per page make every fetch span several pages.

const timeoutMs = 60_000;

let harness: Harness;

beforeAll(async () => {
  harness = await startHarness('kontor_history', { pageSize: 2 });
}, timeoutMs);

afterAll(async () => {
  await harness?.close();
}, timeoutMs);

const bookingDates = () =>
  harness.run(
    Effect.gen(function* () {
      const sql = yield* SqlClient;
      const rows = yield* sql<{ readonly bookingDate: string }>`
        select booking_date::text as booking_date from bank_transaction
        order by booking_date, id`;
      return rows.map((row) => row.bookingDate);
    }),
    'kontor_reader',
  );

describe('statements in pages', () => {
  it(
    'follows the pages of a first login',
    async () => {
      const { options } = testLogin();
      const report = await harness.run(runLogin(options));
      expect(report.outcome).toBe('ok');
      expect(report.transactionsAdded).toBe(8);
      const continued = harness.bank.log.filter((entry) =>
        entry.answers.includes(3040),
      );
      expect(continued.length).toBeGreaterThan(0);
      expect(await bookingDates()).toHaveLength(8);
    },
    timeoutMs,
  );

  it(
    'adds nothing twice when a sync pages through the same days',
    async () => {
      const report = await harness.run(runSync());
      expect(report.outcome).toBe('ok');
      expect(report.transactionsAdded).toBe(0);
      expect(await bookingDates()).toHaveLength(8);
    },
    timeoutMs,
  );
});

describe('a login with older history', () => {
  it(
    'fetches bookings older than 90 days after a second approval',
    async () => {
      const from = addDays(harness.today(), -200);
      const { options, said } = testLogin({ historyFrom: from });
      const pollsBefore = harness.bank.log.filter(
        (entry) => entry.tanProcess === 'S',
      ).length;
      const report = await harness.run(runLogin(options));
      expect(report.outcome).toBe('ok');
      // The current account's three bookings from 95 to 150 days ago.
      expect(report.transactionsAdded).toBe(3);
      const dates = await bookingDates();
      expect(dates).toHaveLength(11);
      expect(dates[0]).toBe(addDays(harness.today(), -150));
      const polls = harness.bank.log.filter(
        (entry) => entry.tanProcess === 'S',
      ).length;
      expect(polls).toBeGreaterThan(pollsBefore);
      expect(said).toContain(
        'Approve the request in your S-pushTAN app; Kontor is waiting.',
      );
    },
    timeoutMs,
  );

  it(
    'leaves the older bookings to logins: a sync stays within 85 days',
    async () => {
      const before = harness.bank.log.length;
      const report = await harness.run(runSync());
      expect(report.outcome).toBe('ok');
      const polls = harness.bank.log
        .slice(before)
        .filter((entry) => entry.tanProcess === 'S');
      expect(polls).toEqual([]);
    },
    timeoutMs,
  );
});

describe('a day with more bookings than a page holds', () => {
  it(
    'fails a login whose pages cannot get past the day, keeping what arrived',
    async () => {
      const crowdedDay = addDays(harness.today(), -170);
      const crowd = [1, 2, 3, 4, 5].map((stand) => ({
        bookingDate: crowdedDay,
        valueDate: crowdedDay,
        amountCents: -100 * stand,
        counterpartyName: `Flohmarkt Stand ${stand}`,
        remittance: 'Kartenzahlung girocard',
        bookingText: 'FOLGELASTSCHRIFT',
        bankReference: `SIMCROWD${stand}`,
      }));
      harness.bank.controls.setAccounts(
        simulatedAccounts(harness.today()).map((account) =>
          account.statementFormat === 'camt'
            ? { ...account, transactions: [...account.transactions, ...crowd] }
            : account,
        ),
      );
      const { options } = testLogin({
        historyFrom: addDays(harness.today(), -200),
      });
      const report = await harness.run(runLogin(options));
      expect(report.outcome).toBe('error');
      expect(report.message).toContain('DE02370501980001234567');
      expect(report.message).toContain(crowdedDay);
      // The first page, which the bank sends again for every request from
      // that day, holds two of the five.
      expect(report.transactionsAdded).toBe(2);
      const dates = await bookingDates();
      expect(dates.filter((date) => date === crowdedDay)).toHaveLength(2);
    },
    timeoutMs,
  );
});

describe('a continuation the bank does not finish', () => {
  it(
    'stops syncing when the bank sends the same continuation mark again',
    async () => {
      harness.bank.controls.answerContinuations('same-mark');
      const before = harness.bank.log.length;
      const report = await harness.run(runSync());
      harness.bank.controls.answerContinuations('next-page');
      expect(report.outcome).toBe('error');
      const sent = harness.bank.log.slice(before);
      const statementRequests = sent.filter((entry) =>
        entry.segments.includes('HKCAZ'),
      );
      // The order and one continuation, and nothing after that.
      expect(statementRequests).toHaveLength(2);
      expect(sent.at(-1)).toBe(statementRequests[1]);
      // lib-fints gave up on the bank's reply, so Kontor never saw what the
      // bank answered and waits for the next login.
      expect(
        await harness.run(currentApprovalStatus(), 'kontor_reader'),
      ).toMatchObject({ approvalNeeded: true, reason: 'outcome-unclear' });
      expect((await harness.run(runLogin(testLogin().options))).outcome).toBe(
        'ok',
      );
    },
    timeoutMs,
  );

  it(
    'stops syncing when the bank refuses a continuation, sending nothing after it',
    async () => {
      harness.bank.controls.answerContinuations('refusal');
      const before = harness.bank.log.length;
      const report = await harness.run(runSync());
      harness.bank.controls.answerContinuations('next-page');
      expect(report.outcome).toBe('bank_rejected');
      const sent = harness.bank.log.slice(before);
      const refusal = sent.findIndex((entry) =>
        entry.answers.some((code) => code >= 9000),
      );
      expect(refusal).toBe(sent.length - 1);
      expect(sent[refusal]?.segments).toContain('HKCAZ');
      expect(
        await harness.run(currentApprovalStatus(), 'kontor_reader'),
      ).toMatchObject({ approvalNeeded: true, reason: 'bank-rejected' });
      const next = await harness.run(runSync());
      expect(next.outcome).toBe('skipped');
      expect(harness.bank.log.length).toBe(before + sent.length);
    },
    timeoutMs,
  );
});
