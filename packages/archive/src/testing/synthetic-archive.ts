import { createPool } from '@kontor/db/connections';
import { addDays } from '../dates';

// A small synthetic archive for tests and screenshots: two accounts of an
// invented holder, a sync and an approval, and bookings that cover what the
// read side tells apart (an Amazon order charged in two parts and partly
// refunded, an Amazon booking without an order number, PayPal purchases
// with and without a merchant, markup in a remittance). Nothing here comes
// from a real bank.

export const syntheticHolder = 'Alex Beispiel';
export const syntheticCurrentAccount = 'DE02120300000000202051';
export const syntheticSavingsAccount = 'DE89370400440532013000';
export const syntheticAmazonOrder = '302-7654321-7654321';
export const syntheticHostileRemittance =
  '<script>alert("kontor")</script> Rechnung 42';

const currentBookedCents = 427_130;
const savingsBookedCents = 1_250_000;
const creditLimitCents = 200_000;

type SyntheticBooking = {
  readonly account: string;
  readonly daysAgo: number;
  readonly cents: number;
  readonly counterparty: string | null;
  readonly remittance: string;
  readonly bookingText?: string;
};

const bookings = (): ReadonlyArray<SyntheticBooking> => [
  {
    account: syntheticCurrentAccount,
    daysAgo: 60,
    cents: 312_000,
    counterparty: 'Beispiel Werke AG',
    remittance: 'Gehalt September',
    bookingText: 'LOHN GEHALT',
  },
  {
    account: syntheticCurrentAccount,
    daysAgo: 58,
    cents: -98_000,
    counterparty: 'Wohnbau Musterstadt eG',
    remittance: 'Miete Oktober Whg 3',
  },
  {
    account: syntheticCurrentAccount,
    daysAgo: 30,
    cents: 312_000,
    counterparty: 'Beispiel Werke AG',
    remittance: 'Gehalt Oktober',
    bookingText: 'LOHN GEHALT',
  },
  {
    account: syntheticCurrentAccount,
    daysAgo: 21,
    cents: -2499,
    counterparty: 'AMAZON PAYMENTS EUROPE S.C.A.',
    remittance: `${syntheticAmazonOrder} Amazon.de 9Z8Y7X6W5V4U3T2S`,
  },
  {
    account: syntheticCurrentAccount,
    daysAgo: 18,
    cents: -1250,
    counterparty: 'AMAZON PAYMENTS EUROPE S.C.A.',
    remittance: `${syntheticAmazonOrder} Amazon.de 1Q2W3E4R5T6Z7U8I`,
  },
  {
    account: syntheticCurrentAccount,
    daysAgo: 16,
    cents: -899,
    counterparty: 'Amazon Digital Germany GmbH',
    remittance: 'Amazon Prime Mitgliedschaft',
  },
  {
    account: syntheticCurrentAccount,
    daysAgo: 14,
    cents: -1999,
    counterparty: 'PayPal Europe S.a.r.l. et Cie S.C.A',
    remittance:
      '1029384756102 PP.5566.PP . Musikladen, Ihr Einkauf bei Musikladen',
  },
  {
    account: syntheticCurrentAccount,
    daysAgo: 9,
    cents: -4200,
    counterparty: 'PayPal Europe S.a.r.l. et Cie S.C.A',
    remittance: '1092837465019 PP.5566.PP . PayPal Zahlung',
  },
  {
    account: syntheticCurrentAccount,
    daysAgo: 7,
    cents: -3480,
    counterparty: 'Biomarkt am Platz',
    remittance: 'Kartenzahlung girocard',
  },
  {
    account: syntheticCurrentAccount,
    daysAgo: 4,
    cents: -1500,
    counterparty: 'Malermeister Beispiel',
    remittance: syntheticHostileRemittance,
  },
  {
    account: syntheticCurrentAccount,
    daysAgo: 2,
    cents: 1250,
    counterparty: 'AMAZON PAYMENTS EUROPE S.C.A.',
    remittance: `Erstattung ${syntheticAmazonOrder} Amazon.de`,
  },
  {
    account: syntheticSavingsAccount,
    daysAgo: 30,
    cents: 50_000,
    counterparty: syntheticHolder,
    remittance: 'Sparen Oktober',
  },
];

// Fills a freshly migrated database, connecting as its owner or a superuser.
export const seedSyntheticArchive = async (
  url: string,
  today: string,
): Promise<void> => {
  const pool = createPool(url);
  const client = await pool.connect();
  const runId = crypto.randomUUID();
  const syncedAt = `${today}T05:00:00Z`;
  try {
    await client.query('begin');
    await client.query(
      `insert into sync_run (id, kind, started_at, finished_at, outcome, accounts_read, transactions_fetched)
       values ($1, 'login', $2::timestamptz - interval '1 minute', $2, 'ok', 2, $3)`,
      [runId, syncedAt, bookings().length],
    );
    await client.query(
      `insert into approval_event (kind, occurred_at, sync_run_id)
       values ('approved', $1::timestamptz - interval '30 seconds', $2)`,
      [syncedAt, runId],
    );
    await client.query(
      `insert into account (iban, bic, account_number, bank_code, holder, product, currency, first_sync_run_id)
       values ($1, 'BYLADEM1001', '0000202051', '12030000', $3, 'Girokonto', 'EUR', $4),
              ($2, 'COBADEFFXXX', '0532013000', '37040044', $3, 'Tagesgeld', 'EUR', $4)`,
      [
        syntheticCurrentAccount,
        syntheticSavingsAccount,
        syntheticHolder,
        runId,
      ],
    );
    await client.query(
      `insert into balance_observation (account_id, sync_run_id, observed_at, balance_date, booked_cents, available_cents, credit_limit_cents, currency)
       select id, $1, $2, $3, case when iban = $4 then $5::bigint else $6::bigint end,
         case when iban = $4 then $7::bigint end,
         case when iban = $4 then $8::bigint end, 'EUR'
       from account`,
      [
        runId,
        syncedAt,
        today,
        syntheticCurrentAccount,
        currentBookedCents,
        savingsBookedCents,
        currentBookedCents + creditLimitCents,
        creditLimitCents,
      ],
    );
    for (const [index, booking] of bookings().entries()) {
      const date = addDays(today, -booking.daysAgo);
      // biome-ignore lint/performance/noAwaitInLoops: one connection inside one transaction takes its statements one after another.
      await client.query(
        `insert into bank_transaction (account_id, fingerprint, occurrence, booking_date, value_date, amount_cents, currency,
           counterparty_name, remittance, booking_text, source_format, raw, sync_run_id)
         select id, $2, 0, $3, $3, $4, 'EUR', $5, $6, $7, 'camt', '{}'::jsonb, $8
         from account where iban = $1`,
        [
          booking.account,
          `synthetic-${index}`,
          date,
          booking.cents,
          booking.counterparty,
          booking.remittance,
          booking.bookingText ??
            (booking.cents < 0 ? 'FOLGELASTSCHRIFT' : 'GUTSCHRIFT'),
          runId,
        ],
      );
    }
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
};
