import { Array as Arr, Effect } from 'effect';
import { SqlClient } from 'effect/sql/SqlClient';
import type { OnLockSession } from './bank-lock';
import type {
  BankAnswer,
  StoredBankingInformation,
  StoredConnection,
} from './bank-session';
import type {
  AccountRecord,
  BalanceRecord,
  TransactionRecord,
} from './mapping';

// What a sync or login run writes. A sync first records its bank contact on
// its own, then everything else goes in one transaction at the run's end:
// the run, what it read, the approval events it saw, and the bank connection
// state. The archive tables are append-only; an overlapping fetch adds only
// what is new because every insert skips rows that exist.

export type SyncOutcome =
  | 'ok'
  | 'skipped'
  | 'approval_required'
  | 'bank_rejected'
  | 'error';

export type ApprovalEventKind =
  | 'approved'
  | 'confirmed'
  | 'sca_requested'
  | 'bank_rejected'
  | 'outcome_unclear';

export type ApprovalEventRecord = {
  readonly kind: ApprovalEventKind;
  readonly at: string;
  readonly detail: string | null;
};

export type AccountData = {
  readonly account: AccountRecord;
  readonly balance: BalanceRecord | undefined;
  readonly transactions: ReadonlyArray<TransactionRecord>;
};

export type RunRecord = {
  readonly id: string;
  readonly kind: 'sync' | 'login' | 'payment';
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly outcome: SyncOutcome;
  readonly message: string | null;
  readonly answers: ReadonlyArray<BankAnswer>;
  readonly accounts: ReadonlyArray<AccountData>;
  readonly events: ReadonlyArray<ApprovalEventRecord>;
  readonly connection: StoredConnection | undefined;
};

export type WriteSummary = {
  readonly accountsAdded: number;
  readonly balancesAdded: number;
  readonly transactionsAdded: number;
};

type ConnectionRow = {
  readonly bankingInformation: StoredBankingInformation;
  readonly tanMethodId: number | null;
  readonly tanMediaName: string | null;
};

export const readBankConnection = Effect.fn('readBankConnection')(function* () {
  const sql = yield* SqlClient;
  const [row] = yield* sql<ConnectionRow>`
    select banking_information, tan_method_id, tan_media_name
    from bank_connection where id = 1
  `;
  if (row === undefined) {
    return;
  }
  const stored: StoredConnection = {
    bankingInformation: row.bankingInformation,
    tanMethodId: row.tanMethodId ?? undefined,
    tanMediaName: row.tanMediaName ?? undefined,
  };
  return stored;
});

// The latest booking date archived for each account, by IBAN.
export const readLastBookings = Effect.fn('readLastBookings')(function* () {
  const sql = yield* SqlClient;
  const rows = yield* sql<{
    readonly iban: string;
    readonly lastBooking: string;
  }>`
    select account.iban, max(bank_transaction.booking_date)::text as last_booking
    from bank_transaction
    join account on account.id = bank_transaction.account_id
    group by account.iban
  `;
  return new Map(rows.map((row) => [row.iban, row.lastBooking]));
});

// Committed before a sync's first bank request, so a run that dies before
// its final transaction still stops the next sync; see bank_contact in the
// schema. It goes through the bank lock's session; see bank-lock.ts.
export const recordBankContact = Effect.fn('recordBankContact')(function* (
  id: string,
  startedAt: string,
  onLockSession: OnLockSession,
) {
  const sql = yield* SqlClient;
  yield* onLockSession(
    sql`insert into bank_contact ${sql.insert({ id, startedAt })}`,
  );
});

const insertChunk = 500;

const cents = (value: bigint | null): string | null =>
  value === null ? null : value.toString();

const writeAccount = Effect.fn('writeAccount')(function* (
  run: RunRecord,
  data: AccountData,
) {
  const runId = run.id;
  const sql = yield* SqlClient;
  const { account } = data;
  const inserted = yield* sql<{ readonly id: number }>`
    insert into account ${sql.insert({
      iban: account.iban,
      bic: account.bic,
      accountNumber: account.accountNumber,
      subAccount: account.subAccount,
      bankCode: account.bankCode,
      holder: account.holder,
      product: account.product,
      currency: account.currency,
      firstSyncRunId: runId,
    })}
    on conflict (iban) do nothing
    returning id
  `;
  const [existing] = yield* sql<{ readonly id: number }>`
    select id from account where iban = ${account.iban}
  `;
  const accountId = inserted[0]?.id ?? existing?.id;
  if (accountId === undefined) {
    return yield* Effect.die(new Error('account row vanished'));
  }
  // A balance equal to the account's latest observation adds nothing, so an
  // unchanged balance is recorded once, at the sync that first saw it, and
  // one that returns to an earlier value is recorded again.
  const balances =
    data.balance === undefined
      ? []
      : yield* sql`
          insert into balance_observation (
            account_id, sync_run_id, observed_at, balance_date, booked_cents,
            available_cents, credit_limit_cents, currency
          )
          select * from (values (
            ${accountId}::integer,
            ${runId}::uuid,
            ${run.finishedAt}::timestamptz,
            ${data.balance.balanceDate}::date,
            ${cents(data.balance.bookedCents)}::bigint,
            ${cents(data.balance.availableCents)}::bigint,
            ${cents(data.balance.creditLimitCents)}::bigint,
            ${data.balance.currency}::text
          )) as candidate (
            account_id, sync_run_id, observed_at, balance_date, booked_cents,
            available_cents, credit_limit_cents, currency
          )
          where not exists (
            select from (
              select balance_date, booked_cents, available_cents,
                credit_limit_cents, currency
              from balance_observation
              where account_id = candidate.account_id
              order by observed_at desc, id desc
              limit 1
            ) as latest
            where (
              latest.balance_date, latest.booked_cents, latest.available_cents,
              latest.credit_limit_cents, latest.currency
            ) is not distinct from (
              candidate.balance_date, candidate.booked_cents,
              candidate.available_cents, candidate.credit_limit_cents,
              candidate.currency
            )
          )
          returning id
        `;
  // Bookings archived under the fingerprint lib-fints 1.5.3 gave them; see
  // legacyBookingDate in mapping.ts.
  const legacy = data.transactions.flatMap((record) =>
    record.legacy === null ? [] : [record.legacy.fingerprint],
  );
  const archivedLegacy =
    legacy.length === 0
      ? []
      : yield* sql<{
          readonly fingerprint: string;
          readonly occurrence: number;
        }>`
          select fingerprint, occurrence from bank_transaction
          where account_id = ${accountId} and fingerprint in ${sql.in(legacy)}
        `;
  const legacyKeys = new Set(
    archivedLegacy.map((row) => `${row.fingerprint}:${row.occurrence}`),
  );
  const rows = data.transactions
    .filter(
      (record) =>
        record.legacy === null ||
        !legacyKeys.has(
          `${record.legacy.fingerprint}:${record.legacy.occurrence}`,
        ),
    )
    .map((record) => ({
      accountId,
      fingerprint: record.fingerprint,
      occurrence: record.occurrence,
      bookingDate: record.bookingDate,
      valueDate: record.valueDate,
      amountCents: record.amountCents.toString(),
      currency: record.currency,
      counterpartyName: record.counterpartyName,
      counterpartyIban: record.counterpartyIban,
      counterpartyBic: record.counterpartyBic,
      remittance: record.remittance,
      endToEndReference: record.endToEndReference,
      mandateReference: record.mandateReference,
      creditorId: record.creditorId,
      bankReference: record.bankReference,
      customerReference: record.customerReference,
      bookingText: record.bookingText,
      transactionCode: record.transactionCode,
      sourceFormat: record.sourceFormat,
      raw: JSON.stringify(record.raw),
      syncRunId: runId,
    }));
  // In chunks, to stay below PostgreSQL's limit on query parameters when a
  // login fetches years of history.
  const added = yield* Effect.forEach(
    Arr.chunksOf(rows, insertChunk),
    (chunk) =>
      sql`
        insert into bank_transaction ${sql.insert(chunk)}
        on conflict (account_id, fingerprint, occurrence) do nothing
        returning id
      `,
  );
  const transactions = added.flat();
  return {
    accountsAdded: inserted.length,
    balancesAdded: balances.length,
    transactionsAdded: transactions.length,
  };
});

export const writeRun = Effect.fn('writeRun')(function* (run: RunRecord) {
  const sql = yield* SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`
        insert into sync_run ${sql.insert({
          id: run.id,
          kind: run.kind,
          startedAt: run.startedAt,
          finishedAt: run.finishedAt,
          outcome: run.outcome,
          message: run.message,
          bankAnswers: JSON.stringify(run.answers),
          accountsRead: run.accounts.length,
          transactionsFetched: run.accounts.reduce(
            (total, data) => total + data.transactions.length,
            0,
          ),
        })}
      `;
      const summaries = yield* Effect.forEach(run.accounts, (data) =>
        writeAccount(run, data),
      );
      for (const event of run.events) {
        yield* sql`
          insert into approval_event ${sql.insert({
            kind: event.kind,
            occurredAt: event.at,
            syncRunId: run.id,
            detail: event.detail,
          })}
        `;
      }
      if (run.connection !== undefined) {
        yield* sql`
          insert into bank_connection ${sql.insert({
            id: 1,
            bankingInformation: JSON.stringify(
              run.connection.bankingInformation,
            ),
            tanMethodId: run.connection.tanMethodId ?? null,
            tanMediaName: run.connection.tanMediaName ?? null,
            updatedAt: run.finishedAt,
          })}
          on conflict (id) do update set
            banking_information = excluded.banking_information,
            tan_method_id = excluded.tan_method_id,
            tan_media_name = excluded.tan_media_name,
            updated_at = excluded.updated_at
        `;
      }
      const summary: WriteSummary = {
        accountsAdded: summaries.reduce((t, s) => t + s.accountsAdded, 0),
        balancesAdded: summaries.reduce((t, s) => t + s.balancesAdded, 0),
        transactionsAdded: summaries.reduce(
          (t, s) => t + s.transactionsAdded,
          0,
        ),
      };
      return summary;
    }),
  );
});
