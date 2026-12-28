import type { TransferResponse, VopResult } from '@davidvornholt/lib-fints';
import type { ApprovalEventRecord, SyncOutcome } from './archive-writes';
import { type BankAnswer, isRejection } from './bank-session';
import type { CallFailure } from './errors/errors';
import type { PayeeCheck, PaymentStatus } from './payment-proposals';
import { describeAnswers } from './run-support';

// What Kontor does after each answer to a transfer, decided from that answer
// alone so every path can be tested without a bank. Kontor goes on only to
// wait for the pushTAN of a match. It confirms nothing: a bank that hands a
// result back for a decision, a match included, may execute on the
// confirmation alone (3076, no strong authentication needed), which would
// move money without the user's pushTAN. Everything else ends the transfer.

export type Ending = {
  readonly status: Exclude<
    PaymentStatus,
    'proposed' | 'cancelled' | 'submitted'
  >;
  readonly message: string;
  readonly payeeCheck: PayeeCheck | null;
  readonly runOutcome: SyncOutcome;
  // A refusal or an approval request for the dialog itself stops syncs
  // until the user logs in, as in a sync.
  readonly blocks?: 'sca_requested' | 'bank_rejected' | 'outcome_unclear';
};

export type Action =
  | { readonly _tag: 'AwaitPushTan' }
  // `drop` ends the transfer at the bank first, which nothing else does.
  | { readonly _tag: 'End'; readonly ending: Ending; readonly drop: boolean };

export const payeeCheckOf = (vop: VopResult | undefined): PayeeCheck | null =>
  vop === undefined
    ? null
    : {
        result: vop.result,
        code: vop.code ?? null,
        suggestedName: vop.suggestedName ?? null,
        notApplicableReason: vop.notApplicableReason ?? null,
        notice: vop.notice ?? null,
      };

const resultText: Record<VopResult['result'], string> = {
  match: 'matches',
  closeMatch: 'only nearly matches',
  noMatch: 'does not match',
  notApplicable: 'could not be checked against',
};

const mismatch = (vop: VopResult | undefined): Action => ({
  _tag: 'End',
  drop: true,
  ending: {
    status: 'payee_mismatch',
    message: `The payee's name ${resultText[vop?.result ?? 'notApplicable']} the name the payee's bank holds for the IBAN${vop?.suggestedName === undefined ? '' : ` (it holds "${vop.suggestedName}")`}, so Kontor dropped the transfer and nothing was paid. Check the invoice with the user; a corrected payment needs a new proposal. If the pushTAN app shows an approval for it, decline it.`,
    payeeCheck: payeeCheckOf(vop),
    runOutcome: 'ok',
  },
});

const loginApprovalAsked: Action = {
  _tag: 'End',
  drop: true,
  ending: {
    status: 'not_executed',
    message:
      'The bank asked for a new login approval before it took the transfer, so nothing was paid. The user runs kontor login; then propose the payment again.',
    payeeCheck: null,
    runOutcome: 'approval_required',
    blocks: 'sca_requested',
  },
};

const finalAnswer = (
  response: TransferResponse,
  answers: ReadonlyArray<BankAnswer>,
): Action => {
  const payeeCheck = payeeCheckOf(response.vop);
  if (response.success) {
    return {
      _tag: 'End',
      drop: false,
      ending: {
        status: 'executed',
        message: response.executionConfirmed
          ? 'The bank executed the transfer.'
          : 'The bank accepted the transfer. It did not say that it executed it already; the next sync archives the booking.',
        payeeCheck,
        runOutcome: 'ok',
      },
    };
  }
  const reason = response.failureReason ?? describeAnswers(answers);
  // A refusal before the payee check may be the bank refusing the PIN, so it
  // stops syncs whatever became of the transfer.
  const refusedLogin = response.vop === undefined && isRejection(answers);
  const blocks = refusedLogin ? { blocks: 'bank_rejected' as const } : {};
  // Only `retrySafe` says the bank did not execute it; anything else may have.
  if (!response.retrySafe) {
    return {
      _tag: 'End',
      drop: false,
      ending: {
        status: 'outcome_unclear',
        message: `The transfer stopped, and the bank may have executed it all the same (${reason}). The user checks their banking app; Kontor does not propose it again.`,
        payeeCheck,
        runOutcome: refusedLogin ? 'bank_rejected' : 'error',
        ...blocks,
      },
    };
  }
  return {
    _tag: 'End',
    drop: false,
    ending: {
      status: 'not_executed',
      message: `The transfer was not executed (${reason}).`,
      payeeCheck,
      runOutcome: refusedLogin ? 'bank_rejected' : 'ok',
      ...blocks,
    },
  };
};

const confirmationAsked = (vop: VopResult): Action => ({
  _tag: 'End',
  drop: true,
  ending: {
    status: 'not_executed',
    message:
      'The payee matched, but the bank asked Kontor to confirm the transfer instead of asking the user for the pushTAN. Kontor confirms nothing, so it dropped the transfer and nothing was paid. The user pays this invoice outside Kontor.',
    payeeCheck: payeeCheckOf(vop),
    runOutcome: 'ok',
  },
});

export const nextAction = (
  response: TransferResponse,
  answers: ReadonlyArray<BankAnswer>,
): Action => {
  if (response.requiresVopConfirmation) {
    return response.vop?.result === 'match'
      ? confirmationAsked(response.vop)
      : mismatch(response.vop);
  }
  if (response.requiresTan) {
    // Without a payee check, the bank wants an approval for the dialog
    // itself, before it takes any order: the 90-day approval is gone.
    if (response.vop === undefined) {
      return loginApprovalAsked;
    }
    return response.vop.result === 'match'
      ? { _tag: 'AwaitPushTan' }
      : mismatch(response.vop);
  }
  return finalAnswer(response, answers);
};

// A transfer Kontor dropped, whose cancellation lib-fints could not confirm:
// the bank's end of the dialog got no answer, or an approval in the app may
// have been given before it.
export const dropUnconfirmed = (ending: Ending): Ending =>
  ending.status === 'outcome_unclear'
    ? ending
    : {
        ...ending,
        status: 'outcome_unclear',
        message:
          'Kontor dropped the transfer, but the bank did not confirm that it will not execute it, for example because an approval in the pushTAN app may still be open. If the app shows an approval for it, decline it. The user checks their banking app; Kontor does not propose it again.',
      };

export const pushTanTimedOut = (vop: VopResult | undefined): Ending => ({
  status: 'outcome_unclear',
  message:
    'No pushTAN approval arrived in time, so Kontor ended the transfer. If the pushTAN app still shows the approval, decline it. The user checks their banking app; Kontor does not propose it again.',
  payeeCheck: payeeCheckOf(vop),
  runOutcome: 'ok',
});

export const tooManySteps = (vop: VopResult | undefined): Ending => ({
  status: 'outcome_unclear',
  message:
    'The bank kept asking for another step, so Kontor ended the transfer. The user checks their banking app; Kontor does not propose it again.',
  payeeCheck: payeeCheckOf(vop),
  runOutcome: 'error',
});

// A request that failed after it may have reached the bank. Before the bank
// answered anything, Kontor does not know whether it took the PIN, so syncs
// stop until the user logs in, as after a sync's lost reply.
export const failedEnding = (error: CallFailure, answered: boolean): Ending =>
  error._tag === 'BankUnreachableError' && !answered
    ? {
        status: 'not_executed',
        message: `The bank could not be reached, so nothing was sent: ${error.message}`,
        payeeCheck: null,
        runOutcome: 'error',
      }
    : {
        status: 'outcome_unclear',
        message: `${error.message}. Kontor does not know what the bank made of the transfer. The user checks their banking app; Kontor does not propose it again.`,
        payeeCheck: null,
        runOutcome: 'error',
        ...(answered ? {} : { blocks: 'outcome_unclear' as const }),
      };

// The run record is readable by the reader role, which sees no payments, so
// it names only the outcome, never the payee.
export const runMessageOf = (ending: Ending): string =>
  `A payment ended as ${ending.status}.`;

export const eventsOf = (
  ending: Ending,
  answers: ReadonlyArray<BankAnswer>,
  at: string,
): ReadonlyArray<ApprovalEventRecord> =>
  ending.blocks === undefined
    ? []
    : [
        {
          kind: ending.blocks,
          at,
          detail: describeAnswers(answers) || runMessageOf(ending),
        },
      ];
