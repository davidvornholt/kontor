import { Effect, Redacted } from 'effect';
import type { BankSettings } from '../../shared/settings';
import { BankSetupError } from './errors/errors';

// The bank login, read from the files the bank settings name. This is the
// only place Kontor reads the PIN, and it does so only for `kontor sync`,
// `kontor login` and `kontor approve-payment`, right before contacting the
// bank.

const lineBreak = /\r?\n/u;

export type BankCredentials = {
  readonly url: string;
  readonly bankCode: string;
  readonly login: string;
  readonly pin: Redacted.Redacted<string>;
  readonly productId: string;
};

const bankCodePattern = /^\d{8}$/u;

// A secret still holding the placeholder from secrets.example.yaml must never
// reach the bank: a placeholder PIN counts as a wrong PIN, and three of those
// lock online banking.
const placeholderPattern = /replace|placeholder|changeme|example|todo|<|>/iu;

const isBankAddress = (url: string): boolean => {
  if (!URL.canParse(url)) {
    return false;
  }
  const { protocol, hostname } = new URL(url);
  return (
    protocol === 'https:' ||
    (protocol === 'http:' &&
      (hostname === '127.0.0.1' || hostname === 'localhost'))
  );
};

const required = (
  value: string | undefined,
  name: string,
): Effect.Effect<string, BankSetupError> =>
  value === undefined
    ? Effect.fail(
        new BankSetupError({
          message: `${name} is not set, so Kontor will not contact the bank.`,
        }),
      )
    : Effect.succeed(value);

// The file's first line. The error names the file, never its content.
const readSecretFile = (
  path: string,
  what: string,
): Effect.Effect<string, BankSetupError> =>
  Effect.tryPromise({
    try: () => Bun.file(path).text(),
    catch: () =>
      new BankSetupError({ message: `Could not read the ${what} file.` }),
  }).pipe(
    Effect.map((text) => text.split(lineBreak)[0]?.trim() ?? ''),
    Effect.filterOrFail(
      (value) => value !== '',
      () => new BankSetupError({ message: `The ${what} file is empty.` }),
    ),
    Effect.filterOrFail(
      (value) => !placeholderPattern.test(value),
      () =>
        new BankSetupError({
          message: `The ${what} file still holds a placeholder.`,
        }),
    ),
  );

export const readCredentials = Effect.fn('readCredentials')(function* (
  settings: BankSettings,
) {
  const url = yield* required(settings.url, 'KONTOR_FINTS_URL');
  if (!isBankAddress(url)) {
    return yield* new BankSetupError({
      message:
        'KONTOR_FINTS_URL must be an https address (plain http only on loopback, for the simulated bank).',
    });
  }
  const bankCode = yield* required(settings.bankCode, 'KONTOR_FINTS_BANK_CODE');
  if (!bankCodePattern.test(bankCode)) {
    return yield* new BankSetupError({
      message: 'KONTOR_FINTS_BANK_CODE must be an eight-digit bank code.',
    });
  }
  const loginFile = yield* required(
    settings.loginFile,
    'KONTOR_FINTS_LOGIN_FILE',
  );
  const pinFile = yield* required(settings.pinFile, 'KONTOR_FINTS_PIN_FILE');
  const productIdFile = yield* required(
    settings.productIdFile,
    'KONTOR_FINTS_PRODUCT_ID_FILE',
  );
  const login = yield* readSecretFile(loginFile, 'FinTS login name');
  const productId = yield* readSecretFile(
    productIdFile,
    'FinTS product registration number',
  );
  const pin = yield* readSecretFile(pinFile, 'FinTS PIN');
  const credentials: BankCredentials = {
    url,
    bankCode,
    login,
    pin: Redacted.make(pin),
    productId,
  };
  return credentials;
});
