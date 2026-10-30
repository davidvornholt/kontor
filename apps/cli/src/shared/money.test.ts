import { describe, expect, it } from 'bun:test';
import { centsFromNumber, formatCents, parseAmount } from './money';

describe('amounts', () => {
  it.each([
    ['34.99', { cents: 3499n, signed: false }],
    ['34,99', { cents: 3499n, signed: false }],
    ['-34.99', { cents: -3499n, signed: true }],
    ['+12', { cents: 1200n, signed: true }],
    ['0.5', { cents: 50n, signed: false }],
    [' 7 ', { cents: 700n, signed: false }],
  ])('parses "%s"', (text, expected) => {
    expect(parseAmount(text)).toEqual(expected);
  });

  it.each(['', '1.234', '1e3', '12.', 'abc', '--1', '1 000'])(
    'refuses "%s"',
    (text) => {
      expect(parseAmount(text)).toBeUndefined();
    },
  );

  it('formats cents without floating point', () => {
    expect(formatCents(0n)).toBe('0.00');
    expect(formatCents(-5n)).toBe('-0.05');
    expect(formatCents(123_456n)).toBe('1234.56');
    expect(formatCents(9_007_199_254_740_993n)).toBe('90071992547409.93');
  });

  it('turns lib-fints numbers into exact cents', () => {
    expect(centsFromNumber(0.1 + 0.2)).toBe(30n);
    expect(centsFromNumber(-19.99)).toBe(-1999n);
  });
});
