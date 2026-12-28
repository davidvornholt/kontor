import {
  type BankState,
  type Dialog,
  findSegment,
  nextId,
  type PendingApproval,
  textFor,
} from './bank-state';
import {
  messageAnswers,
  type RequestSegment,
  type ResponseSegment,
  segment,
  segmentAnswers,
} from './wire';

// Credentials and pushTAN approvals.

// A wrong login name or PIN ends the dialog; three wrong PINs in a row
// lock the login until the bank unlocks it, which the simulator never does.
export const checkCredentials = (
  state: BankState,
  request: ReadonlyArray<RequestSegment>,
): ReadonlyArray<ResponseSegment> | undefined => {
  const signature = findSegment(request, 'HNSHK') as
    | { readonly key?: { readonly userId?: string } }
    | undefined;
  const signatureEnd = findSegment(request, 'HNSHA') as
    | { readonly customSignature?: { readonly pin?: string } }
    | undefined;
  const reject = (code: number, text: string) => [
    messageAnswers([{ code: 9050, text: textFor[9050] ?? '' }]),
    segmentAnswers([{ code, text }]),
  ];
  if (signature?.key?.userId !== state.options.login) {
    return reject(9931, 'Anmeldename oder PIN ist falsch.');
  }
  if (state.locked) {
    return reject(9942, 'PIN gesperrt.');
  }
  if (signatureEnd?.customSignature?.pin !== state.pin) {
    state.wrongPinsInARow += 1;
    state.locked = state.wrongPinsInARow >= 3;
    return reject(9931, 'Anmeldename oder PIN ist falsch.');
  }
  state.wrongPinsInARow = 0;
};

// Asks the user to approve in the app; `result` answers the order once the user
// has.
export const requestApproval = (
  state: BankState,
  dialog: Dialog,
  kind: PendingApproval['kind'],
  approved: {
    readonly tanRefSegNr: number;
    readonly result: PendingApproval['result'];
  },
): ReadonlyArray<ResponseSegment> => {
  const reference = nextId(state, 'SIM-REF');
  state.pending.set(reference, {
    dialogId: dialog.id,
    kind,
    polls: 0,
    result: approved.result,
  });
  return [
    segmentAnswers(
      [
        {
          code: 30,
          text: 'Auftrag empfangen - Sicherheitsfreigabe erforderlich.',
        },
        {
          code: 3955,
          text: 'Sicherheitsfreigabe erfolgt über einen anderen Kanal.',
        },
      ],
      approved.tanRefSegNr,
    ),
    segment('HITAN', 7, {
      tanProcess: '4',
      orderReference: reference,
      challenge: 'Bitte bestätigen Sie den Vorgang in Ihrer pushTAN-App.',
    }),
  ];
};

// A status request for a pending approval: 3956 while the user has not yet
// approved in the app, then the original order's result.
export const pollApproval = (
  state: BankState,
  dialog: Dialog,
  hktan: RequestSegment & { readonly orderRef?: string },
): ReadonlyArray<ResponseSegment> => {
  const reference = hktan.orderRef ?? '';
  const pending = state.pending.get(reference);
  if (pending === undefined || pending.dialogId !== dialog.id) {
    return [
      segmentAnswers(
        [{ code: 9210, text: 'Auftragsreferenz unbekannt.' }],
        hktan.header.segNr,
      ),
    ];
  }
  if (state.rejectApprovals) {
    state.pending.delete(reference);
    return [
      segmentAnswers(
        [{ code: 9941, text: 'Freigabe wurde abgelehnt.' }],
        hktan.header.segNr,
      ),
    ];
  }
  if (pending.polls < state.approveAfterPolls) {
    pending.polls += 1;
    return [
      segmentAnswers(
        [{ code: 3956, text: 'Sicherheitsfreigabe steht noch aus.' }],
        hktan.header.segNr,
      ),
      segment('HITAN', 7, { tanProcess: 'S', orderReference: reference }),
    ];
  }
  state.pending.delete(reference);
  return [
    ...pending.result(hktan.header.segNr),
    segment('HITAN', 7, { tanProcess: 'S', orderReference: reference }),
  ];
};
