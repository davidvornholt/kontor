import type { SimulatedAccount } from './statements';
import { type ResponseSegment, rawSegment, segment } from './wire';

// The bank and user parameter data a Sparkasse sends at dialog
// initialisation, reduced to what Kontor uses: balances (HKSAL), CAMT and
// MT940 statements (HKCAZ, HKKAZ), SEPA account details (HKSPA), TAN media
// (HKTAB), SEPA transfers (HKCCS) with verification of payee (HKVPP, HKVPA),
// and two TAN methods, chipTAN and the decoupled S-pushTAN.

export const bankParameterVersion = 13;
export const userParameterVersion = 5;

export const chipTanMethod = 912;
export const pushTanMethod = 923;

export const pushTanMediaName = 'Mein iPhone';

export const camtFormat = 'urn:iso:std:iso:20022:tech:xsd:camt.052.001.08';

const vopReportFormat = 'urn:iso:std:iso:20022:tech:xsd:pain.002.001.10';

// The status-poll timing the bank asks for. Zero keeps tests fast; a real
// Sparkasse asks for a few seconds.
export type DecoupledTiming = {
  readonly maxStatusRequests: number;
  readonly waitBeforeFirstStatusRequest: number;
  readonly waitBetweenStatusRequests: number;
};

const transactionParameters = (
  segId: string,
  version: number,
  params: Readonly<Record<string, unknown>>,
) =>
  segment(segId, version, {
    maxTrans: 1,
    minSigs: 1,
    secClass: 1,
    params,
  });

// A parameter segment with no transaction-specific parameters.
const plainParameters = (segId: string) =>
  segment(segId, 1, { maxTrans: 1, minSigs: 1, secClass: 1 });

const tanMethod = (options: {
  readonly secFunc: number;
  readonly methodId: string;
  readonly zkaMethod: string;
  readonly methodName: string;
  readonly tanMediaRequired: number;
  readonly decoupled?: DecoupledTiming;
}) => ({
  secFunc: options.secFunc,
  tanProcess: 2,
  methodId: options.methodId,
  zkaMethod: options.zkaMethod,
  zkaVersion: '1.0',
  methodName: options.methodName,
  tanMaxLen: 6,
  format: 1,
  challengeText: 'TAN',
  maxChallengeLen: 2048,
  multipleTans: false,
  tanDialogOptions: 0,
  cancellation: false,
  smsAccountRequired: 0,
  customerAccountRequired: 0,
  challengeClass: false,
  challengeStructured: true,
  initMode: '00',
  tanMediaRequired: options.tanMediaRequired,
  hdducRequired: false,
  activeTanMedia: 1,
  ...(options.decoupled === undefined
    ? {}
    : {
        decoupledMaxStatusRequests: options.decoupled.maxStatusRequests,
        decoupledWaitBeforeFirstStatusRequest:
          options.decoupled.waitBeforeFirstStatusRequest,
        decoupledWaitBetweenStatusRequests:
          options.decoupled.waitBetweenStatusRequests,
        decoupledManualConfirmationAllowed: false,
        decoupledAutoConfirmationAllowed: true,
      }),
});

export const bankParameterSegments = (options: {
  readonly bankCode: string;
  readonly decoupled: DecoupledTiming;
}): ReadonlyArray<ResponseSegment> => [
  // No HIKOM: lib-fints would replace the configured URL with the address
  // it names, which would point the tests away from the simulator.
  segment('HIBPA', 3, {
    bpdVersion: bankParameterVersion,
    bank: { country: 280, bankId: options.bankCode },
    bankName: 'Simulierte Sparkasse',
    maxNumTransactions: 1,
    supportedLanguages: [1],
    supportedHbciVersions: [300],
  }),
  transactionParameters('HIPINS', 1, {
    minPinLen: 5,
    maxPinLen: 20,
    maxTanLen: 6,
    textUserId: 'Anmeldename',
    textCustomerId: 'Kunden-ID',
    transactions: [
      { transId: 'HKSAL', tanRequired: true },
      { transId: 'HKCAZ', tanRequired: true },
      { transId: 'HKKAZ', tanRequired: true },
      { transId: 'HKSPA', tanRequired: false },
      { transId: 'HKTAB', tanRequired: false },
      { transId: 'HKTAN', tanRequired: false },
      { transId: 'HKCCS', tanRequired: true },
      { transId: 'HKVPP', tanRequired: false },
      { transId: 'HKVPA', tanRequired: false },
    ],
  }),
  transactionParameters('HITANS', 7, {
    oneStepAllowed: true,
    multipleTansactions: false,
    hashMethod: 0,
    tanMethods: [
      tanMethod({
        secFunc: chipTanMethod,
        methodId: 'HHD1.4',
        zkaMethod: 'HHD',
        methodName: 'chipTAN-optisch',
        tanMediaRequired: 1,
      }),
      tanMethod({
        secFunc: pushTanMethod,
        methodId: 'Decoupled',
        zkaMethod: 'Decoupled',
        methodName: 'S-pushTAN',
        tanMediaRequired: 2,
        decoupled: options.decoupled,
      }),
    ],
  }),
  // lib-fints has no definitions for these two and reads only their version.
  rawSegment('HISALS', 7, '1+1+1'),
  rawSegment('HITABS', 5, '1+1+1+0'),
  transactionParameters('HICAZS', 1, {
    maxDays: 365,
    maxEntryCountAllowed: true,
    allAccountsAllowed: false,
    supportedCamtFormats: [camtFormat],
  }),
  transactionParameters('HIKAZS', 7, {
    maxDays: 365,
    entryCountAllowed: true,
    allAccountsAllowed: false,
  }),
  transactionParameters('HISPAS', 3, {
    individualAccountRetrievalAllowed: true,
    nationalAccountAllowed: false,
    structuredPurposeAllowed: true,
    maxEntriesAllowed: false,
    reservedPurposePositions: 0,
    supportedSepaFormats: ['urn:iso:std:iso:20022:tech:xsd:pain.001.001.09'],
  }),
  plainParameters('HICCSS'),
  // Verification of payee is required for single transfers, and the bank
  // answers with a single result rather than a pain.002 report.
  transactionParameters('HIVPPS', 1, {
    maxOptInTransactions: 1,
    noticeStructured: false,
    reportDelivery: 'V',
    batchWithSingleOrderAllowed: false,
    entryCountAllowed: false,
    supportedReportFormats: vopReportFormat,
    vopRequiredTransactions: ['HKCCS'],
  }),
  plainParameters('HIVPAS'),
];

// One HIUPD per account. An account the bank offers only MT940 for lacks
// HKCAZ among its allowed transactions, as with some Sparkasse sub-accounts.
export const userParameterSegments = (options: {
  readonly bankCode: string;
  readonly login: string;
  readonly holder: string;
  readonly accounts: ReadonlyArray<SimulatedAccount>;
}): ReadonlyArray<ResponseSegment> => [
  segment('HIUPA', 4, {
    internalUserId: options.login,
    updVersion: userParameterVersion,
    updUsage: 0,
    userName: options.holder,
  }),
  ...options.accounts.map((account) =>
    segment('HIUPD', 6, {
      account: {
        accountNumber: account.accountNumber,
        bank: { country: 280, bankId: options.bankCode },
      },
      iban: account.iban,
      customerId: options.login,
      accountType: 1,
      currency: account.currency,
      accountHolder1: options.holder,
      accountProduct: account.product,
      allowedTransactions: [
        { transId: 'HKSAL', numSignatures: 1 },
        ...(account.statementFormat === 'camt'
          ? [{ transId: 'HKCAZ', numSignatures: 1 }]
          : []),
        { transId: 'HKKAZ', numSignatures: 1 },
        { transId: 'HKSPA', numSignatures: 1 },
        { transId: 'HKCCS', numSignatures: 1 },
      ],
    }),
  ),
];

export const sepaAccountSegment = (options: {
  readonly bankCode: string;
  readonly accounts: ReadonlyArray<SimulatedAccount>;
}): ResponseSegment =>
  segment('HISPA', 3, {
    sepaAccounts: options.accounts.map((account) => ({
      isSepaAccount: true,
      iban: account.iban,
      bic: account.bic,
      accountNumber: account.accountNumber,
      bank: { country: 280, bankId: options.bankCode },
    })),
  });

// A TAN device as HITAB lists it. Status 1 is active, 2 only available.
export type SimulatedTanMedium = {
  readonly name: string;
  readonly status: number;
};

export const defaultTanMedia: ReadonlyArray<SimulatedTanMedium> = [
  { name: pushTanMediaName, status: 1 },
];

// Every device, whatever the request asks for, so Kontor has to pick the
// active ones itself.
export const tanMediaSegment = (
  media: ReadonlyArray<SimulatedTanMedium>,
): ResponseSegment =>
  segment('HITAB', 5, {
    tanUsage: 0,
    mediaList: media.map(({ name, status }) => ({ class: 'A', status, name })),
  });
