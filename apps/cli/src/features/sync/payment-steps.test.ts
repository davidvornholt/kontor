import { describe, expect, it } from 'bun:test';
import type { TransferResponse, VopResult } from '@davidvornholt/lib-fints';
import { BankCallError, BankUnreachableError } from './errors/errors';
import { failedEnding, nextAction } from './payment-steps';

// The answers the simulated bank does not give, such as a match the bank
// hands back for a decision or an execution without a pushTAN, decided
// without a bank.

const vop = (result: VopResult['result']): VopResult => ({
  result,
  noticeStructured: false,
  reasons: [],
});

// A response as lib-fints builds it: `retrySafe` exactly for a failure that
// is not uncertain.
const response = (fields: Partial<TransferResponse>): TransferResponse => {
  const built = {
    success: true,
    requiresTan: false,
    requiresVopConfirmation: false,
    outcomeUncertain: false,
    dialogId: 'SIM-DIALOG-1',
    bankingInformationUpdated: false,
    transferId: 'transfer-1',
    endToEndId: 'KONTOR-1',
    bankAnswers: [],
    ...fields,
  };
  return {
    ...built,
    retrySafe: !(built.success || built.outcomeUncertain),
  } as TransferResponse;
};

const fresh: ReadonlyArray<{ code: number; text: string }> = [];

describe('what Kontor does after an answer', () => {
  // A bank that holds a match without asking for strong authentication
  // executes on the confirmation alone (DK E.8.1, 3076 without 3091).
  it('confirms nothing, not even a match the bank hands back for a decision', () => {
    expect(
      nextAction(
        response({ requiresVopConfirmation: true, vop: vop('match') }),
        fresh,
      ),
    ).toMatchObject({
      _tag: 'End',
      drop: true,
      ending: { status: 'not_executed', payeeCheck: { result: 'match' } },
    });
  });

  it.each(['closeMatch', 'noMatch', 'notApplicable'] as const)(
    'drops a transfer whose payee check reported %s, also with a TAN asked for',
    (result) => {
      for (const fields of [
        { requiresVopConfirmation: true },
        { requiresTan: true, tanReference: 'TAN-1' },
      ]) {
        expect(
          nextAction(response({ ...fields, vop: vop(result) }), fresh),
        ).toMatchObject({
          _tag: 'End',
          drop: true,
          ending: { status: 'payee_mismatch', payeeCheck: { result } },
        });
      }
    },
  );

  it('drops a transfer the bank asks for a TAN for without a payee check', () => {
    expect(
      nextAction(response({ requiresTan: true, tanReference: 'TAN-1' }), fresh),
    ).toMatchObject({
      _tag: 'End',
      drop: true,
      ending: {
        status: 'not_executed',
        runOutcome: 'approval_required',
        blocks: 'sca_requested',
      },
    });
  });

  it('waits for the pushTAN of a match', () => {
    expect(
      nextAction(
        response({
          requiresTan: true,
          tanReference: 'TAN-1',
          vop: vop('match'),
        }),
        fresh,
      ),
    ).toEqual({ _tag: 'AwaitPushTan' });
  });

  it('reports an execution as it is, and an uncertain stop as unclear', () => {
    expect(
      nextAction(
        response({ executionConfirmed: true, vop: vop('match') }),
        fresh,
      ),
    ).toMatchObject({
      _tag: 'End',
      drop: false,
      ending: {
        status: 'executed',
        message: 'The bank executed the transfer.',
      },
    });
    expect(
      nextAction(
        response({ success: false, outcomeUncertain: true, vop: vop('match') }),
        fresh,
      ),
    ).toMatchObject({ ending: { status: 'outcome_unclear' } });
  });

  it('stops syncs after a refusal before the payee check, which may be the PIN', () => {
    const answers = [{ code: 9931, text: 'PIN falsch' }];
    expect(nextAction(response({ success: false }), answers)).toMatchObject({
      ending: {
        status: 'not_executed',
        runOutcome: 'bank_rejected',
        blocks: 'bank_rejected',
      },
    });
  });
});

describe('a refusal the bank may have executed all the same', () => {
  it('still stops syncs when it came before the payee check', () => {
    expect(
      nextAction(response({ success: false, outcomeUncertain: true }), [
        { code: 9000, text: 'Auftrag abgelehnt' },
      ]),
    ).toMatchObject({
      ending: {
        status: 'outcome_unclear',
        runOutcome: 'bank_rejected',
        blocks: 'bank_rejected',
      },
    });
  });
});

describe('a transfer that fails', () => {
  it('sent nothing when the bank could not be reached before any answer', () => {
    expect(
      failedEnding(new BankUnreachableError({ message: 'refused' }), false),
    ).toMatchObject({ status: 'not_executed' });
  });

  it('is unclear otherwise, and stops syncs before the bank answered anything', () => {
    expect(
      failedEnding(new BankCallError({ message: 'lost' }), false),
    ).toMatchObject({ status: 'outcome_unclear', blocks: 'outcome_unclear' });
    expect(
      failedEnding(new BankCallError({ message: 'lost' }), true),
    ).not.toHaveProperty('blocks');
  });
});
