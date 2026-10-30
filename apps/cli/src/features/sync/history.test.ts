import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Effect } from 'effect';
import { SqlClient } from 'effect/sql/SqlClient';
import { addDays } from '../../shared/dates';
import { type Harness, startHarness } from '../../testing/harness';
import { testLogin } from '../../testing/login-options';
import { runLogin } from './login';
import { runSync } from './sync';

// Statements that arrive in pages (the bank's 3040 "more to come"), and a
// login that reaches past the 90 days the bank serves without a fresh
// approval. Two bookings per page make every fetch span several pages.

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
      expect(report.warnings).toEqual([]);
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
