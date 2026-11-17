import { Effect } from 'effect';
import { SqlClient } from 'effect/sql/SqlClient';
import type { Fragment } from 'effect/sql/Statement';
import { normalizeIban, type TransactionFilter } from './filter';
import { formatCents } from './money';

// The read side of the archive, which is all the agent door and the web
// page reach. Every amount and total comes out of PostgreSQL as exact cents
// and is formatted here, so nobody has to add numbers up from a listing.

const isoTimestamp = (column: string) =>
  `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const money = (cents: string | null): string | null =>
  cents === null ? null : formatCents(BigInt(cents));

type AccountRow = {
  readonly iban: string;
  readonly bic: string | null;
  readonly accountNumber: string;
  readonly holder: string | null;
  readonly product: string | null;
  readonly currency: string;
  readonly firstSeenAt: string;
  readonly lastBooking: string | null;
};

export const listAccounts = Effect.fn('listAccounts')(function* () {
  const sql = yield* SqlClient;
  const rows = yield* sql<AccountRow>`
    select account.iban, account.bic, account.account_number, account.holder,
      account.product, account.currency,
      ${sql.literal(isoTimestamp('account.first_seen_at'))} as first_seen_at,
      (select max(booking_date)::text from bank_transaction
        where bank_transaction.account_id = account.id) as last_booking
    from account
    order by account.id
  `;
  return rows.map((row) => ({
    iban: row.iban,
    bic: row.bic,
    accountNumber: row.accountNumber,
    holder: row.holder,
    product: row.product,
    currency: row.currency,
    firstSeenAt: row.firstSeenAt,
    lastBookingDate: row.lastBooking,
  }));
});

type BalanceRow = {
  readonly iban: string;
  readonly balanceDate: string;
  readonly bookedCents: string;
  readonly availableCents: string | null;
  readonly creditLimitCents: string | null;
  readonly currency: string;
  readonly observedAt: string;
};

const balanceOf = (row: BalanceRow) => ({
  iban: row.iban,
  balanceDate: row.balanceDate,
  booked: money(row.bookedCents),
  available: money(row.availableCents),
  creditLimit: money(row.creditLimitCents),
  currency: row.currency,
  observedAt: row.observedAt,
});

// The latest balance of each account, or with `history` every balance
// Kontor has observed, newest first.
export const listBalances = Effect.fn('listBalances')(function* (options: {
  readonly account: string | undefined;
  readonly history: boolean;
  readonly limit: number;
}) {
  const sql = yield* SqlClient;
  const account =
    options.account === undefined
      ? sql`true`
      : sql`account.iban = ${normalizeIban(options.account)}`;
  const columns =
    sql.literal(`account.iban, balance.balance_date::text as balance_date,
      balance.booked_cents::text as booked_cents,
      balance.available_cents::text as available_cents,
      balance.credit_limit_cents::text as credit_limit_cents,
      balance.currency, ${isoTimestamp('balance.observed_at')} as observed_at`);
  const rows = options.history
    ? yield* sql<BalanceRow>`
        select ${columns}
        from balance_observation balance
        join account on account.id = balance.account_id
        where ${account}
        order by balance.observed_at desc, balance.id desc
        limit ${options.limit}
      `
    : yield* sql<BalanceRow>`
        select distinct on (balance.account_id) ${columns}
        from balance_observation balance
        join account on account.id = balance.account_id
        where ${account}
        order by balance.account_id, balance.observed_at desc, balance.id desc
      `;
  return rows.map(balanceOf);
});

const likePattern = (text: string): string =>
  `%${text.replaceAll(/[\\%_]/gu, (character) => `\\${character}`)}%`;

const conditions = (sql: SqlClient, filter: TransactionFilter): Fragment => {
  const clauses: Array<Fragment> = [];
  if (filter.account !== undefined) {
    clauses.push(sql`account.iban = ${filter.account}`);
  }
  if (filter.from !== undefined) {
    clauses.push(sql`t.booking_date >= ${filter.from}`);
  }
  if (filter.to !== undefined) {
    clauses.push(sql`t.booking_date <= ${filter.to}`);
  }
  if (filter.text !== undefined) {
    clauses.push(sql`concat_ws(' ', t.remittance, t.counterparty_name,
      t.counterparty_iban, t.booking_text, t.end_to_end_reference,
      t.mandate_reference, t.creditor_id, t.customer_reference,
      t.bank_reference) ilike ${likePattern(filter.text)}`);
  }
  if (filter.counterparty !== undefined) {
    clauses.push(sql`(t.counterparty_name ilike ${likePattern(filter.counterparty)}
      or t.counterparty_iban = ${normalizeIban(filter.counterparty)})`);
  }
  if (filter.amount !== undefined) {
    const cents = filter.amount.cents.toString();
    clauses.push(
      filter.amount.signed
        ? sql`t.amount_cents = ${cents}`
        : sql`abs(t.amount_cents) = ${cents}`,
    );
  }
  if (filter.minAmount !== undefined) {
    clauses.push(sql`abs(t.amount_cents) >= ${filter.minAmount.toString()}`);
  }
  if (filter.maxAmount !== undefined) {
    clauses.push(sql`abs(t.amount_cents) <= ${filter.maxAmount.toString()}`);
  }
  if (filter.direction === 'in') {
    clauses.push(sql`t.amount_cents > 0`);
  }
  if (filter.direction === 'out') {
    clauses.push(sql`t.amount_cents < 0`);
  }
  return sql.and(clauses);
};

type TransactionRow = {
  readonly id: string;
  readonly iban: string;
  readonly bookingDate: string;
  readonly valueDate: string | null;
  readonly amountCents: string;
  readonly currency: string;
  readonly counterpartyName: string | null;
  readonly counterpartyIban: string | null;
  readonly counterpartyBic: string | null;
  readonly remittance: string | null;
  readonly endToEndReference: string | null;
  readonly mandateReference: string | null;
  readonly creditorId: string | null;
  readonly bookingText: string | null;
  readonly bankReference: string | null;
  readonly customerReference: string | null;
};

const transactionOf = (row: TransactionRow) => ({
  id: row.id,
  iban: row.iban,
  bookingDate: row.bookingDate,
  valueDate: row.valueDate,
  amount: money(row.amountCents),
  currency: row.currency,
  counterpartyName: row.counterpartyName,
  counterpartyIban: row.counterpartyIban,
  counterpartyBic: row.counterpartyBic,
  remittance: row.remittance,
  endToEndReference: row.endToEndReference,
  mandateReference: row.mandateReference,
  creditorId: row.creditorId,
  bookingText: row.bookingText,
  bankReference: row.bankReference,
  customerReference: row.customerReference,
});

// Newest first. `more` says the limit cut the list short.
export const listTransactions = Effect.fn('listTransactions')(function* (
  filter: TransactionFilter,
  limit: number,
) {
  const sql = yield* SqlClient;
  const rows = yield* sql<TransactionRow>`
    select t.id::text as id, account.iban, t.booking_date::text as booking_date,
      t.value_date::text as value_date, t.amount_cents::text as amount_cents,
      t.currency, t.counterparty_name, t.counterparty_iban, t.counterparty_bic,
      t.remittance, t.end_to_end_reference, t.mandate_reference, t.creditor_id,
      t.booking_text, t.bank_reference, t.customer_reference
    from bank_transaction t
    join account on account.id = t.account_id
    where ${conditions(sql, filter)}
    order by t.booking_date desc, t.id desc
    limit ${limit + 1}
  `;
  return {
    transactions: rows.slice(0, limit).map(transactionOf),
    more: rows.length > limit,
  };
});

export const groupings = ['none', 'month', 'counterparty', 'account'] as const;

export type Grouping = (typeof groupings)[number];

const groupExpression: Record<Grouping, string> = {
  none: `'all'`,
  month: `to_char(t.booking_date, 'YYYY-MM')`,
  counterparty: `coalesce(t.counterparty_name, t.counterparty_iban, '(none)')`,
  account: 'account.iban',
};

type TotalRow = {
  readonly grp: string;
  readonly currency: string;
  readonly count: number;
  readonly incoming: string;
  readonly outgoing: string;
  readonly net: string;
};

// Sums per group and currency, computed in cents by PostgreSQL.
export const computeTotals = Effect.fn('computeTotals')(function* (
  filter: TransactionFilter,
  grouping: Grouping,
) {
  const sql = yield* SqlClient;
  const rows = yield* sql<TotalRow>`
    select ${sql.literal(groupExpression[grouping])} as grp, t.currency,
      count(*)::int as count,
      coalesce(sum(t.amount_cents) filter (where t.amount_cents > 0), 0)::text as incoming,
      coalesce(sum(t.amount_cents) filter (where t.amount_cents < 0), 0)::text as outgoing,
      coalesce(sum(t.amount_cents), 0)::text as net
    from bank_transaction t
    join account on account.id = t.account_id
    where ${conditions(sql, filter)}
    group by 1, 2
    order by 1, 2
  `;
  return rows.map((row) => ({
    group: row.grp,
    currency: row.currency,
    count: row.count,
    incoming: money(row.incoming),
    outgoing: money(row.outgoing),
    net: money(row.net),
  }));
});
