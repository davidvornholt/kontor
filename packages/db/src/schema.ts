import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

// The archive is append-only: a migration installs triggers that reject
// UPDATE, DELETE and TRUNCATE on every table below except bank_connection,
// and the sync role is granted only SELECT and INSERT on them. A fact the
// bank reports once stays as it was first recorded.

export const statementFormat = pgEnum('statement_format', ['camt', 'mt940']);

export const syncKind = pgEnum('sync_kind', ['sync', 'login']);

// ok: every account was read. skipped: Kontor did not contact the bank
// because a new approval is needed. approval_required: the bank asked for a
// pushTAN approval the run could not give. bank_rejected: the bank refused
// the dialog (a 9xxx answer, such as a wrong PIN). error: the run failed
// without a clear answer from the bank, such as a network error or a reply
// Kontor could not read.
export const syncOutcome = pgEnum('sync_outcome', [
  'ok',
  'skipped',
  'approval_required',
  'bank_rejected',
  'error',
]);

// approved: David completed a pushTAN approval during `kontor login`.
// confirmed: `kontor login` reached the bank without being asked for one.
// sca_requested: the bank asked for an approval that nobody gave.
// bank_rejected: the bank refused a dialog. outcome_unclear: a request's
// reply was lost or unreadable, so Kontor does not know whether the bank
// took it or refused the PIN. The last three stop automatic syncs until the
// next login.
export const approvalEventKind = pgEnum('approval_event_kind', [
  'approved',
  'confirmed',
  'sca_requested',
  'bank_rejected',
  'outcome_unclear',
]);

const createdAt = (name: string) =>
  timestamp(name, { withTimezone: true }).notNull().defaultNow();

const cents = (name: string) => bigint(name, { mode: 'bigint' });

export const syncRun = pgTable(
  'sync_run',
  {
    id: uuid('id').primaryKey(),
    kind: syncKind('kind').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }).notNull(),
    outcome: syncOutcome('outcome').notNull(),
    message: text('message'),
    // Bank answer codes and texts, never request content.
    bankAnswers: jsonb('bank_answers'),
    accountsRead: integer('accounts_read').notNull().default(0),
    transactionsFetched: integer('transactions_fetched').notNull().default(0),
  },
  (table) => [index('sync_run_finished_at_idx').on(table.finishedAt)],
);

// A sync about to contact the bank, committed before its first request. The
// run's sync_run row, with the same id, follows in its final transaction. A
// contact without one belongs to a run that died or could not record how
// the bank answered, and stops automatic syncs until the next login.
export const bankContact = pgTable('bank_contact', {
  id: uuid('id').primaryKey(),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
});

export const approvalEvent = pgTable(
  'approval_event',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    kind: approvalEventKind('kind').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    syncRunId: uuid('sync_run_id')
      .notNull()
      .references(() => syncRun.id),
    detail: text('detail'),
  },
  (table) => [index('approval_event_occurred_at_idx').on(table.occurredAt)],
);

export const account = pgTable('account', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  iban: text('iban').notNull().unique(),
  bic: text('bic'),
  accountNumber: text('account_number').notNull(),
  subAccount: text('sub_account'),
  bankCode: text('bank_code').notNull(),
  holder: text('holder'),
  product: text('product'),
  currency: text('currency').notNull(),
  firstSeenAt: createdAt('first_seen_at'),
  firstSyncRunId: uuid('first_sync_run_id')
    .notNull()
    .references(() => syncRun.id),
});

export const balanceObservation = pgTable(
  'balance_observation',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    accountId: integer('account_id')
      .notNull()
      .references(() => account.id),
    syncRunId: uuid('sync_run_id')
      .notNull()
      .references(() => syncRun.id),
    observedAt: timestamp('observed_at', { withTimezone: true }).notNull(),
    // The bank's booking date for the balance, a calendar date.
    balanceDate: date('balance_date', { mode: 'string' }).notNull(),
    bookedCents: cents('booked_cents').notNull(),
    availableCents: cents('available_cents'),
    creditLimitCents: cents('credit_limit_cents'),
    currency: text('currency').notNull(),
  },
  (table) => [
    // One observation per account and run. A sync adds one only when the
    // balance differs from the account's latest observation; see
    // archive-writes.ts in the CLI.
    unique('balance_observation_run_key').on(table.accountId, table.syncRunId),
    index('balance_observation_account_idx').on(
      table.accountId,
      table.observedAt,
    ),
  ],
);

export const bankTransaction = pgTable(
  'bank_transaction',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    accountId: integer('account_id')
      .notNull()
      .references(() => account.id),
    // SHA-256 over the fields that identify a booking; see fingerprint.ts in
    // the CLI. `occurrence` numbers identical bookings on the same day, so
    // two equal card payments stay two rows while an overlapping fetch adds
    // nothing.
    fingerprint: text('fingerprint').notNull(),
    occurrence: smallint('occurrence').notNull(),
    bookingDate: date('booking_date', { mode: 'string' }).notNull(),
    valueDate: date('value_date', { mode: 'string' }).notNull(),
    amountCents: cents('amount_cents').notNull(),
    currency: text('currency').notNull(),
    counterpartyName: text('counterparty_name'),
    counterpartyIban: text('counterparty_iban'),
    counterpartyBic: text('counterparty_bic'),
    remittance: text('remittance'),
    endToEndReference: text('end_to_end_reference'),
    mandateReference: text('mandate_reference'),
    creditorId: text('creditor_id'),
    bankReference: text('bank_reference'),
    customerReference: text('customer_reference'),
    bookingText: text('booking_text'),
    transactionCode: text('transaction_code'),
    sourceFormat: statementFormat('source_format').notNull(),
    // The parsed transaction as lib-fints returned it, for fields Kontor
    // does not map yet.
    raw: jsonb('raw').notNull(),
    firstSeenAt: createdAt('first_seen_at'),
    syncRunId: uuid('sync_run_id')
      .notNull()
      .references(() => syncRun.id),
  },
  (table) => [
    unique('bank_transaction_identity_key').on(
      table.accountId,
      table.fingerprint,
      table.occurrence,
    ),
    index('bank_transaction_booking_idx').on(
      table.accountId,
      table.bookingDate,
    ),
    check('bank_transaction_occurrence_check', sql`${table.occurrence} >= 0`),
  ],
);

// The one mutable table: what lib-fints needs to resume talking to the bank
// (system id, bank and user parameter data, the chosen pushTAN method). It
// holds no PIN. The read-only role cannot see it.
export const bankConnection = pgTable(
  'bank_connection',
  {
    id: smallint('id').primaryKey().default(1),
    bankingInformation: jsonb('banking_information').notNull(),
    tanMethodId: integer('tan_method_id'),
    tanMediaName: text('tan_media_name'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [check('bank_connection_single_row', sql`${table.id} = 1`)],
);
