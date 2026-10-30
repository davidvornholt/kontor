import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Effect, Redacted, Result } from 'effect';
import type { BankSettings } from '../../shared/settings';
import { readCredentials } from './credentials';

const directory = `/tmp/kontor-credentials-${crypto.randomUUID()}`;
const file = (name: string) => `${directory}/${name}`;

beforeAll(async () => {
  await Bun.write(file('login'), 'david.sim\n');
  await Bun.write(file('pin'), '24680\n');
  await Bun.write(file('product'), 'ABCDEF0123456789\n');
  await Bun.write(file('placeholder'), 'REPLACE_ME\n');
  await Bun.write(file('empty'), '\n');
});

afterAll(async () => {
  await Promise.all(
    ['login', 'pin', 'product', 'placeholder', 'empty'].map((name) =>
      Bun.file(file(name)).delete(),
    ),
  );
});

const settings: BankSettings = {
  url: 'https://banking-sim.example.test/fints30',
  bankCode: '37050198',
  loginFile: file('login'),
  pinFile: file('pin'),
  productIdFile: file('product'),
};

const read = (overrides: Partial<BankSettings>) =>
  Effect.runPromise(
    Effect.result(readCredentials({ ...settings, ...overrides })),
  );

const failure = async (overrides: Partial<BankSettings>) => {
  const result = await read(overrides);
  if (Result.isSuccess(result)) {
    throw new Error('the credentials were accepted');
  }
  return result.failure.message;
};

describe('bank credentials', () => {
  it('reads the first line of each file and keeps the PIN redacted', async () => {
    const credentials = Result.getOrThrow(await read({}));
    expect(credentials.login).toBe('david.sim');
    expect(credentials.productId).toBe('ABCDEF0123456789');
    expect(Redacted.value(credentials.pin)).toBe('24680');
    expect(String(credentials.pin)).not.toContain('24680');
    expect(JSON.stringify(credentials)).not.toContain('24680');
  });

  it('will not contact the bank while a secret is a placeholder', async () => {
    expect(await failure({ pinFile: file('placeholder') })).toBe(
      'The FinTS PIN file still holds a placeholder.',
    );
    expect(await failure({ productIdFile: file('placeholder') })).toContain(
      'placeholder',
    );
    expect(await failure({ loginFile: file('empty') })).toBe(
      'The FinTS login name file is empty.',
    );
  });

  it('stays inert without its settings', async () => {
    expect(await failure({ url: undefined })).toContain('KONTOR_FINTS_URL');
    expect(await failure({ pinFile: undefined })).toContain(
      'KONTOR_FINTS_PIN_FILE',
    );
    expect(await failure({ pinFile: file('missing') })).toBe(
      'Could not read the FinTS PIN file.',
    );
  });

  it('accepts plain http only for a bank on loopback', async () => {
    expect(await failure({ url: 'http://banking.example.test/' })).toContain(
      'https',
    );
    expect(
      Result.isSuccess(await read({ url: 'http://127.0.0.1:4000/' })),
    ).toBe(true);
    expect(await failure({ bankCode: '3705019' })).toContain('eight-digit');
  });
});
