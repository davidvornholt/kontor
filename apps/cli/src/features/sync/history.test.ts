import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { addDays } from '@kontor/archive/dates';
import { Effect } from 'effect';
import { SqlClient } from 'effect/sql/SqlClient';
import { currentApprovalStatus } from '../../shared/approval-state';
import { simulatedAccounts } from '../../testing/bank-simulator/fixtures';
import { type Harness, startHarness } from '../../testing/harness';
import { testLogin } from '../../testing/login-options';
import { runLogin } from './login';
import { runSync } from './sync';

// Statements that arrive in pages (the bank's 3040 "more to come"),
// including pages after an approval, pages the bank refuses, asks to
// approve or never finishes, and a login that reaches past the 90 days the
// bank serves without a fresh approval. Two bookings per page make every
// fetch span several pages.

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
        'Approve the request in your pushTAN app; Kontor is waiting.',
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

// Bookings the simulated current account (CAMT) gains on one day.
const addBookings = (day: string, label: string, count: number) => {
  const added = Array.from({ length: count }, (_, index) => ({
    bookingDate: day,
    valueDate: day,
    amountCents: -100 * (index + 1),
    counterpartyName: `${label} ${index + 1}`,
    remittance: 'Kartenzahlung girocard',
    bookingText: 'FOLGELASTSCHRIFT',
    bankReference: `SIM${label.toUpperCase().replaceAll(' ', '')}${index + 1}`,
  }));
  harness.bank.controls.setAccounts(
    simulatedAccounts(harness.today()).map((account) =>
      account.statementFormat === 'camt'
        ? { ...account, transactions: [...account.transactions, ...added] }
        : account,
    ),
  );
};

// Messages for the current account's statements that the bank answered
// with a request for approval.
const statementApprovalRequests = (since: number) =>
  harness.bank.log
    .slice(since)
    .filter(
      (entry) => entry.segments.includes('HKCAZ') && entry.answers.includes(30),
    ).length;

describe('an approved response in pages', () => {
  it(
    'follows every page after one approval, also within one day',
    async () => {
      const crowdedDay = addDays(harness.today(), -170);
      addBookings(crowdedDay, 'Flohmarkt Stand', 5);
      const before = harness.bank.log.length;
      const { options } = testLogin({
        historyFrom: addDays(harness.today(), -200),
      });
      const report = await harness.run(runLogin(options));
      expect(report.outcome).toBe('ok');
      expect(report.transactionsAdded).toBe(5);
      const dates = await bookingDates();
      expect(dates.filter((date) => date === crowdedDay)).toHaveLength(5);
      expect(statementApprovalRequests(before)).toBe(1);
    },
    timeoutMs,
  );
});

describe('a continuation the bank asks to approve', () => {
  const recentDay = () => addDays(harness.today(), -10);

  it(
    'stops a sync without archiving the pages before the request',
    async () => {
      addBookings(recentDay(), 'Wochenmarkt Stand', 3);
      harness.bank.controls.answerContinuations('approval');
      const report = await harness.run(runSync());
      expect(report.outcome).toBe('approval_required');
      const dates = await bookingDates();
      expect(dates.filter((date) => date === recentDay())).toHaveLength(0);
    },
    timeoutMs,
  );

  it(
    'brings every page in a login once the user approves',
    async () => {
      const before = harness.bank.log.length;
      const { options } = testLogin();
      const report = await harness.run(runLogin(options));
      harness.bank.controls.answerContinuations('next-page');
      expect(report.outcome).toBe('ok');
      const dates = await bookingDates();
      expect(dates.filter((date) => date === recentDay())).toHaveLength(3);
      expect(statementApprovalRequests(before)).toBe(1);
    },
    timeoutMs,
  );

  it(
    'approves the order and then its next page in one login',
    async () => {
      const day = addDays(harness.today(), -5);
      addBookings(day, 'Kirmes Stand', 3);
      harness.bank.controls.requireApprovalForStatements(true);
      harness.bank.controls.answerContinuations('approval');
      const onDay = async () =>
        (await bookingDates()).filter((date) => date === day).length;
      const archived = await onDay();
      const before = harness.bank.log.length;
      const { options } = testLogin();
      const report = await harness.run(runLogin(options));
      harness.bank.controls.requireApprovalForStatements(false);
      harness.bank.controls.answerContinuations('next-page');
      expect(report.outcome).toBe('ok');
      expect(await onDay()).toBe(archived + 3);
      expect(statementApprovalRequests(before)).toBe(2);
    },
    timeoutMs,
  );
});

describe('a continuation the bank does not finish', () => {
  it(
    'fails a sync when the bank sends the same continuation mark again',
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
      // The bank answered without refusing, so it took the PIN, and the
      // next sync may go ahead.
      expect(
        await harness.run(currentApprovalStatus(), 'kontor_reader'),
      ).toMatchObject({ approvalNeeded: false, lastSyncOutcome: 'error' });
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
