import { describe, expect, it } from 'bun:test';
import { purchaseWindow, windowDays } from './window';

describe('purchase window', () => {
  it('accepts only the offered windows', () => {
    expect(windowDays({ days: '30' })).toBe(30);
    expect(windowDays({ days: '365' })).toBe(365);
    expect(windowDays({ days: '7' })).toBe(90);
    expect(windowDays({ days: ['30', '365'] })).toBe(90);
    expect(windowDays({})).toBe(90);
  });

  it('reaches back from today', () => {
    expect(purchaseWindow('2026-11-17', 30)).toEqual({
      from: '2026-10-18',
      to: undefined,
      limit: 100,
    });
  });
});
