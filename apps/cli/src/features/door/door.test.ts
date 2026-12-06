import { describe, expect, it } from 'bun:test';
import { Result } from 'effect';
import { doorArguments, paymentDoorCommands, tokenize } from './door';

const words = (line: string) => Result.getOrThrow(tokenize(line));

const refusal = (line: string) => {
  const result = doorArguments(line);
  if (Result.isSuccess(result)) {
    throw new Error(`"${line}" was let through`);
  }
  return result.failure;
};

describe('splitting a command line', () => {
  it('splits on spaces and keeps quoted spaces', () => {
    expect(words('transactions  --text "Amazon EU" --limit 5')).toEqual([
      'transactions',
      '--text',
      'Amazon EU',
      '--limit',
      '5',
    ]);
    expect(words("totals --counterparty 'Kiosk am Ring'")).toEqual([
      'totals',
      '--counterparty',
      'Kiosk am Ring',
    ]);
    expect(words('transactions --text ""')).toEqual([
      'transactions',
      '--text',
      '',
    ]);
    expect(words(`--text="it's"`)).toEqual(["--text=it's"]);
  });

  it('gives shell syntax no meaning', () => {
    expect(words('status; sync $(id) `id` | cat > /tmp/x')).toEqual([
      'status;',
      'sync',
      '$(id)',
      '`id`',
      '|',
      'cat',
      '>',
      '/tmp/x',
    ]);
  });

  // nix-config's `kontor` client quotes each argument this way.
  it("reads the workstation client's quoting back as the original words", () => {
    const quote = (word: string) => `'${word.replaceAll("'", `'"'"'`)}'`;
    const original = [
      'totals',
      '--counterparty',
      'PayPal Europe',
      "it's",
      'say "hi"',
      `'"'`,
      '',
      'a\\b',
      '$(id); `id` | *',
      'Grüße',
    ];
    expect(words(original.map(quote).join(' '))).toEqual(original);
  });

  it('refuses control characters, unclosed quotes and long lines', () => {
    expect(Result.isFailure(tokenize('status\nsync'))).toBe(true);
    expect(Result.isFailure(tokenize('status\tx'))).toBe(true);
    expect(Result.isFailure(tokenize('status\u0000'))).toBe(true);
    expect(Result.isFailure(tokenize('--text "open'))).toBe(true);
    expect(Result.isFailure(tokenize('x'.repeat(2001)))).toBe(true);
    expect(Result.isSuccess(tokenize('x'.repeat(2000)))).toBe(true);
  });
});

describe('what the door serves', () => {
  it('passes read commands through, with or without the program name', () => {
    expect(Result.getOrThrow(doorArguments('kontor status --json'))).toEqual([
      'status',
      '--json',
    ]);
    expect(Result.getOrThrow(doorArguments('totals --group-by month'))).toEqual(
      ['totals', '--group-by', 'month'],
    );
  });

  it('shows the help for an empty line', () => {
    expect(Result.getOrThrow(doorArguments(''))).toEqual(['help']);
    expect(Result.getOrThrow(doorArguments('kontor'))).toEqual(['help']);
    expect(Result.getOrThrow(doorArguments('--help'))).toEqual(['help']);
  });

  it.each([
    'sync',
    'login --retry-after-rejection',
    'migrate',
    'door',
    'payment-door',
    'idle',
    'propose-payment --payee x',
    'approve-payment --id x',
    'payments',
    'kontor kontor status',
    '--json status',
    'Status',
    'status;',
  ])('refuses "%s"', (line) => {
    expect(refusal(line)).toContain('is not available through this door');
  });
});

describe('the payment door', () => {
  const paymentRefusal = (line: string): string => {
    const result = doorArguments(line, paymentDoorCommands);
    return Result.isFailure(result) ? result.failure : 'served';
  };

  it('serves the payment commands', () => {
    expect(
      Result.getOrThrow(
        doorArguments(
          "kontor approve-payment --id 'a b' --amount 1.00",
          paymentDoorCommands,
        ),
      ),
    ).toEqual(['approve-payment', '--id', 'a b', '--amount', '1.00']);
  });

  it.each(['status', 'transactions', 'sync', 'login', 'door', 'payment-door'])(
    'refuses "%s"',
    (line) => {
      expect(paymentRefusal(line)).toContain(
        'is not available through this door',
      );
    },
  );
});
