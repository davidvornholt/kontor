import { describe, expect, it } from 'bun:test';
import { Effect, Result } from 'effect';
import { parseFilter, type RawFilter } from './filters';

const none: RawFilter = {
  account: undefined,
  from: undefined,
  to: undefined,
  text: undefined,
  counterparty: undefined,
  amount: undefined,
  minAmount: undefined,
  maxAmount: undefined,
  direction: undefined,
};

const parse = (raw: Partial<RawFilter>) =>
  Effect.runSync(Effect.result(parseFilter({ ...none, ...raw })));

const problems = (raw: Partial<RawFilter>) => {
  const result = parse(raw);
  if (Result.isSuccess(result)) {
    throw new Error('the filter was accepted');
  }
  return result.failure.message;
};

describe('transaction filters', () => {
  it('normalises what it accepts', () => {
    const result = parse({
      account: 'de02 3705 0198 0001 2345 67',
      from: '2026-08-01',
      to: '2026-10-31',
      text: '  amazon ',
      amount: '-34,99',
      minAmount: '10',
      direction: 'out',
    });
    expect(Result.getOrThrow(result)).toEqual({
      account: 'DE02370501980001234567',
      from: '2026-08-01',
      to: '2026-10-31',
      text: 'amazon',
      counterparty: undefined,
      amount: { cents: -3499n, signed: true },
      minAmount: 1000n,
      maxAmount: undefined,
      direction: 'out',
    });
  });

  it('treats blank text as no filter', () => {
    const filter = Result.getOrThrow(parse({ text: '  ', counterparty: '' }));
    expect(filter.text).toBeUndefined();
    expect(filter.counterparty).toBeUndefined();
  });

  it('names every problem at once', () => {
    const message = problems({
      from: '2026-13-01',
      amount: 'lots',
      maxAmount: '-5',
      direction: 'sideways',
    });
    expect(message).toContain('--from');
    expect(message).toContain('--amount');
    expect(message).toContain('--max-amount takes an amount without a sign');
    expect(message).toContain('--direction');
  });

  it('refuses a range that ends before it starts', () => {
    expect(problems({ from: '2026-10-31', to: '2026-10-01' })).toContain(
      '--from must not be after --to',
    );
  });
});
