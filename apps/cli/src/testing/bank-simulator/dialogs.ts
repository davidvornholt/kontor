import { requestApproval } from './approvals';
import {
  bankParameterSegments,
  bankParameterVersion,
  pushTanMethod,
  sepaAccountSegment,
  tanMediaSegment,
  userParameterSegments,
  userParameterVersion,
} from './bank-parameters';
import {
  approvalValid,
  type BankState,
  type Dialog,
  findSegment,
  orderContext,
  systemId,
  textFor,
} from './bank-state';
import {
  balanceOrder,
  orderResponse,
  reachesBeyondExemption,
  type StatementRequest,
  statementOrder,
} from './orders';
import {
  messageAnswers,
  type RequestSegment,
  type ResponseSegment,
  segment,
  segmentAnswers,
} from './wire';

// Dialog initialisation and the orders an initialised dialog serves.

export const scaRequired = (): ResponseSegment =>
  segmentAnswers([
    { code: 9075, text: 'Starke Kundenauthentifizierung notwendig.' },
  ]);

const executed = (segNr: number): ResponseSegment =>
  segmentAnswers([{ code: 20, text: 'Der Auftrag wurde ausgeführt.' }], segNr);

// The bank's and the user's parameters, sent when the client's copies are
// older than the bank's.
const initPayload = (
  state: BankState,
  request: ReadonlyArray<RequestSegment>,
): ReadonlyArray<ResponseSegment> => {
  const hkidn = findSegment(request, 'HKIDN');
  const hkvvb = findSegment(request, 'HKVVB') as
    | { readonly bpdVersion?: number; readonly updVersion?: number }
    | undefined;
  const { bankCode, login, holder } = state.options;
  return [
    segmentAnswers(
      [
        { code: 20, text: 'Der Auftrag wurde ausgeführt.' },
        {
          code: 3920,
          text: 'Zugelassene Zwei-Schritt-Verfahren für den Benutzer.',
          params: ['912', String(pushTanMethod)],
        },
        { code: 901, text: 'PIN gültig.' },
      ],
      hkidn?.header.segNr,
    ),
    ...((hkvvb?.bpdVersion ?? 0) < bankParameterVersion
      ? bankParameterSegments({ bankCode, decoupled: state.decoupled })
      : []),
    ...((hkvvb?.updVersion ?? 0) < userParameterVersion
      ? userParameterSegments({
          bankCode,
          login,
          holder,
          accounts: state.accounts,
        })
      : []),
    ...(findSegment(request, 'HKSYN') === undefined
      ? []
      : [segment('HISYN', 4, { systemId })]),
  ];
};

// What a Sparkasse answers when the dialog names a pushTAN device it does not
// know, including the "default" lib-fints sends without a name.
const unknownDevice = (segNr: number): ResponseSegment =>
  segmentAnswers(
    [
      {
        code: 9955,
        text: 'Auftrag nicht ausgeführt - Die Gerätebezeichnung ist unbekannt.',
      },
      { code: 3905, text: 'Es wurde keine Challenge erzeugt.' },
    ],
    segNr,
  );

// What a Sparkasse answers when a dialog other than the synchronisation goes
// without strong authentication, as clients did before PSD2.
const outdatedClient = (
  segNr: number | undefined,
): ReadonlyArray<ResponseSegment> => [
  messageAnswers([{ code: 9050, text: textFor[9050] ?? '' }]),
  segmentAnswers(
    [
      {
        code: 9075,
        text: 'Banking-Programm nicht PSD2-fähig, bitte aktualisieren.',
      },
    ],
    segNr,
  ),
];

const noApprovalNeeded = (segNr: number): ReadonlyArray<ResponseSegment> => [
  segmentAnswers(
    [{ code: 3076, text: 'Starke Kundenauthentifizierung nicht notwendig.' }],
    segNr,
  ),
  segment('HITAN', 7, { tanProcess: '4', orderReference: 'noref' }),
];

export const initDialog = (
  state: BankState,
  dialog: Dialog,
  request: ReadonlyArray<RequestSegment>,
): ReadonlyArray<ResponseSegment> => {
  const hktan = findSegment(request, 'HKTAN') as
    | (RequestSegment & {
        readonly tanProcess?: string;
        readonly segId?: string;
        readonly tanMedia?: string;
      })
    | undefined;
  const signature = findSegment(request, 'HNSHK') as
    | { readonly secFunc?: number }
    | undefined;
  const payload = () => initPayload(state, request);
  // Without the two-step method (security function 999, the one-step
  // method) the bank only hands out its parameters in a synchronisation,
  // as for the first contact of a new client; the dialog then accepts no
  // orders.
  if (signature?.secFunc !== pushTanMethod) {
    return findSegment(request, 'HKSYN') === undefined
      ? outdatedClient(findSegment(request, 'HKIDN')?.header.segNr)
      : payload();
  }
  if (hktan?.tanProcess !== '4') {
    return [scaRequired()];
  }
  // A dialog that only lists the TAN media refers to HKTAB, and the bank
  // ignores the device name in it (FinTS PIN/TAN B.4.3.1).
  if (hktan.segId === 'HKTAB') {
    dialog.forTanMedia = true;
    return [...payload(), ...noApprovalNeeded(hktan.header.segNr)];
  }
  const active = state.tanMedia.filter((medium) => medium.status === 1);
  if (!active.some((medium) => medium.name === hktan.tanMedia)) {
    return [unknownDevice(hktan.header.segNr)];
  }
  if (approvalValid(state)) {
    dialog.ready = true;
    return [...payload(), ...noApprovalNeeded(hktan.header.segNr)];
  }
  return requestApproval(state, dialog, 'init', {
    tanRefSegNr: hktan.header.segNr,
    result: () => {
      state.approvalGrantedAt = state.now();
      dialog.ready = true;
      dialog.approvedHere = true;
      return payload();
    },
  });
};

// Statements reaching past the 90-day exemption need an approval unless
// the dialog's own initialisation was approved; a continuation of an order
// already answered needs none, unless the bank is set to ask for one.
const statementResponse = (
  state: BankState,
  dialog: Dialog,
  request: ReadonlyArray<RequestSegment>,
  order: { readonly segNr: number; readonly statement: StatementRequest },
): ReadonlyArray<ResponseSegment> => {
  const { statement } = order;
  const result = () =>
    orderResponse(statementOrder(orderContext(state), statement), order.segNr);
  const hktan = findSegment(request, 'HKTAN');
  const continuation = statement.continuationMark !== undefined;
  const needsApproval =
    hktan !== undefined &&
    (continuation
      ? state.continuations === 'approval' && !dialog.continuationApproved
      : !dialog.approvedHere &&
        (state.statementsNeedApproval ||
          reachesBeyondExemption(orderContext(state), statement)));
  return needsApproval
    ? requestApproval(state, dialog, 'order', {
        tanRefSegNr: hktan.header.segNr,
        result: () => {
          dialog.continuationApproved ||= continuation;
          return result();
        },
      })
    : result();
};

export const handleOrders = (
  state: BankState,
  dialog: Dialog,
  request: ReadonlyArray<RequestSegment>,
): ReadonlyArray<ResponseSegment> =>
  request.flatMap((order): ReadonlyArray<ResponseSegment> => {
    const { segNr } = order.header;
    switch (order.header.segId) {
      case 'HKSAL':
        return orderResponse(
          balanceOrder(orderContext(state), { account: order.account }),
          segNr,
        );
      case 'HKCAZ':
      case 'HKKAZ':
        return statementResponse(state, dialog, request, {
          segNr,
          statement: { ...order, segId: order.header.segId },
        });
      case 'HKSPA':
        return [
          executed(segNr),
          sepaAccountSegment({
            bankCode: state.options.bankCode,
            accounts: state.accounts,
          }),
        ];
      case 'HKTAB':
        // A Sparkasse lists only all media, as HBCI4Java notes.
        return (order as { readonly mediaType?: number }).mediaType === 0
          ? [executed(segNr), tanMediaSegment(state.tanMedia)]
          : [
              segmentAnswers(
                [
                  {
                    code: 9210,
                    text: 'Wert für Art des TAN-Mediums unzulässig.',
                  },
                ],
                segNr,
              ),
            ];
      default:
        return [];
    }
  });
