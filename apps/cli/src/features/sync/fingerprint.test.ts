import { describe, expect, it } from 'bun:test';
import {
  type FingerprintFields,
  fingerprintOf,
  withOccurrences,
} from './fingerprint';

const card: FingerprintFields = {
  bookingDate: '2026-10-26',
  valueDate: '2026-10-26',
  amountCents: -250n,
  currency: 'EUR',
  counterpartyIban: null,
  remittance: 'Kartenzahlung girocard',
};

describe('booking fingerprints', () => {
  it('ignores spacing and case the bank may vary between formats', () => {
    expect(
      fingerprintOf({
        ...card,
        currency: 'eur',
        remittance: 'KARTENZAHLUNG\n girocard',
      }),
    ).toBe(fingerprintOf(card));
  });

  it('changes with any field that identifies a booking', () => {
    const base = fingerprintOf(card);
    expect(fingerprintOf({ ...card, amountCents: -251n })).not.toBe(base);
    expect(fingerprintOf({ ...card, valueDate: '2026-10-27' })).not.toBe(base);
    expect(
      fingerprintOf({ ...card, counterpartyIban: 'DE02370501980001234567' }),
    ).not.toBe(base);
  });

  it('numbers identical bookings in the order the bank sent them', () => {
    const items = [
      { fingerprint: 'a', label: 'first' },
      { fingerprint: 'b', label: 'other' },
      { fingerprint: 'a', label: 'second' },
    ];
    expect(
      withOccurrences(items).map((item) => [item.label, item.occurrence]),
    ).toEqual([
      ['first', 0],
      ['other', 0],
      ['second', 1],
    ]);
  });
});
