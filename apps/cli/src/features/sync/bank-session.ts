import {
  type AccountBalance,
  type BankAccount,
  type BankingInformation,
  type ClientResponse,
  type CreditTransfer,
  FinTSClient,
  FinTSConfig,
  type Statement,
  type UPD,
} from '@davidvornholt/lib-fints';

import { toFintsDate } from '@kontor/archive/dates';
import { Effect, Redacted } from 'effect';
import type { BankCredentials } from './credentials';
import {
  BankSetupError,
  type CallFailure,
  callFailure,
  StatementParseError,
} from './errors/errors';

export type { TransferResponse } from '@davidvornholt/lib-fints';

// Kontor's only door to lib-fints, in the fork build the README describes.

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
};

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

// lib-fints reports a failed exchange with the bank (a network error, a
// timeout, a failing HTTP status, an unreadable answer) and an answer it
// could not process (statements that do not parse) as a response with
// `success: false` and an `error`, instead of throwing. It keeps each
// response of a dialog under the segment it answers, and a call returns only
// the one for its order, or for the login in synchronize(), even when a later
// message of the same dialog, such as the SEPA account details or the dialog
// end, failed. So every response of the dialog is checked, and the first
// error is thrown as its original error, which fails the request like any
// other. Read as a reply, a failed response would pass for a refusal or for
// an account without bookings.
type DialogResponses = {
  readonly currentDialog?: {
    readonly responses?: ReadonlyMap<string, ClientResponse>;
  };
};

const dialogError = (client: FinTSClient): ClientResponse['error'] => {
  // The dialog is private to lib-fints. Should a release move it, every call
  // fails here, and so do the tests, instead of failures going unnoticed.
  const responses = (client as unknown as DialogResponses).currentDialog
    ?.responses;
  if (responses === undefined) {
    throw new Error("lib-fints's dialog responses could not be read");
  }
  return [...responses.values()].find(
    (response) => response.error !== undefined,
  )?.error;
};

const unlessFailed = async <A extends ClientResponse>(
  client: FinTSClient,
  run: () => Promise<A>,
): Promise<A> => {
  const response = await run();
  const error = response.error ?? dialogError(client);
  if (error !== undefined) {
    throw error.cause ?? new Error(error.message);
  }
  return response;
};

const call = <A extends ClientResponse>(
  client: FinTSClient,
  label: string,
  run: () => Promise<A>,
): Effect.Effect<A, CallFailure> =>
  Effect.tryPromise({
    try: () => unlessFailed(client, run),
    catch: (cause) =>
      callFailure(`${label} failed: ${errorText(cause)}`, cause),
  });

// A statement response's error comes from lib-fints's statement parsers
// when its cause is a CamtParsingError, or a SyntaxError from the MT940
// tokenizer. Nothing else in a statement call fails with either, and both
// come after the bank sent statements, so after it took the PIN. Any other
// failure stays a CallFailure.
const isStatementParseFailure = (cause: unknown): boolean =>
  cause instanceof SyntaxError ||
  (cause instanceof Error && cause.name === 'CamtParsingError');

const statementCall = <A extends ClientResponse>(
  client: FinTSClient,
  label: string,
  run: () => Promise<A>,
): Effect.Effect<A, CallFailure | StatementParseError> =>
  Effect.tryPromise({
    try: () => unlessFailed(client, run),
    catch: (cause) =>
      isStatementParseFailure(cause)
        ? new StatementParseError({
            message: `${label}: the bank's statements could not be read: ${errorText(cause)}`,
          })
        : callFailure(`${label} failed: ${errorText(cause)}`, cause),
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
  response: { readonly statements: Array<Statement> } & ClientResponse,
  format: StatementFormat,
): Reply<FetchedStatements> =>
  replyOf(response, () => ({ format, statements: response.statements }));

export type BankSession = ReturnType<typeof makeSession>;

const vopRequiredFor = (params: unknown): boolean => {
  const required =
    typeof params === 'object' && params !== null
      ? (params as { readonly vopRequiredTransactions?: unknown })
          .vopRequiredTransactions
      : undefined;
  return Array.isArray(required) && required.includes('HKCCS');
};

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
    call(client, 'TAN media request', () => client.getTanMedia()).pipe(
      Effect.map((value) =>
        replyOf(value, (): ReadonlyArray<string> => value.tanMediaList ?? []),
      ),
    ),
  synchronize: () =>
    call(client, 'Dialog initialisation', () => client.synchronize()).pipe(
      Effect.map((value) => replyOf(value, () => undefined)),
    ),
  continueSynchronize: (reference: string) =>
    call(client, 'Approval status request', () =>
      client.synchronizeWithTan(reference),
    ).pipe(Effect.map((value) => replyOf(value, () => undefined))),
  canGetBalance: (account: BankAccount): boolean =>
    client.canGetAccountBalance(account),
  balance: (account: BankAccount) =>
    call(client, 'Balance request', () =>
      client.getAccountBalance(account),
    ).pipe(
      Effect.map((value) =>
        replyOf(value, (): AccountBalance | undefined => value.balance),
      ),
    ),
  continueBalance: (reference: string) =>
    call(client, 'Balance approval status request', () =>
      client.getAccountBalanceWithTan(reference),
    ).pipe(
      Effect.map((value) =>
        replyOf(value, (): AccountBalance | undefined => value.balance),
      ),
    ),
  canGetStatements: (account: BankAccount): boolean =>
    client.canGetAccountStatements(account),
  // From and to are calendar days in the bank's time zone.
  statements: (account: BankAccount, from: string, to: string) => {
    const format = statementFormat(client, account);
    return statementCall(client, 'Statement request', () =>
      client.getAccountStatements(
        account,
        toFintsDate(from),
        toFintsDate(to),
        true,
      ),
    ).pipe(Effect.map((response) => statementsFrom(response, format)));
  },
  // Whether the bank allows transfers from the account, checks the payee of
  // every transfer (verification of payee for HKCCS) and asks for a TAN for
  // it, as its parameters say; Kontor sends no transfer otherwise.
  canTransferWithPayeeCheck: (account: BankAccount): boolean =>
    client.canTransfer(account) &&
    vopRequiredFor(client.config.getTransactionParameters('HKVPP')) &&
    client.config.bankingInformation.bpd?.allowedTransactions.find(
      (transaction) => transaction.transId === 'HKCCS',
    )?.tanRequired === true,
  // The transfer steps, each returning lib-fints's response as it is: the
  // payment path reads the payee check and the outcome from it.
  transfer: (account: BankAccount, transfer: CreditTransfer) =>
    call('Transfer', () => client.transfer(account, transfer)),
  continueTransfer: (reference: string) =>
    call('Transfer approval status request', () =>
      client.transferWithTan(reference),
    ),
  cancelTransfer: (transferId: string) =>
    call('Transfer cancellation', () => client.cancelTransfer(transferId)),
  continueStatements: (account: BankAccount, reference: string) => {
    const format = statementFormat(client, account);
    return statementCall(client, 'Statement approval status request', () =>
      client.getAccountStatementsWithTan(reference),
    ).pipe(Effect.map((response) => statementsFrom(response, format)));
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
