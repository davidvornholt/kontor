import { bankToday } from '@kontor/archive/dates';
import {
  type DecoupledTiming,
  defaultTanMedia,
  type SimulatedTanMedium,
} from './bank-parameters';
import type {
  BrokenStatements,
  ContinuationAnswer,
  OrderContext,
} from './orders';
import type { SimulatedAccount } from './statements';
import type { ExecutedTransfer, HeldCheck, SimulatedPayee } from './transfers';
import type { Answer, RequestSegment, ResponseSegment } from './wire';

// What the simulated bank keeps between messages and dialogs, as a real
// bank does: whether a pushTAN approval is still valid, how many wrong PINs
// came in a row, the open dialogs and the approvals waiting in the app.

export type SimulatedBankOptions = {
  readonly login: string;
  readonly pin: string;
  readonly bankCode: string;
  readonly holder: string;
  readonly accounts: ReadonlyArray<SimulatedAccount>;
  readonly now?: () => Date;
  readonly pageSize?: number;
  readonly approvalValidityDays?: number;
  readonly decoupled?: DecoupledTiming;
  readonly payees?: ReadonlyArray<SimulatedPayee>;
};

export type LoggedMessage = {
  readonly dialogId: string;
  readonly segments: ReadonlyArray<string>;
  readonly tanProcess?: string;
  readonly answers: ReadonlyArray<number>;
};

export type Dialog = {
  readonly id: string;
  ready: boolean;
  approvedHere: boolean;
  // Opened only to list the TAN media, which it serves without an approval.
  forTanMedia: boolean;
  // A continuation was approved in this dialog.
  continuationApproved: boolean;
};

// What happens to the bank's reply after it handled a message: it arrives;
// it arrives garbled, so that it does not decode; it arrives cut off after
// its header, so that it decodes without any answer; it is a redirect to an
// address nothing listens on; or it never arrives.
export type LostReplies =
  | 'none'
  | 'garbled'
  | 'truncated'
  | 'redirected'
  | 'withheld';

export type PendingApproval = {
  readonly dialogId: string;
  readonly kind: 'init' | 'order';
  polls: number;
  // The order's result once approved, answering the status request's HKTAN.
  readonly result: (refSegNr: number) => ReadonlyArray<ResponseSegment>;
};

export type BankState = {
  readonly options: SimulatedBankOptions;
  readonly decoupled: DecoupledTiming;
  readonly now: () => Date;
  readonly approvalValidityDays: number;
  pin: string;
  accounts: ReadonlyArray<SimulatedAccount>;
  pageSize: number;
  continuations: ContinuationAnswer;
  brokenStatements: BrokenStatements;
  approvalGrantedAt: Date | undefined;
  wrongPinsInARow: number;
  locked: boolean;
  approveAfterPolls: number;
  rejectApprovals: boolean;
  statementsNeedApproval: boolean;
  failStatusRequests: boolean;
  failingSegment: string | undefined;
  lostReplies: LostReplies;
  // Whether lostReplies applies to every message or only to statement orders.
  lostRepliesOnlyForStatements: boolean;
  readonly withheld: Array<() => void>;
  tanMedia: ReadonlyArray<SimulatedTanMedium>;
  readonly dialogs: Map<string, Dialog>;
  readonly pending: Map<string, PendingApproval>;
  payees: ReadonlyArray<SimulatedPayee>;
  transferLimitCents: number;
  readonly heldChecks: Map<string, HeldCheck>;
  readonly transfers: Array<ExecutedTransfer>;
  counter: number;
  readonly log: Array<LoggedMessage>;
};

const defaultTransferLimitCents = 100_000;

export const createBankState = (options: SimulatedBankOptions): BankState => ({
  options,
  decoupled: options.decoupled ?? {
    maxStatusRequests: 10,
    waitBeforeFirstStatusRequest: 0,
    waitBetweenStatusRequests: 0,
  },
  now: options.now ?? (() => new Date()),
  approvalValidityDays: options.approvalValidityDays ?? 90,
  pin: options.pin,
  accounts: [...options.accounts],
  pageSize: options.pageSize ?? 50,
  continuations: 'next-page',
  brokenStatements: 'none',
  approvalGrantedAt: undefined,
  wrongPinsInARow: 0,
  locked: false,
  approveAfterPolls: 1,
  rejectApprovals: false,
  statementsNeedApproval: false,
  failStatusRequests: false,
  failingSegment: undefined,
  lostReplies: 'none',
  lostRepliesOnlyForStatements: false,
  withheld: [],
  tanMedia: defaultTanMedia,
  dialogs: new Map(),
  pending: new Map(),
  payees: [...(options.payees ?? [])],
  transferLimitCents: defaultTransferLimitCents,
  heldChecks: new Map(),
  transfers: [],
  counter: 0,
  log: [],
});

export const nextId = (state: BankState, prefix: string): string => {
  state.counter += 1;
  return `${prefix}-${state.counter}`;
};

export const bankDay = (state: BankState): string =>
  bankToday(state.now().getTime());

export const orderContext = (state: BankState): OrderContext => ({
  bankCode: state.options.bankCode,
  today: bankDay(state),
  pageSize: state.pageSize,
  continuations: state.continuations,
  brokenStatements: state.brokenStatements,
  accounts: state.accounts,
});

export const approvalValid = (state: BankState): boolean =>
  state.approvalGrantedAt !== undefined &&
  state.now().getTime() <
    state.approvalGrantedAt.getTime() +
      state.approvalValidityDays * 24 * 60 * 60 * 1000;

export const systemId = 'SIM-SYSTEM-0001';

export const textFor: Record<number, string> = {
  10: 'Nachricht entgegengenommen.',
  100: 'Dialog beendet.',
  3060: 'Bitte beachten Sie die enthaltenen Warnungen/Hinweise.',
  9050: 'Die Nachricht enthält Fehler.',
};

export const findSegment = (
  request: ReadonlyArray<RequestSegment>,
  segId: string,
): RequestSegment | undefined =>
  request.find((candidate) => candidate.header.segId === segId);

export const answerCodes = (
  segments: ReadonlyArray<ResponseSegment>,
): ReadonlyArray<number> =>
  segments.flatMap((value) =>
    value.kind === 'structured' &&
    (value.segId === 'HIRMS' || value.segId === 'HIRMG')
      ? (value.fields.answers as ReadonlyArray<Answer>).map(
          (answer) => answer.code,
        )
      : [],
  );
