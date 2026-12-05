import { addDays } from '@kontor/archive/dates';
import { checkCredentials, pollApproval } from './approvals';
import type { SimulatedTanMedium } from './bank-parameters';
import {
  answerCodes,
  approvalValid,
  type BankState,
  bankDay,
  createBankState,
  type Dialog,
  findSegment,
  type LoggedMessage,
  type LostReplies,
  nextId,
  type SimulatedBankOptions,
  textFor,
} from './bank-state';
import { handleOrders, initDialog, scaRequired } from './dialogs';
import type { BrokenStatements, ContinuationAnswer } from './orders';
import type { SimulatedAccount } from './statements';
import {
  type ExecutedTransfer,
  handleTransfer,
  isTransferMessage,
  type SimulatedPayee,
} from './transfers';
import {
  decodeRequest,
  encodeBody,
  encodeResponse,
  messageAnswers,
  type RequestSegment,
  type ResponseSegment,
  segmentAnswers,
} from './wire';

// A Sparkasse-like FinTS server on 127.0.0.1 for tests. It keeps the state a
// real bank keeps between dialogs: whether a pushTAN approval is still valid
// (90 days by default), how many wrong PINs came in a row (three lock the
// login), approvals waiting in the app, and the transfers it executed. Tests steer it through
// `controls`, and read `log` to see what reached it. The log never holds a
// PIN.

export type { LoggedMessage, SimulatedBankOptions } from './bank-state';

type Handled = {
  readonly dialogId: string;
  readonly segments: ReadonlyArray<ResponseSegment>;
};

// SEPA account details need no approval in any initialised dialog, and the
// TAN media none in a dialog opened to list them, as banks do.
const needsReadyDialog = (
  dialog: Dialog,
  request: ReadonlyArray<RequestSegment>,
): boolean =>
  request.some(
    (value) =>
      value.header.segId.startsWith('HK') &&
      value.header.segId !== 'HKSPA' &&
      !(value.header.segId === 'HKTAB' && dialog.forTanMedia),
  );

// A dialog opened for the TAN media serves that order alone (FinTS PIN/TAN
// B.4.3.1).
const carriesOtherOrders = (request: ReadonlyArray<RequestSegment>): boolean =>
  request.some(
    (value) =>
      value.header.segId.startsWith('HK') &&
      value.header.segId !== 'HKTAB' &&
      value.header.segId !== 'HKTAN',
  );

// A message in a dialog whose credentials checked out.
const route = (
  state: BankState,
  dialog: Dialog,
  request: ReadonlyArray<RequestSegment>,
): ReadonlyArray<ResponseSegment> => {
  const hktan = findSegment(request, 'HKTAN') as
    | (RequestSegment & { readonly tanProcess?: string })
    | undefined;
  if (findSegment(request, 'HKEND') !== undefined) {
    state.dialogs.delete(dialog.id);
    return [messageAnswers([{ code: 100, text: textFor[100] ?? '' }])];
  }
  if (hktan?.tanProcess === 'S') {
    return pollApproval(state, dialog, hktan);
  }
  if (findSegment(request, 'HKIDN') !== undefined) {
    return initDialog(state, dialog, request);
  }
  if (!dialog.ready && needsReadyDialog(dialog, request)) {
    return [scaRequired()];
  }
  if (dialog.forTanMedia && carriesOtherOrders(request)) {
    return [
      segmentAnswers([
        { code: 9010, text: 'Auftrag in diesem Dialog nicht zulässig.' },
      ]),
    ];
  }
  return isTransferMessage(request)
    ? handleTransfer(state, dialog, request)
    : handleOrders(state, dialog, request);
};

const handleMessage = (
  state: BankState,
  request: ReadonlyArray<RequestSegment>,
): Handled => {
  const header = findSegment(request, 'HNHBK') as
    | { readonly dialogId?: string }
    | undefined;
  const requestedId = header?.dialogId ?? '0';
  const dialog =
    requestedId === '0'
      ? {
          id: nextId(state, 'SIM-DIALOG'),
          ready: false,
          approvedHere: false,
          forTanMedia: false,
          continuationApproved: false,
        }
      : state.dialogs.get(requestedId);
  if (dialog === undefined) {
    return {
      dialogId: requestedId,
      segments: [segmentAnswers([{ code: 9800, text: 'Dialog abgebrochen.' }])],
    };
  }
  state.dialogs.set(dialog.id, dialog);
  const credentialFailure = checkCredentials(state, request);
  if (credentialFailure !== undefined) {
    state.dialogs.delete(dialog.id);
    return { dialogId: dialog.id, segments: credentialFailure };
  }
  return { dialogId: dialog.id, segments: route(state, dialog, request) };
};

// The message-level answer summarises the worst segment-level one.
const messageCodeFor = (codes: ReadonlyArray<number>): number => {
  const worst = Math.max(0, ...codes);
  if (worst >= 9000) {
    return 9050;
  }
  return worst >= 3000 ? 3060 : 10;
};

const statementOrders = ['HKCAZ', 'HKKAZ'];

const tanProcessOf = (
  request: ReadonlyArray<RequestSegment>,
): string | undefined =>
  (
    findSegment(request, 'HKTAN') as
      | { readonly tanProcess?: string }
      | undefined
  )?.tanProcess;

// Messages answered with HTTP 503 before the bank sees them.
const failsUnheard = (
  state: BankState,
  message: ReadonlyArray<RequestSegment>,
): boolean =>
  (state.failStatusRequests && tanProcessOf(message) === 'S') ||
  (state.failingSegment !== undefined &&
    findSegment(message, state.failingSegment) !== undefined);

const lostRepliesFor = (
  state: BankState,
  message: ReadonlyArray<RequestSegment>,
): LostReplies =>
  !state.lostRepliesOnlyForStatements ||
  statementOrders.some((id) => findSegment(message, id) !== undefined)
    ? state.lostReplies
    : 'none';

const respond = (
  state: BankState,
  request: ReadonlyArray<RequestSegment>,
): string => {
  const header = findSegment(request, 'HNHBK') as
    | { readonly msgNr?: number }
    | undefined;
  const { dialogId, segments } = handleMessage(state, request);
  const hasMessageAnswer = segments.some(
    (value) => value.kind === 'structured' && value.segId === 'HIRMG',
  );
  const messageCode = messageCodeFor(answerCodes(segments));
  const all = hasMessageAnswer
    ? segments
    : [
        messageAnswers([
          { code: messageCode, text: textFor[messageCode] ?? '' },
        ]),
        ...segments,
      ];
  const tanProcess = tanProcessOf(request);
  state.log.push({
    dialogId,
    segments: request.map((value) => value.header.segId),
    ...(tanProcess === undefined ? {} : { tanProcess }),
    answers: answerCodes(all),
  });
  return encodeResponse({
    dialogId,
    msgNr: header?.msgNr ?? 1,
    bankCode: state.options.bankCode,
    login: state.options.login,
    now: state.now(),
    segments: all,
  });
};

const controlsFor = (state: BankState) => ({
  // Polls answered "still waiting" before an approval goes through.
  approveAfterPolls: (polls: number) => {
    state.approveAfterPolls = polls;
  },
  rejectApprovals: (reject: boolean) => {
    state.rejectApprovals = reject;
  },
  // Ask for an approval on every statement order, as a bank may at any
  // time.
  requireApprovalForStatements: (required: boolean) => {
    state.statementsNeedApproval = required;
  },
  // Answer status requests for an approval with HTTP 503, as an overloaded
  // front end may; the bank never sees them, so they stay out of the log.
  failStatusRequests: (fail: boolean) => {
    state.failStatusRequests = fail;
  },
  // Answer every message that carries this segment with HTTP 503 in the same
  // way, or none when undefined.
  failMessagesWith: (segId: string | undefined) => {
    state.failingSegment = segId;
  },
  // The bank handles every message, counting a wrong PIN as usual, and then
  // its reply goes wrong as LostReplies describes, to every message or only
  // to the ones that order statements. Turning it off answers the withheld
  // requests with a garbled reply.
  loseReplies: (
    mode: LostReplies,
    options: { readonly onlyForStatements?: boolean } = {},
  ) => {
    state.lostReplies = mode;
    state.lostRepliesOnlyForStatements = options.onlyForStatements ?? false;
    if (mode === 'none') {
      for (const release of state.withheld.splice(0)) {
        release();
      }
    }
  },
  // Forget the last approval, as when the bank's own period runs out before
  // Kontor expects it to.
  expireApproval: () => {
    state.approvalGrantedAt = undefined;
  },
  setTanMedia: (media: ReadonlyArray<SimulatedTanMedium>) => {
    state.tanMedia = [...media];
  },
  // The names the payees' banks hold for their IBANs, which verification of
  // payee compares the transfer's payee name with.
  setPayees: (payees: ReadonlyArray<SimulatedPayee>) => {
    state.payees = [...payees];
  },
  setTransferLimit: (cents: number) => {
    state.transferLimitCents = cents;
  },
  setPin: (pin: string) => {
    state.pin = pin;
  },
  setAccounts: (accounts: ReadonlyArray<SimulatedAccount>) => {
    state.accounts = [...accounts];
  },
  setPageSize: (pageSize: number) => {
    state.pageSize = pageSize;
  },
  answerContinuations: (answer: ContinuationAnswer) => {
    state.continuations = answer;
  },
  breakStatements: (format: BrokenStatements) => {
    state.brokenStatements = format;
  },
});

export const startSimulatedBank = (options: SimulatedBankOptions) => {
  const state = createBankState(options);
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request) => {
      const message = decodeRequest(await request.text());
      if (failsUnheard(state, message)) {
        return new Response('Service Unavailable', { status: 503 });
      }
      const reply = respond(state, message);
      const lostReplies = lostRepliesFor(state, message);
      const garbled = () =>
        new Response(encodeBody("HNHBK:1:3+garbled'"), {
          headers: { 'content-type': 'text/plain' },
        });
      if (lostReplies === 'garbled') {
        return garbled();
      }
      if (lostReplies === 'truncated') {
        return new Response(
          encodeBody(reply.slice(0, reply.indexOf("'") + 1)),
          {
            headers: { 'content-type': 'text/plain' },
          },
        );
      }
      if (lostReplies === 'redirected') {
        // Port 1 is closed wherever the tests run, so following the redirect
        // fails as a refused connection.
        return Response.redirect('http://127.0.0.1:1/', 307);
      }
      if (lostReplies === 'withheld') {
        return new Promise<Response>((resolve) => {
          state.withheld.push(() => resolve(garbled()));
        });
      }
      return new Response(encodeBody(reply), {
        headers: { 'content-type': 'text/plain' },
      });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}/`,
    log: state.log as ReadonlyArray<LoggedMessage>,
    controls: controlsFor(state),
    status: () => ({
      approvalGrantedAt: state.approvalGrantedAt,
      approvalValid: approvalValid(state),
      locked: state.locked,
      wrongPinsInARow: state.wrongPinsInARow,
      today: bankDay(state),
      exemptionStart: addDays(bankDay(state), -90),
    }),
    // The transfers the bank executed, in order.
    transfers: state.transfers as ReadonlyArray<ExecutedTransfer>,
    stop: () => server.stop(true),
  };
};

export type SimulatedBank = ReturnType<typeof startSimulatedBank>;
