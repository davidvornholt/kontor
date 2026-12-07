import { Effect } from 'effect';
import { SqlClient } from 'effect/sql/SqlClient';
import type { Fragment } from 'effect/sql/Statement';
import { formatCents } from './money';

// Hints about what an Amazon or PayPal booking paid for, from the booking
// alone: the order number or merchant it names, and for each Amazon order
// what it charged and refunded in all. The sums come from PostgreSQL in
// cents, like every other total Kontor reports. Matching a booking to its
// order mail is the mail side's job; these are the terms to search for.

// Amazon puts the order number (302-1234567-1234567) in the remittance of
// every charge and refund for that order.
const amazonOrderPattern = '[0-9]{3}-[0-9]{7}-[0-9]{7}';

// PayPal names the merchant as "Ihr Einkauf bei <merchant>" and starts the
// remittance with its own transaction reference.
const paypalMerchantPattern = 'Ihr Einkauf bei ([^,]+)';
const paypalReferencePattern = '^\\s*([0-9]{10,})';

export type PurchaseWindow = {
  readonly from: string;
  readonly to: string | undefined;
  readonly limit: number;
};

// Each list is read one row past the limit, so the caller can say that the
// period holds more than it shows instead of dropping the rest silently.
const upTo = <A>(rows: ReadonlyArray<A>, limit: number) => ({
  rows: rows.slice(0, limit),
  more: rows.length > limit,
});

const bookedIn = (
  sql: SqlClient,
  table: 't' | 'w',
  window: PurchaseWindow,
): Fragment => {
  const bookingDate = sql.literal(`${table}.booking_date`);
  return sql.and([
    sql`${bookingDate} >= ${window.from}`,
    window.to === undefined ? sql`true` : sql`${bookingDate} <= ${window.to}`,
  ]);
};

type OrderRow = {
  readonly orderNumber: string;
  readonly currency: string;
  readonly firstBooking: string;
  readonly lastBooking: string;
  readonly count: number;
  readonly chargedCents: string;
  readonly refundedCents: string;
  readonly netCents: string;
};

type PurchaseBookingRow = {
  readonly id: string;
  readonly bookingDate: string;
  readonly amountCents: string;
  readonly currency: string;
  readonly counterpartyName: string | null;
  readonly remittance: string | null;
  readonly orderNumber: string | null;
  readonly merchant: string | null;
  readonly reference: string | null;
};

const bookingOf = (row: PurchaseBookingRow) => ({
  id: row.id,
  bookingDate: row.bookingDate,
  amount: formatCents(BigInt(row.amountCents)),
  currency: row.currency,
  counterpartyName: row.counterpartyName,
  remittance: row.remittance,
});

export type PurchaseBooking = ReturnType<typeof bookingOf>;

// Amazon orders booked in the window, newest first, each with its bookings
// (also those outside the window, so a late refund still shows) and its
// totals. Amazon bookings without an order number are listed on their own.
export const listAmazonPurchases = Effect.fn('listAmazonPurchases')(function* (
  window: PurchaseWindow,
) {
  const sql = yield* SqlClient;
  const isAmazon = sql`concat_ws(' ', t.counterparty_name, t.remittance) ilike '%amazon%'`;
  const orderNumber = sql`substring(t.remittance from ${amazonOrderPattern})`;
  // The order number is extracted once per Amazon booking in `amazon`, so
  // PostgreSQL can match the orders booked in the window with a hash join.
  // Written as an IN over the extraction, it ran the regular expression for
  // every pair of Amazon bookings, which took 0.6 s for a year of them.
  const orders = upTo(
    yield* sql<OrderRow>`
    with amazon as (
      select t.booking_date, t.currency, t.amount_cents,
        ${orderNumber} as order_number
      from bank_transaction t
      where ${isAmazon}
    )
    select t.order_number, t.currency,
      min(t.booking_date)::text as first_booking,
      max(t.booking_date)::text as last_booking,
      count(*)::int as count,
      coalesce(sum(t.amount_cents) filter (where t.amount_cents < 0), 0)::text as charged_cents,
      coalesce(sum(t.amount_cents) filter (where t.amount_cents > 0), 0)::text as refunded_cents,
      sum(t.amount_cents)::text as net_cents
    from amazon t
    where t.order_number in (
      select w.order_number from amazon w
      where ${bookedIn(sql, 'w', window)}
    )
    group by 1, 2
    order by max(t.booking_date) desc, 1
    limit ${window.limit + 1}
  `,
    window.limit,
  );
  const numbers = orders.rows.map((order) => order.orderNumber);
  const bookings =
    numbers.length === 0
      ? []
      : yield* sql<PurchaseBookingRow>`
          select t.id::text as id, t.booking_date::text as booking_date,
            t.amount_cents::text as amount_cents, t.currency,
            t.counterparty_name, t.remittance, ${orderNumber} as order_number,
            null as merchant, null as reference
          from bank_transaction t
          where ${isAmazon} and ${orderNumber} in ${sql.in(numbers)}
          order by t.booking_date, t.id
        `;
  const withoutOrder = upTo(
    yield* sql<PurchaseBookingRow>`
    select t.id::text as id, t.booking_date::text as booking_date,
      t.amount_cents::text as amount_cents, t.currency,
      t.counterparty_name, t.remittance, null as order_number,
      null as merchant, null as reference
    from bank_transaction t
    where ${isAmazon} and ${orderNumber} is null and ${bookedIn(sql, 't', window)}
    order by t.booking_date desc, t.id desc
    limit ${window.limit + 1}
  `,
    window.limit,
  );
  return {
    orders: orders.rows.map((order) => ({
      orderNumber: order.orderNumber,
      currency: order.currency,
      firstBookingDate: order.firstBooking,
      lastBookingDate: order.lastBooking,
      count: order.count,
      charged: formatCents(BigInt(order.chargedCents)),
      refunded: formatCents(BigInt(order.refundedCents)),
      net: formatCents(BigInt(order.netCents)),
      bookings: bookings
        .filter(
          (booking) =>
            booking.orderNumber === order.orderNumber &&
            booking.currency === order.currency,
        )
        .map(bookingOf),
    })),
    moreOrders: orders.more,
    withoutOrder: withoutOrder.rows.map(bookingOf),
    moreWithoutOrder: withoutOrder.more,
  };
});

// PayPal bookings in the window, newest first, with the merchant and
// PayPal's reference when the remittance names them.
export const listPaypalPurchases = Effect.fn('listPaypalPurchases')(function* (
  window: PurchaseWindow,
) {
  const sql = yield* SqlClient;
  const rows = yield* sql<PurchaseBookingRow>`
    select t.id::text as id, t.booking_date::text as booking_date,
      t.amount_cents::text as amount_cents, t.currency,
      t.counterparty_name, t.remittance, null as order_number,
      btrim(substring(t.remittance from ${paypalMerchantPattern})) as merchant,
      substring(t.remittance from ${paypalReferencePattern}) as reference
    from bank_transaction t
    where concat_ws(' ', t.counterparty_name, t.remittance) ilike '%paypal%'
      and ${bookedIn(sql, 't', window)}
    order by t.booking_date desc, t.id desc
    limit ${window.limit + 1}
  `;
  const { rows: shown, more } = upTo(rows, window.limit);
  return {
    bookings: shown.map((row) => ({
      ...bookingOf(row),
      merchant: row.merchant === '' ? null : row.merchant,
      reference: row.reference,
    })),
    more,
  };
});
