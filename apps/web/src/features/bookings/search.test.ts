import { describe, expect, it } from 'bun:test';
import { parseBookingSearch } from './search';

describe('booking search', () => {
  it('reads a filled-in form into an archive filter', () => {
    const search = parseBookingSearch({
      text: ' amazon ',
      account: 'de02 1203 0000 0000 2020 51',
      from: '2026-10-01',
      to: '2026-11-17',
      amount: '-24,99',
      direction: 'out',
    });
    expect(search.problems).toEqual([]);
    expect(search.active).toBe(true);
    expect(search.filter).toEqual({
      account: 'DE02120300000000202051',
      from: '2026-10-01',
      to: '2026-11-17',
      text: 'amazon',
      counterparty: undefined,
      amount: { cents: -2499n, signed: true },
      minAmount: undefined,
      maxAmount: undefined,
      direction: 'out',
    });
  });

  it('treats an empty form as no search', () => {
    const search = parseBookingSearch({ text: '', amount: undefined });
    expect(search.active).toBe(false);
    expect(search.problems).toEqual([]);
  });

  it('names each value the form cannot have sent', () => {
    const search = parseBookingSearch({
      from: '2026-13-01',
      to: '2026-01-01',
      amount: 'lots',
      direction: 'sideways',
    });
    expect(search.problems).toEqual([
      'Amount must be a sum like 34.99 or -34.99.',
      'Direction must be money in or money out.',
      'From must be a date like 2026-10-31.',
    ]);
    expect(search.filter.from).toBeUndefined();
    expect(search.filter.amount).toBeUndefined();
  });

  it('refuses a range that ends before it starts', () => {
    expect(
      parseBookingSearch({ from: '2026-11-17', to: '2026-11-01' }).problems,
    ).toEqual(['From must not be after To.']);
  });

  it('takes the first of repeated parameters', () => {
    expect(parseBookingSearch({ text: ['rent', 'other'] }).filter.text).toBe(
      'rent',
    );
  });
});
