import { addDays } from '@kontor/archive/dates';
import type { SimulatedAccount, SimulatedTransaction } from './statements';
import type { SimulatedPayee } from './transfers';

// David's simulated accounts: a current account with CAMT statements and a
// savings account the bank offers only MT940 for. Bookings reach back 150
// days, so a first fetch of 85 days leaves older ones for a deep-history
// login, and include the cases Kontor must keep apart: two identical card
// payments on one day, umlauts, Amazon and PayPal payments, a refund. Every
// IBAN carries valid check digits, because lib-fints checks them before a
// transfer.

export const simulatedLogin = 'david.sim';
export const simulatedPin = '24680';
export const simulatedBankCode = '12030000';
export const simulatedHolder = 'David Vornholt';

type BookingDetails = Partial<SimulatedTransaction> & {
  readonly counterpartyName: string;
  readonly remittance: string;
};

const booking = (
  today: string,
  daysAgo: number,
  amountCents: number,
  details: BookingDetails,
): SimulatedTransaction => {
  const date = addDays(today, -daysAgo);
  return {
    bookingDate: date,
    valueDate: date,
    amountCents,
    bookingText: amountCents < 0 ? 'FOLGELASTSCHRIFT' : 'GUTSCHRIFT',
    bankReference: `SIM${daysAgo}${Math.abs(amountCents)}`,
    ...details,
  };
};

const currentAccountBookings = (today: string): Array<SimulatedTransaction> => [
  booking(today, 150, 250_000, {
    counterpartyName: 'Arbeitgeber GmbH',
    remittance: 'Gehalt Mai',
    counterpartyIban: 'DE89370400440532013000',
    counterpartyBic: 'COBADEFFXXX',
    bookingText: 'LOHN GEHALT',
  }),
  booking(today, 120, -8999, {
    counterpartyName: 'Stadtwerke Köln',
    remittance: 'Abschlag Strom Juni',
    counterpartyIban: 'DE02370501980001802057',
    mandateReference: 'SWK-4711',
    creditorId: 'DE98ZZZ09999999999',
    endToEndReference: 'SWK-2026-06',
  }),
  booking(today, 95, -4500, {
    counterpartyName: 'Bäckerei Müller',
    remittance: 'Kartenzahlung',
  }),
  booking(today, 80, 250_000, {
    counterpartyName: 'Arbeitgeber GmbH',
    remittance: 'Gehalt August',
    counterpartyIban: 'DE89370400440532013000',
    counterpartyBic: 'COBADEFFXXX',
    bookingText: 'LOHN GEHALT',
  }),
  booking(today, 40, -3499, {
    counterpartyName: 'AMAZON PAYMENTS EUROPE S.C.A.',
    remittance: '302-1234567-1234567 Amazon.de 1A2B3C4D5E6F7G8H',
    counterpartyIban: 'DE87300308801908262006',
    endToEndReference: '1A2B3C4D5E6F7G8H',
    mandateReference: 'AMZ-MANDATE-1',
  }),
  booking(today, 12, -1999, {
    counterpartyName: 'PayPal Europe S.a.r.l. et Cie S.C.A',
    remittance: '1043928374652 PP.1234.PP . Spotify, Ihr Einkauf bei Spotify',
    counterpartyIban: 'LU89751000135104200E',
    endToEndReference: '1043928374652',
  }),
  booking(today, 5, -250, {
    counterpartyName: 'Kiosk am Ring',
    remittance: 'Kartenzahlung girocard',
  }),
  booking(today, 5, -250, {
    counterpartyName: 'Kiosk am Ring',
    remittance: 'Kartenzahlung girocard',
  }),
  booking(today, 2, 3499, {
    counterpartyName: 'AMAZON PAYMENTS EUROPE S.C.A.',
    remittance: 'Erstattung 302-1234567-1234567 Amazon.de',
    counterpartyIban: 'DE87300308801908262006',
    bookingText: 'GUTSCHRIFT',
  }),
];

export const simulatedAccounts = (today: string): Array<SimulatedAccount> => [
  {
    iban: 'DE15370501980001234567',
    bic: 'COLSDE33XXX',
    accountNumber: '1234567',
    product: 'Giro Komfort',
    currency: 'EUR',
    statementFormat: 'camt',
    bookedCents: 123_456,
    creditLimitCents: 200_000,
    transactions: currentAccountBookings(today),
  },
  {
    iban: 'DE66370501980009876543',
    bic: 'COLSDE33XXX',
    accountNumber: '9876543',
    product: 'S-Sparkonto',
    currency: 'EUR',
    statementFormat: 'mt940',
    bookedCents: 500_000,
    transactions: [
      booking(today, 60, 10_000, {
        counterpartyName: 'David Vornholt',
        remittance: 'Sparrate',
        counterpartyIban: 'DE15370501980001234567',
        counterpartyBic: 'COLSDE33XXX',
      }),
      booking(today, 30, 10_000, {
        counterpartyName: 'David Vornholt',
        remittance: 'Sparrate',
        counterpartyIban: 'DE15370501980001234567',
        counterpartyBic: 'COLSDE33XXX',
      }),
    ],
  },
];

// The names the payees' banks hold for their IBANs. Stadtwerke Köln was paid
// before; the Hausverwaltung was not. A payee whose IBAN is missing here gets
// "check not possible".
export const simulatedPayees: ReadonlyArray<SimulatedPayee> = [
  { iban: 'DE02370501980001802057', name: 'Stadtwerke Köln' },
  { iban: 'DE02120300000000202051', name: 'Hausverwaltung Sonnenschein GmbH' },
];
