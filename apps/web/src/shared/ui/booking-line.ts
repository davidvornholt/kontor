import { formatDay, formatIban } from '../format';

// One line of a statement, and how an archived booking becomes one.

export type BookingLine = {
  readonly id: string;
  readonly bookingDate: string;
  readonly amount: string;
  readonly currency: string;
  readonly counterpartyName: string | null;
  readonly remittance: string | null;
  readonly details?: ReadonlyArray<readonly [string, string | null]>;
};

type ArchivedBooking = {
  readonly id: string;
  readonly iban: string;
  readonly bookingDate: string;
  readonly valueDate: string | null;
  readonly amount: string | null;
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

// A booking from the archive with everything the bank sent about it.
export const bookingLine = (booking: ArchivedBooking): BookingLine => ({
  id: booking.id,
  bookingDate: booking.bookingDate,
  amount: booking.amount ?? '0.00',
  currency: booking.currency,
  counterpartyName: booking.counterpartyName,
  remittance: booking.remittance,
  details: [
    ['Account', formatIban(booking.iban)],
    [
      'Value date',
      booking.valueDate === null ? null : formatDay(booking.valueDate),
    ],
    ['Type', booking.bookingText],
    [
      'Their IBAN',
      booking.counterpartyIban === null
        ? null
        : formatIban(booking.counterpartyIban),
    ],
    ['Their BIC', booking.counterpartyBic],
    ['End-to-end ref.', booking.endToEndReference],
    ['Mandate', booking.mandateReference],
    ['Creditor ID', booking.creditorId],
    ['Bank ref.', booking.bankReference],
    ['Customer ref.', booking.customerReference],
  ],
});
