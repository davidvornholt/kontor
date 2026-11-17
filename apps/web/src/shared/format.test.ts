import { describe, expect, it } from 'bun:test';
import { formatAmount, formatDay, formatIban, formatMoment } from './format';

describe('formatting', () => {
  it('groups amounts without passing through a number', () => {
    expect(formatAmount('4271.30', 'EUR')).toBe('€4,271.30');
    expect(formatAmount('-1234567.05', 'EUR')).toBe('−€1,234,567.05');
    expect(formatAmount('999.99', 'EUR')).toBe('€999.99');
    expect(formatAmount('-0.01', 'USD')).toBe('−USD 0.01');
    expect(formatAmount('90071992547409.93', 'EUR')).toBe(
      '€90,071,992,547,409.93',
    );
  });

  it('writes bank dates and sync times the way a statement does', () => {
    expect(formatDay('2026-11-17')).toBe('17 Nov 2026');
    expect(formatMoment('2026-11-17T05:00:00Z')).toBe('17 Nov, 06:00');
  });

  it('groups an IBAN in fours', () => {
    expect(formatIban('DE02120300000000202051')).toBe(
      'DE02 1203 0000 0000 2020 51',
    );
  });
});
