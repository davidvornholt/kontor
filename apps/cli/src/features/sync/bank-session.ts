import { Effect, Redacted } from 'effect';
import {
  type AccountBalance,
  type BankAccount,
  type BankingInformation,
  type ClientResponse,
  FinTSClient,
  FinTSConfig,
  type Statement,
  type UPD,
} from 'lib-fints';
import { toFintsDate } from '../../shared/dates';
import type { BankCredentials } from './credentials';
import {
  type BankCallError,
  BankSetupError,
  type BankUnreachableError,
  callFailure,
  StatementParseError,
} from './errors/errors';

// Kontor's only door to lib-fints. Every call runs with console output
// captured: lib-fints reports a statement it could not parse only through
// console.warn (and then returns no transactions), and dumps whole bank
// responses to console.error when one does not decode. Kontor turns the
// first into an error and keeps the second out of its logs. lib-fints's
// debug mode, which logs requests including the PIN, is never enabled.
// patches/lib-fints@1.5.3.patch bounds the 3040 continuation lib-fints
// follows, turns a refused portion into a refused request, and adds
// getTanMedia, which lists the TAN devices without a TAN method.

export const productVersion = '0.1';

// lib-fints does not export this type from its entry point.
export type TanMethod = FinTSConfig['availableTanMethods'][number];

export type BankAnswer = { readonly code: number; readonly text: string };

// What the bank made of one request: done, waiting for a pushTAN approval,
// or refused (any 9xxx answer).
export type Reply<A> =
  | {
      readonly _tag: 'Done';
      readonly value: A;
      readonly answers: ReadonlyArray<BankAnswer>;
    }
  | {
      readonly _tag: 'ApprovalRequested';
      readonly reference: string | undefined;
      readonly answers: ReadonlyArray<BankAnswer>;
    }
  | { readonly _tag: 'Rejected'; readonly answers: ReadonlyArray<BankAnswer> };

export type StatementFormat = 'camt' | 'mt940';

export type FetchedStatements = {
  readonly format: StatementFormat;
  readonly statements: ReadonlyArray<Statement>;
  // The bank had more bookings than it sent. lib-fints follows a 3040
  // continuation itself, except in the response to an approved order.
  readonly truncated: boolean;
};

const continuationCode = 3040;

const consoleMethods = [
  'log',
  'info',
  'warn',
  'error',
  'debug',
  'trace',
] as const;

const parseFailurePattern = /^(?:CAMT|MT940) parsing failed/u;

const trailingColon = /:\s*$/u;

// Long enough to say what went wrong, too short to carry a whole response.
const maxErrorLength = 160;

// FinTS answers from 9000 on refuse the request.
const firstRejectionCode = 9000;

// The TAN method's parameters say the bank needs the device's name
// (TanMediaRequirement.Required, which lib-fints does not export).
const tanMediaRequired = 2;

const errorText = (value: unknown): string =>
  (value instanceof Error ? value.message : String(value)).slice(
    0,
    maxErrorLength,
  );

type Captured = { readonly parseFailures: Array<string> };

const withCapturedConsole = async <A>(
  run: () => Promise<A>,
): Promise<{ readonly value: A; readonly captured: Captured }> => {
  // biome-ignore lint/suspicious/noConsole: Kontor saves lib-fints's console methods to replace them during a bank call, which catches parse failures and keeps bank responses out of its logs.
  const saved = consoleMethods.map((name) => [name, console[name]] as const);
  const captured: Captured = { parseFailures: [] };
  for (const name of consoleMethods) {
    console[name] = (...args: ReadonlyArray<unknown>) => {
      const [first, second] = args;
      if (typeof first === 'string' && parseFailurePattern.test(first)) {
        captured.parseFailures.push(
          `${first.replace(trailingColon, '')}: ${errorText(second)}`,
        );
      }
    };
  }
  try {
    return { value: await run(), captured };
  } finally {
    for (const [name, method] of saved) {
      console[name] = method;
    }
  }
};

const call = <A>(
  label: string,
  run: () => Promise<A>,
): Effect.Effect<
  { readonly value: A; readonly captured: Captured },
  BankCallError | BankUnreachableError
> =>
  Effect.tryPromise({
    try: () => withCapturedConsole(run),
    catch: (cause) =>
      callFailure(`${label} failed: ${errorText(cause)}`, cause),
  });

const answersOf = (response: ClientResponse): ReadonlyArray<BankAnswer> =>
  response.bankAnswers.map(({ code, text }) => ({ code, text }));

export const isRejection = (answers: ReadonlyArray<BankAnswer>): boolean =>
  answers.some((answer) => answer.code >= firstRejectionCode);

const replyOf = <A>(response: ClientResponse, value: () => A): Reply<A> => {
  const answers = answersOf(response);
  if (response.requiresTan) {
    return {
      _tag: 'ApprovalRequested',
      reference: response.tanReference,
      answers,
    };
  }
  if (!response.success || isRejection(answers)) {
    return { _tag: 'Rejected', answers };
  }
  return { _tag: 'Done', value: value(), answers };
};

// The bank's parameters as Kontor stores them. lib-fints copies the customer
// ID from the user parameters into every account, and at a Sparkasse that is
// the login name, which belongs in the secrets only. So the stored accounts
// leave it out, and a session fills it in from the credentials. The bank's
// free-form messages are not kept either. lib-fints sends neither field to
// the bank.
export type StoredBankingInformation = Omit<BankingInformation, 'upd'> & {
  readonly upd?: Omit<UPD, 'bankAccounts'> & {
    readonly bankAccounts: ReadonlyArray<Omit<BankAccount, 'customerId'>>;
  };
};

export type StoredConnection = {
  readonly bankingInformation: StoredBankingInformation;
  readonly tanMethodId: number | undefined;
  readonly tanMediaName: string | undefined;
};

const storable = (
  information: BankingInformation,
): StoredBankingInformation => ({
  ...information,
  bankMessages: [],
  upd:
    information.upd === undefined
      ? undefined
      : {
          ...information.upd,
          bankAccounts: information.upd.bankAccounts.map(
            ({ customerId: _login, ...account }) => account,
          ),
        },
});

const withLogin = (
  stored: StoredBankingInformation,
  login: string,
): BankingInformation => ({
  ...stored,
  upd:
    stored.upd === undefined
      ? undefined
      : {
          ...stored.upd,
          bankAccounts: stored.upd.bankAccounts.map((account) => ({
            ...account,
            customerId: login,
          })),
        },
});

const newConfig = (
  credentials: BankCredentials,
  stored: StoredConnection | undefined,
): FinTSConfig => {
  const pin = Redacted.value(credentials.pin);
  // Parameters stored for another bank (a changed bank code) are not reused.
  const reusable =
    stored?.bankingInformation.bpd !== undefined &&
    stored.bankingInformation.bpd.bankId === credentials.bankCode
      ? stored
      : undefined;
  const config =
    reusable === undefined
      ? FinTSConfig.forFirstTimeUse(
          credentials.productId,
          productVersion,
          credentials.url,
          credentials.bankCode,
          credentials.login,
          pin,
        )
      : FinTSConfig.fromBankingInformation(
          credentials.productId,
          productVersion,
          withLogin(reusable.bankingInformation, credentials.login),
          credentials.login,
          pin,
          reusable.tanMethodId,
        );
  // Kontor talks to the configured address only, even if the bank's
  // parameters name another one.
  if (config.bankingInformation.bpd !== undefined) {
    config.bankingInformation.bpd.url = credentials.url;
  }
  // Set directly: lib-fints accepts only a device the bank has listed, and
  // the bank may want the name before it lists any.
  config.tanMediaName = reusable?.tanMediaName;
  Object.defineProperty(config, 'debugEnabled', {
    value: false,
    writable: false,
  });
  return config;
};

const statementFormat = (
  client: FinTSClient,
  account: BankAccount,
): StatementFormat =>
  client.config.isAccountTransactionSupported(account, 'HKCAZ')
    ? 'camt'
    : 'mt940';

const statementsFrom = (
  label: string,
  result: {
    readonly value: { readonly statements: Array<Statement> } & ClientResponse;
    readonly captured: Captured;
  },
  format: StatementFormat,
  afterApproval: boolean,
): Effect.Effect<Reply<FetchedStatements>, StatementParseError> =>
  result.captured.parseFailures.length > 0
    ? Effect.fail(
        new StatementParseError({
          message: `${label}: ${result.captured.parseFailures.join('; ')}`,
        }),
      )
    : Effect.succeed(
        replyOf(result.value, () => ({
          format,
          statements: result.value.statements,
          truncated:
            afterApproval &&
            result.value.bankAnswers.some(
              (answer) => answer.code === continuationCode,
            ),
        })),
      );

export type BankSession = ReturnType<typeof makeSession>;

const makeSession = (client: FinTSClient) => ({
  bankingInformation: (): StoredBankingInformation =>
    storable(client.config.bankingInformation),
  selectedTanMethod: (): TanMethod | undefined =>
    client.config.selectedTanMethod,
  tanMediaName: (): string | undefined => client.config.tanMediaName,
  availableTanMethods: (): ReadonlyArray<TanMethod> =>
    client.config.availableTanMethods,
  // The accounts the user parameters list with an IBAN, which are the ones
  // Kontor archives.
  accounts: (): ReadonlyArray<BankAccount> =>
    (client.config.bankingInformation.upd?.bankAccounts ?? []).filter(
      (account) => account.iban !== undefined && account.iban !== '',
    ),
  selectTanMethod: (id: number): Effect.Effect<TanMethod, BankSetupError> =>
    Effect.try({
      try: () => client.selectTanMethod(id),
      catch: (cause) =>
        new BankSetupError({
          message: `Could not select TAN method ${id}: ${errorText(cause)}`,
        }),
    }),
  // Set without lib-fints's check against the active TAN media, which the
  // bank lists only after the first dialog with the method.
  setTanMediaName: (name: string): void => {
    client.config.tanMediaName = name;
  },
  // Without a name, lib-fints sends "default", which a Sparkasse refuses
  // with 9955 (the device name is unknown).
  needsTanMediaName: (): boolean =>
    client.config.selectedTanMethod?.tanMediaRequirement === tanMediaRequired &&
    client.config.tanMediaName === undefined,
  tanMedia: () =>
    call('TAN media request', () => client.getTanMedia()).pipe(
      Effect.map(({ value }) =>
        replyOf(value, (): ReadonlyArray<string> => value.tanMediaList ?? []),
      ),
    ),
  synchronize: () =>
    call('Dialog initialisation', () => client.synchronize()).pipe(
      Effect.map(({ value }) => replyOf(value, () => undefined)),
    ),
  continueSynchronize: (reference: string) =>
    call('Approval status request', () =>
      client.synchronizeWithTan(reference),
    ).pipe(Effect.map(({ value }) => replyOf(value, () => undefined))),
  canGetBalance: (account: BankAccount): boolean =>
    client.canGetAccountBalance(account),
  balance: (account: BankAccount) =>
    call('Balance request', () => client.getAccountBalance(account)).pipe(
      Effect.map(({ value }) =>
        replyOf(value, (): AccountBalance | undefined => value.balance),
      ),
    ),
  continueBalance: (reference: string) =>
    call('Balance approval status request', () =>
      client.getAccountBalanceWithTan(reference),
    ).pipe(
      Effect.map(({ value }) =>
        replyOf(value, (): AccountBalance | undefined => value.balance),
      ),
    ),
  canGetStatements: (account: BankAccount): boolean =>
    client.canGetAccountStatements(account),
  // From and to are calendar days in the bank's time zone.
  statements: (account: BankAccount, from: string, to: string) => {
    const format = statementFormat(client, account);
    return call('Statement request', () =>
      client.getAccountStatements(
        account,
        toFintsDate(from),
        toFintsDate(to),
        true,
      ),
    ).pipe(
      Effect.flatMap((result) =>
        statementsFrom('Statement request', result, format, false),
      ),
    );
  },
  continueStatements: (account: BankAccount, reference: string) => {
    const format = statementFormat(client, account);
    return call('Statement approval status request', () =>
      client.getAccountStatementsWithTan(reference),
    ).pipe(
      Effect.flatMap((result) =>
        statementsFrom('Statement request', result, format, true),
      ),
    );
  },
});

// A session for a bank Kontor has talked to before, or, without a stored
// connection, for the first contact.
export const openSession = (
  credentials: BankCredentials,
  stored: StoredConnection | undefined,
): Effect.Effect<BankSession, BankSetupError> =>
  Effect.try({
    try: () => makeSession(new FinTSClient(newConfig(credentials, stored))),
    catch: (cause) =>
      new BankSetupError({
        message: `Could not set up the bank connection: ${errorText(cause)}`,
      }),
  });
