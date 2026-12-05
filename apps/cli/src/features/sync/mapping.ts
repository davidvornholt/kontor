import type {
  AccountBalance,
  BankAccount,
  Statement,
  Transaction,
} from '@davidvornholt/lib-fints';
import { bankDate } from '@kontor/archive/dates';
import { centsFromNumber } from '@kontor/archive/money';
import type { StatementFormat } from './bank-session';
import { fingerprintOf, withOccurrences } from './fingerprint';

// lib-fints's parsed statements and balances as rows for the archive.
// lib-fints reports a missing field as '' and dates as local Dates; Kontor
// stores null and the calendar day in the bank's time zone.

export type AccountRecord = {
  readonly iban: string;
  readonly bic: string | null;
  readonly accountNumber: string;
  readonly subAccount: string | null;
  readonly bankCode: string;
  readonly holder: string | null;
  readonly product: string | null;
  readonly currency: string;
};

export type BalanceRecord = {
  readonly balanceDate: string;
  readonly bookedCents: bigint;
  readonly availableCents: bigint | null;
  readonly creditLimitCents: bigint | null;
  readonly currency: string;
};

export type TransactionRecord = {
  readonly fingerprint: string;
  // The fingerprint and occurrence lib-fints 1.5.3 gave this booking, when
  // the fingerprint differs.
  readonly legacy: {
    readonly fingerprint: string;
    readonly occurrence: number;
  } | null;
  readonly occurrence: number;
  readonly bookingDate: string;
  readonly valueDate: string;
  readonly amountCents: bigint;
  readonly currency: string;
  readonly counterpartyName: string | null;
  readonly counterpartyIban: string | null;
  readonly counterpartyBic: string | null;
  readonly remittance: string | null;
  readonly endToEndReference: string | null;
  readonly mandateReference: string | null;
  readonly creditorId: string | null;
  readonly bankReference: string | null;
  readonly customerReference: string | null;
  readonly bookingText: string | null;
  readonly transactionCode: string | null;
  readonly sourceFormat: StatementFormat;
  readonly raw: unknown;
};

// Values banks send to say "none".
const noneMarkers = new Set(['NONREF', 'NOTPROVIDED']);

const text = (value: string | undefined): string | null => {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' || noneMarkers.has(trimmed)
    ? null
    : trimmed;
};

const validDate = (value: Date | undefined): value is Date =>
  value instanceof Date && !Number.isNaN(value.getTime());

export const accountRecord = (account: BankAccount): AccountRecord => ({
  iban: account.iban ?? '',
  bic: text(account.bic),
  accountNumber: account.accountNumber,
  subAccount: text(account.subAccountId),
  bankCode: account.bank.bankId,
  holder: text(account.holder1),
  product: text(account.product),
  currency: account.currency,
});

export const balanceRecord = (
  balance: AccountBalance,
  account: AccountRecord,
): BalanceRecord => ({
  balanceDate: bankDate(balance.date),
  bookedCents: centsFromNumber(balance.balance),
  availableCents:
    balance.availableAmount === undefined
      ? null
      : centsFromNumber(balance.availableAmount),
  creditLimitCents:
    balance.creditLimit === undefined
      ? null
      : centsFromNumber(balance.creditLimit),
  currency: balance.currency === '' ? account.currency : balance.currency,
});

// The transaction as lib-fints parsed it, dates as ISO strings, kept for
// fields Kontor does not map yet.
const rawOf = (transaction: Transaction): unknown =>
  JSON.parse(JSON.stringify(transaction));

// An MT940 entry date has no year. lib-fints up to 1.5.3 took the value
// date's year, or the year before when the entry's month came after the value
// date's; 1.5.4 takes the year nearest the value date. Bookings archived
// before keep the old year in their fingerprint, so the archive writes skip
// a booking archived under the old one.
const legacyBookingDate = (bookingDate: string, valueDate: string): string => {
  const [valueYear = 0, valueMonth = 0] = valueDate.split('-').map(Number);
  const [, month = 0, day = 0] = bookingDate.split('-').map(Number);
  const year = month <= valueMonth ? valueYear : valueYear - 1;
  // Date.UTC rolls 29 February over to 1 March as lib-fints's Date did.
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
};

const transactionRecord = (
  transaction: Transaction,
  currency: string,
  sourceFormat: StatementFormat,
) => {
  const valueDate = bankDate(transaction.valueDate);
  const bookingDate = validDate(transaction.entryDate)
    ? bankDate(transaction.entryDate)
    : valueDate;
  const amountCents = centsFromNumber(transaction.amount);
  const counterpartyIban = text(transaction.remoteAccountNumber);
  const remittance = text(transaction.purpose);
  const identity = {
    bookingDate,
    valueDate,
    amountCents,
    currency,
    counterpartyIban,
    remittance,
  };
  const legacyDate =
    sourceFormat === 'mt940' && validDate(transaction.entryDate)
      ? legacyBookingDate(bookingDate, valueDate)
      : bookingDate;
  return {
    fingerprint: fingerprintOf(identity),
    legacyFingerprint:
      legacyDate === bookingDate
        ? null
        : fingerprintOf({ ...identity, bookingDate: legacyDate }),
    bookingDate,
    valueDate,
    amountCents,
    currency,
    counterpartyName: text(transaction.remoteName),
    counterpartyIban,
    counterpartyBic: text(transaction.remoteBankId),
    remittance,
    endToEndReference: text(transaction.e2eReference),
    mandateReference: text(transaction.mandateReference),
    creditorId: text(transaction.remoteIdentifier),
    bankReference: text(transaction.bankReference),
    customerReference: text(transaction.customerReference),
    bookingText: text(transaction.bookingText),
    transactionCode: text(transaction.transactionCode),
    sourceFormat,
    raw: rawOf(transaction),
  };
};

// The bookings of one fetch, numbered among equals. Call it once per bank
// request: a request sees whole days, so its numbering matches any other
// request that covers the same day.
export const transactionRecords = (
  statements: ReadonlyArray<Statement>,
  account: AccountRecord,
  sourceFormat: StatementFormat,
): ReadonlyArray<TransactionRecord> => {
  const records = withOccurrences(
    statements.flatMap((statement) =>
      statement.transactions.map((transaction) =>
        transactionRecord(
          transaction,
          text(statement.closingBalance?.currency) ?? account.currency,
          sourceFormat,
        ),
      ),
    ),
  );
  // Numbered among the fingerprints lib-fints 1.5.3 gave, as it was then:
  // two bookings can share one, such as 29 February and 1 March.
  const legacyOccurrences = withOccurrences(
    records.map((record) => ({
      fingerprint: record.legacyFingerprint ?? record.fingerprint,
    })),
  );
  return records.map(({ legacyFingerprint, ...record }, index) => ({
    ...record,
    legacy:
      legacyFingerprint === null
        ? null
        : {
            fingerprint: legacyFingerprint,
            occurrence: legacyOccurrences[index]?.occurrence ?? 0,
          },
  }));
};
