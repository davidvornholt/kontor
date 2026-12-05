import { requestApproval } from './approvals';
import {
  type BankState,
  bankDay,
  type Dialog,
  findSegment,
  nextId,
} from './bank-state';
import type { SimulatedTransaction } from './statements';
import {
  type Answer,
  type RequestSegment,
  type ResponseSegment,
  segment,
  segmentAnswers,
} from './wire';

// SEPA transfers (HKCCS) with verification of payee (HKVPP, HKVPA), as the
// DK specification describes them. A transfer goes out as HKVPP, HKCCS and
// HKTAN in one message. The bank compares the payee's name with the name the
// payee's bank holds for the IBAN (`SimulatedPayee`):
//
// - A match asks for the pushTAN straight away (3091: no HKVPA needed), and
//   the approval executes the transfer.
// - A close match, no match, or a check that was not possible (an IBAN no
//   payee's bank answers for) hands the result back with 3090 and no TAN.
//   Only HKVPA with the VoP ID, sent with the identical HKCCS and HKTAN,
//   authorises it anyway, and then the pushTAN executes it.
//
// An executed transfer is booked on the debtor account, so the next sync
// sees it, and listed in `transfers`.

// The name the payee's bank holds for an IBAN.
export type SimulatedPayee = {
  readonly iban: string;
  readonly name: string;
};

export type ExecutedTransfer = {
  readonly debtorIban: string;
  readonly creditorIban: string;
  readonly creditorName: string;
  readonly amountCents: number;
  readonly purpose: string | undefined;
  readonly endToEndId: string | undefined;
  readonly executedOn: string;
};

// A check whose result the bank handed back for a decision, by VoP ID.
export type HeldCheck = {
  readonly dialogId: string;
  readonly pain: string;
};

type VopCode = 'RCVC' | 'RVMC' | 'RVNM' | 'RVNA';

type Order = {
  readonly pain: string;
  readonly debtorIban: string;
  readonly creditorIban: string;
  readonly creditorName: string;
  readonly amountCents: number;
  readonly purpose: string | undefined;
  readonly endToEndId: string | undefined;
};

const notice =
  'Wenn Sie den Auftrag trotz Abweichung freigeben, kann das Geld an einen anderen Empfänger gehen. Ihre Sparkasse haftet dann nicht.';

const notApplicableReason = 'Die Empfängerbank nimmt nicht teil.';

// The text of the element at a path of nested element names, such as
// "CdtrAcct/Id/IBAN". Enough for the documents lib-fints writes.
const element = (xml: string, path: string): string | undefined => {
  const names = path.split('/');
  let rest = xml;
  for (const name of names) {
    const start = rest.indexOf(`<${name}>`);
    if (start < 0) {
      return undefined;
    }
    rest = rest.slice(start + name.length + 2);
  }
  const end = rest.indexOf(`</${names.at(-1)}>`);
  return end < 0 ? undefined : rest.slice(0, end);
};

const xmlValue = (value: string | undefined): string | undefined =>
  value
    ?.replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');

const instructedAmount = /<InstdAmt Ccy="EUR">(?<amount>[0-9.]+)<\/InstdAmt>/u;

// The pain.001 as HKCCS carries it: the document's UTF-8 bytes, one
// character per byte.
const readOrder = (hkccs: RequestSegment): Order | undefined => {
  const pain = hkccs.sepaPainMessage;
  if (typeof pain !== 'string') {
    return undefined;
  }
  const xml = Buffer.from(pain, 'latin1').toString('utf8');
  const debtorIban = element(xml, 'DbtrAcct/Id/IBAN');
  const creditorIban = element(xml, 'CdtrAcct/Id/IBAN');
  const creditorName = xmlValue(element(xml, 'Cdtr/Nm'));
  const amount = instructedAmount.exec(xml)?.groups?.amount;
  if (
    debtorIban === undefined ||
    creditorIban === undefined ||
    creditorName === undefined ||
    amount === undefined
  ) {
    return undefined;
  }
  const endToEndId = element(xml, 'EndToEndId');
  return {
    pain,
    debtorIban,
    creditorIban,
    creditorName,
    amountCents: Math.round(Number(amount) * 100),
    purpose: xmlValue(element(xml, 'Ustrd')),
    endToEndId: endToEndId === 'NOTPROVIDED' ? undefined : endToEndId,
  };
};

const normalName = (name: string): string =>
  name.toLowerCase().replaceAll(/\s+/gu, ' ').trim();

const editDistance = (left: string, right: string): number => {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (const [row, leftChar] of [...left].entries()) {
    const current = [row + 1];
    for (const [column, rightChar] of [...right].entries()) {
      current.push(
        Math.min(
          (previous[column + 1] ?? 0) + 1,
          (current[column] ?? 0) + 1,
          (previous[column] ?? 0) + (leftChar === rightChar ? 0 : 1),
        ),
      );
    }
    previous = current;
  }
  return previous[right.length] ?? 0;
};

// Names that differ only in case and spacing match; up to two changed
// letters are a close match.
const closeMatchDistance = 2;

const checkPayee = (
  state: BankState,
  order: Order,
): { readonly code: VopCode; readonly heldName?: string } => {
  const payee = state.payees.find(
    (candidate) => candidate.iban === order.creditorIban,
  );
  if (payee === undefined) {
    return { code: 'RVNA' };
  }
  const submitted = normalName(order.creditorName);
  const held = normalName(payee.name);
  if (submitted === held) {
    return { code: 'RCVC' };
  }
  return editDistance(submitted, held) <= closeMatchDistance
    ? { code: 'RVMC', heldName: payee.name }
    : { code: 'RVNM' };
};

const vopResultSegment = (
  vopId: string,
  order: Order,
  result: { readonly code: VopCode; readonly heldName?: string },
): ResponseSegment =>
  segment('HIVPP', 1, {
    vopId,
    singleResult: {
      iban: order.creditorIban,
      ...(result.heldName === undefined
        ? {}
        : { closeMatchName: result.heldName }),
      result: result.code,
      ...(result.code === 'RVNA' ? { notApplicableReason } : {}),
    },
    notice,
  });

const refused = (
  segNr: number,
  answer: Answer,
): ReadonlyArray<ResponseSegment> => [segmentAnswers([answer], segNr)];

// Books the transfer on the debtor account and lists it.
const execute = (
  state: BankState,
  order: Order,
  refSegNr: number,
): ReadonlyArray<ResponseSegment> => {
  const executedOn = bankDay(state);
  const booking: SimulatedTransaction = {
    bookingDate: executedOn,
    valueDate: executedOn,
    amountCents: -order.amountCents,
    counterpartyName: order.creditorName,
    counterpartyIban: order.creditorIban,
    remittance: order.purpose ?? '',
    ...(order.endToEndId === undefined
      ? {}
      : { endToEndReference: order.endToEndId }),
    bookingText: 'ONLINE-UEBERWEISUNG',
    bankReference: nextId(state, 'SIM-TRANSFER'),
  };
  state.accounts = state.accounts.map((account) =>
    account.iban === order.debtorIban
      ? {
          ...account,
          bookedCents: account.bookedCents - order.amountCents,
          transactions: [...account.transactions, booking],
        }
      : account,
  );
  state.transfers.push({
    debtorIban: order.debtorIban,
    creditorIban: order.creditorIban,
    creditorName: order.creditorName,
    amountCents: order.amountCents,
    purpose: order.purpose,
    endToEndId: order.endToEndId,
    executedOn,
  });
  return [
    segmentAnswers(
      [{ code: 20, text: 'Der Auftrag wurde ausgeführt.' }],
      refSegNr,
    ),
  ];
};

// Asks for the pushTAN, whose approval executes the order.
const approvalForExecution = (
  state: BankState,
  dialog: Dialog,
  order: Order,
  hktan: RequestSegment,
): ReadonlyArray<ResponseSegment> =>
  requestApproval(state, dialog, 'order', {
    tanRefSegNr: hktan.header.segNr,
    result: (refSegNr) => execute(state, order, refSegNr),
  });

// What stops an order before the check: an account Kontor may not transfer
// from, an order that names another account than its document, or an amount
// over the online transfer limit.
const orderRefusal = (
  state: BankState,
  hkccs: RequestSegment,
  order: Order,
): Answer | undefined => {
  const account = hkccs.account as { readonly iban?: string } | undefined;
  if (
    account?.iban !== order.debtorIban ||
    !state.accounts.some((candidate) => candidate.iban === order.debtorIban)
  ) {
    return { code: 9010, text: 'Auftraggeberkonto ungültig.' };
  }
  if (order.amountCents > state.transferLimitCents) {
    return {
      code: 9010,
      text: 'Der Betrag überschreitet Ihr Limit für Online-Überweisungen.',
    };
  }
};

const submit = (
  state: BankState,
  dialog: Dialog,
  segments: {
    readonly hkvpp: RequestSegment;
    readonly hkccs: RequestSegment;
    readonly hktan: RequestSegment;
  },
  order: Order,
): ReadonlyArray<ResponseSegment> => {
  const { hkvpp, hkccs, hktan } = segments;
  const refusal = orderRefusal(state, hkccs, order);
  if (refusal !== undefined) {
    return refused(hkccs.header.segNr, refusal);
  }
  const result = checkPayee(state, order);
  const vopId = nextId(state, 'SIM-VOP');
  if (result.code === 'RCVC') {
    return [
      segmentAnswers(
        [
          {
            code: 3091,
            text: 'Namensabgleich ohne Abweichung, keine Bestätigung erforderlich.',
          },
        ],
        hkvpp.header.segNr,
      ),
      vopResultSegment(vopId, order, result),
      ...approvalForExecution(state, dialog, order, hktan),
    ];
  }
  state.heldChecks.set(vopId, { dialogId: dialog.id, pain: order.pain });
  return [
    segmentAnswers(
      [
        {
          code: 3090,
          text: 'Bitte prüfen Sie das Ergebnis des Namensabgleichs.',
        },
      ],
      hkvpp.header.segNr,
    ),
    vopResultSegment(vopId, order, result),
  ];
};

// HKVPA with the identical order authorises it despite the check's result.
const authorize = (
  state: BankState,
  dialog: Dialog,
  segments: {
    readonly hkvpa: RequestSegment;
    readonly hkccs: RequestSegment;
    readonly hktan: RequestSegment;
  },
  order: Order,
): ReadonlyArray<ResponseSegment> => {
  const { hkvpa, hkccs, hktan } = segments;
  const vopId = typeof hkvpa.vopId === 'string' ? hkvpa.vopId : '';
  const held = state.heldChecks.get(vopId);
  if (held === undefined || held.dialogId !== dialog.id) {
    return refused(hkvpa.header.segNr, {
      code: 9210,
      text: 'VoP-ID unbekannt.',
    });
  }
  if (held.pain !== order.pain) {
    return refused(hkccs.header.segNr, {
      code: 9210,
      text: 'Auftrag weicht vom geprüften Auftrag ab.',
    });
  }
  state.heldChecks.delete(vopId);
  return approvalForExecution(state, dialog, order, hktan);
};

// Whether a message belongs to a transfer.
export const isTransferMessage = (
  request: ReadonlyArray<RequestSegment>,
): boolean =>
  ['HKCCS', 'HKVPP', 'HKVPA'].some(
    (segId) => findSegment(request, segId) !== undefined,
  );

export const handleTransfer = (
  state: BankState,
  dialog: Dialog,
  request: ReadonlyArray<RequestSegment>,
): ReadonlyArray<ResponseSegment> => {
  const hkccs = findSegment(request, 'HKCCS');
  const hkvpp = findSegment(request, 'HKVPP');
  const hkvpa = findSegment(request, 'HKVPA');
  const hktan = findSegment(request, 'HKTAN');
  const first = request.find((value) => value.header.segId.startsWith('HK'));
  const order = hkccs === undefined ? undefined : readOrder(hkccs);
  // The bank requires the check, and the pushTAN for the order.
  if (
    hkccs === undefined ||
    hktan === undefined ||
    order === undefined ||
    (hkvpp === undefined) === (hkvpa === undefined)
  ) {
    return refused(first?.header.segNr ?? 0, {
      code: 9050,
      text: 'Auftrag unvollständig oder nicht zulässig.',
    });
  }
  return hkvpp === undefined
    ? authorize(
        state,
        dialog,
        { hkvpa: hkvpa as RequestSegment, hkccs, hktan },
        order,
      )
    : submit(state, dialog, { hkvpp, hkccs, hktan }, order);
};
