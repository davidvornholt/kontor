import {
  buildPain001,
  PAIN_001_001_09,
  SepaValidationError,
} from '@davidvornholt/lib-fints';
import { formatCents, parseAmount } from '@kontor/archive/money';
import { Clock, Effect } from 'effect';
import { SqlClient } from 'effect/sql/SqlClient';
import { PaymentError } from './errors/errors';

// Payments an agent proposes and the user approves (issue #7). A proposal only
// writes a row: nothing reaches the bank until `kontor approve-payment`, which
// the user's approval in the thread starts, and the bank then asks for their
// pushTAN. These commands are served by the payment door, never by the
// read-only agent door.

export type PaymentStatus =
  | 'proposed'
  | 'cancelled'
  | 'submitted'
  | 'executed'
  | 'payee_mismatch'
  | 'not_executed'
  | 'outcome_unclear';

// Verification of payee as lib-fints reported it, kept for the record.
export type PayeeCheck = {
  readonly result: 'match' | 'closeMatch' | 'noMatch' | 'notApplicable';
  readonly code: string | null;
  readonly suggestedName: string | null;
  readonly notApplicableReason: string | null;
  readonly notice: string | null;
};

export type PaymentRow = {
  readonly id: string;
  readonly proposedAt: string;
  readonly invoice: string;
  readonly payeeName: string;
  readonly payeeIban: string;
  readonly amountCents: string;
  readonly reference: string;
  readonly fromIban: string;
  readonly endToEndId: string;
  readonly paidBeforeCount: number;
  readonly lastPaidOn: string | null;
  readonly status: PaymentStatus;
  readonly approvedAt: string | null;
  readonly finishedAt: string | null;
  readonly payeeCheck: PayeeCheck | null;
  readonly message: string | null;
};

export const paymentView = (row: PaymentRow) => ({
  id: row.id,
  status: row.status,
  invoice: row.invoice,
  payee: row.payeeName,
  iban: row.payeeIban,
  amount: formatCents(BigInt(row.amountCents)),
  currency: 'EUR',
  reference: row.reference,
  fromAccount: row.fromIban,
  paidBefore: {
    times: row.paidBeforeCount,
    lastOn: row.lastPaidOn,
  },
  verificationOfPayee: row.payeeCheck,
  proposedAt: row.proposedAt,
  approvedAt: row.approvedAt,
  finishedAt: row.finishedAt,
  message: row.message,
});

const isoOf = (column: string) =>
  `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const selectPayment = `
  select id, ${isoOf('proposed_at')} as proposed_at, invoice, payee_name,
    payee_iban, amount_cents::text as amount_cents, reference, from_iban,
    end_to_end_id, paid_before_count, last_paid_on::text as last_paid_on,
    status, ${isoOf('approved_at')} as approved_at,
    ${isoOf('finished_at')} as finished_at, payee_check, message
  from payment`;

export const readPayment = Effect.fn('readPayment')(function* (id: string) {
  const sql = yield* SqlClient;
  if (!uuidPattern.test(id)) {
    return yield* new PaymentError({ message: `No payment has the id ${id}.` });
  }
  const [row] = yield* sql.unsafe<PaymentRow>(
    `${selectPayment} where id = $1`,
    [id],
  );
  if (row === undefined) {
    return yield* new PaymentError({ message: `No payment has the id ${id}.` });
  }
  return row;
});

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

const recentLimit = 20;

export const listPayments = Effect.fn('listPayments')(function* () {
  const sql = yield* SqlClient;
  const rows = yield* sql.unsafe<PaymentRow>(
    `${selectPayment} order by proposed_at desc limit ${recentLimit}`,
  );
  return rows.map(paymentView);
});

export type ProposalInput = {
  readonly invoice: string;
  readonly payee: string;
  readonly iban: string;
  readonly amount: string;
  readonly reference: string;
  readonly from: string | undefined;
};

const maxInvoiceLength = 500;

const centsPerEuro = 100;

// lib-fints takes the amount in euros, and writes it with two decimals.
export const eurosOf = (cents: bigint | string): number =>
  Number(cents) / centsPerEuro;

export const compactIban = (iban: string): string =>
  iban.replaceAll(/\s/gu, '').toUpperCase();

// The amount as a positive number of cents, written without a sign.
export const paymentCents = (
  amount: string,
): Effect.Effect<bigint, PaymentError> => {
  const parsed = parseAmount(amount);
  return parsed === undefined || parsed.signed || parsed.cents <= 0n
    ? Effect.fail(
        new PaymentError({
          message: `The amount must be a positive number of euros such as 89.99, not "${amount}".`,
        }),
      )
    : Effect.succeed(parsed.cents);
};

// The account the money comes from: the one named, which must be in the
// archive, or the only archived account.
const debtorAccount = Effect.fn('debtorAccount')(function* (
  from: string | undefined,
) {
  const sql = yield* SqlClient;
  const accounts = yield* sql<{
    readonly iban: string;
    readonly bic: string | null;
    readonly holder: string | null;
  }>`select iban, bic, holder from account order by iban`;
  const wanted = from === undefined ? undefined : compactIban(from);
  const matching = accounts.filter(
    (candidate) => wanted === undefined || candidate.iban === wanted,
  );
  const [only, ...others] = matching;
  if (only === undefined || others.length > 0) {
    return yield* new PaymentError({
      message:
        wanted === undefined
          ? `Name the account to pay from with --from; the archive holds ${accounts.map((candidate) => candidate.iban).join(', ') || 'no account yet'}.`
          : `The archive holds no account ${wanted}.`,
    });
  }
  return only;
});

// Builds the transfer's pain.001 once, as lib-fints will, so an IBAN, name,
// amount or reference the bank would never accept fails here and not after
// the user approved it.
const checkTransfer = (
  debtor: { readonly iban: string; readonly holder: string | null },
  transfer: {
    readonly name: string;
    readonly iban: string;
    readonly cents: bigint;
    readonly purpose: string;
    readonly endToEndId: string;
  },
): Effect.Effect<void, PaymentError> =>
  Effect.try({
    try: () => {
      buildPain001(
        { name: debtor.holder ?? 'Kontor', iban: debtor.iban },
        {
          name: transfer.name,
          iban: transfer.iban,
          amount: eurosOf(transfer.cents),
          purpose: transfer.purpose,
          endToEndId: transfer.endToEndId,
        },
        PAIN_001_001_09,
      );
    },
    catch: (cause) =>
      new PaymentError({
        message:
          cause instanceof SepaValidationError
            ? `The bank would not accept this transfer: ${cause.message}.`
            : 'The transfer could not be prepared.',
      }),
  }).pipe(Effect.asVoid);

// How often the archive shows money going to the IBAN, and when last.
const paidBefore = Effect.fn('paidBefore')(function* (iban: string) {
  const sql = yield* SqlClient;
  const [row] = yield* sql<{
    readonly times: number;
    readonly lastOn: string | null;
  }>`
    select count(*)::int as times, max(booking_date)::text as last_on
    from bank_transaction
    where amount_cents < 0
      and upper(replace(counterparty_iban, ' ', '')) = ${iban}`;
  return { times: row?.times ?? 0, lastOn: row?.lastOn ?? null };
});

// Kontor's end-to-end reference, which the bank passes to the payee and
// which comes back in the booking: unique per payment, at most 35 characters.
const endToEndIdLength = 20;

const endToEndIdFor = (id: string): string =>
  `KONTOR-${id.replaceAll('-', '').slice(0, endToEndIdLength).toUpperCase()}`;

// The payment_unresolved_key index refused the proposal: a payment with the
// same IBAN, amount and reference is open, or may have been paid.
const unresolvedDuplicate = Effect.fn('unresolvedDuplicate')(function* (key: {
  readonly iban: string;
  readonly cents: bigint;
  readonly reference: string;
}) {
  const sql = yield* SqlClient;
  const [other] = yield* sql<{ readonly id: string; readonly status: string }>`
    select id, status from payment
    where status in ('proposed', 'submitted', 'outcome_unclear')
      and payee_iban = ${key.iban} and amount_cents = ${key.cents.toString()}
      and reference = ${key.reference}`;
  const id = other?.id ?? '';
  const messages: Record<string, string> = {
    proposed: `Payment ${id} with the same IBAN, amount and reference is waiting for the user's approval; show it instead of proposing it again.`,
    submitted: `Payment ${id} with the same IBAN, amount and reference is being sent right now; wait for it and show its outcome with kontor-pay payments --id ${id}.`,
  };
  return yield* new PaymentError({
    message:
      messages[other?.status ?? ''] ??
      `Payment ${id} with the same IBAN, amount and reference may have been paid (outcome_unclear), so Kontor does not propose it again. The user finds out from their bank whether that order was executed; a payment it shows no booking for yet may still be executed.`,
  });
});

export const proposePayment = Effect.fn('proposePayment')(function* (
  input: ProposalInput,
) {
  const sql = yield* SqlClient;
  const invoice = input.invoice.trim();
  if (invoice === '' || invoice.length > maxInvoiceLength) {
    return yield* new PaymentError({
      message: `Describe the invoice in 1 to ${maxInvoiceLength} characters: who sent it, its number and date.`,
    });
  }
  const reference = input.reference.trim();
  if (reference === '') {
    return yield* new PaymentError({
      message: 'The reference must not be empty; use the invoice number.',
    });
  }
  const payee = input.payee.trim();
  const iban = compactIban(input.iban);
  const cents = yield* paymentCents(input.amount);
  const debtor = yield* debtorAccount(input.from);
  const id = crypto.randomUUID();
  const endToEndId = endToEndIdFor(id);
  yield* checkTransfer(debtor, {
    name: payee,
    iban,
    cents,
    purpose: reference,
    endToEndId,
  });
  const history = yield* paidBefore(iban);
  const proposedAt = new Date(yield* Clock.currentTimeMillis).toISOString();
  const inserted = yield* sql`
    insert into payment ${sql.insert({
      id,
      proposedAt,
      invoice,
      payeeName: payee,
      payeeIban: iban,
      amountCents: cents.toString(),
      reference,
      fromIban: debtor.iban,
      endToEndId,
      paidBeforeCount: history.times,
      lastPaidOn: history.lastOn,
      status: 'proposed',
    })}
    on conflict do nothing
    returning id`;
  if (inserted.length === 0) {
    return yield* unresolvedDuplicate({ iban, cents, reference });
  }
  return paymentView(yield* readPayment(id));
});

// Drops a proposal the user did not approve. A payment Kontor sent to the bank
// can no longer be cancelled here.
export const cancelPayment = Effect.fn('cancelPayment')(function* (id: string) {
  const sql = yield* SqlClient;
  const payment = yield* readPayment(id);
  const finishedAt = new Date(yield* Clock.currentTimeMillis).toISOString();
  const updated = yield* sql`
    update payment set status = 'cancelled', finished_at = ${finishedAt}
    where id = ${payment.id} and status = 'proposed'
    returning id`;
  if (updated.length === 0) {
    return yield* new PaymentError({
      message: `Payment ${id} is ${payment.status}, so it cannot be cancelled.`,
    });
  }
  return paymentView(yield* readPayment(id));
});
