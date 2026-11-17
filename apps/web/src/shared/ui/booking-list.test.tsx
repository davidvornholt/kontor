import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { bookingLine } from './booking-line';
import { BookingList } from './booking-list';

const longRemittance = `${'Rechnung 2026-0417 Sammelzahlung '.repeat(12)}ENDE-4711`;

const archived = {
  id: 'synthetic-booking',
  iban: 'DE02120300000000202051',
  bookingDate: '2026-11-10',
  valueDate: '2026-11-10',
  amount: '-12.34',
  currency: 'EUR',
  counterpartyName: 'Synthetischer Händler',
  counterpartyIban: null,
  counterpartyBic: null,
  remittance: longRemittance,
  endToEndReference: null,
  mandateReference: null,
  creditorId: null,
  bookingText: null,
  bankReference: null,
  customerReference: 'KREF-SYNTH-0001',
};

const remittanceClasses = /<span class="(?<classes>[^"]*)">Rechnung/u;

const remittanceSpan = (markup: string) =>
  remittanceClasses.exec(markup)?.groups?.classes ?? '';

describe('BookingList', () => {
  it('shows the customer reference a search can match in the details', () => {
    const markup = renderToStaticMarkup(
      <BookingList bookings={[bookingLine(archived)]} />,
    );
    expect(markup).toContain('Customer ref.');
    expect(markup).toContain('KREF-SYNTH-0001');
  });

  it('lifts the clamp on the remittance once a booking is opened', () => {
    const markup = renderToStaticMarkup(
      <BookingList bookings={[bookingLine(archived)]} />,
    );
    expect(markup).toContain('ENDE-4711');
    expect(remittanceSpan(markup)).toContain('group-open:line-clamp-none');
  });

  it('never clamps a booking that cannot be opened', () => {
    const { details: _details, ...line } = bookingLine(archived);
    const markup = renderToStaticMarkup(<BookingList bookings={[line]} />);
    expect(remittanceSpan(markup)).not.toContain('line-clamp');
  });
});
