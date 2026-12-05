import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  buildPain001,
  type CreditTransfer,
  FinTSClient,
  FinTSConfig,
  type TransferResponse,
} from '@davidvornholt/lib-fints';
import { bankToday } from '@kontor/archive/dates';
import { pushTanMediaName, pushTanMethod } from './bank-parameters';
import { answerCodes, createBankState } from './bank-state';
import {
  simulatedAccounts,
  simulatedBankCode,
  simulatedHolder,
  simulatedLogin,
  simulatedPayees,
  simulatedPin,
} from './fixtures';
import { type SimulatedBank, startSimulatedBank } from './simulated-bank';
import { handleTransfer } from './transfers';
import type { RequestSegment, ResponseSegment } from './wire';

const currentAccount = '1234567';
const currentIban = 'DE15370501980001234567';

let bank: SimulatedBank;
let client: FinTSClient;

// A client that went through a pushTAN login, as Kontor's is after
// `kontor login`.
const loggedInClient = async (): Promise<FinTSClient> => {
  const config = FinTSConfig.forFirstTimeUse(
    'SIMULATEDPRODUCT01',
    '0.1',
    bank.url,
    simulatedBankCode,
    simulatedLogin,
    simulatedPin,
  );
  const fresh = new FinTSClient(config);
  await fresh.synchronize();
  fresh.selectTanMethod(pushTanMethod);
  config.tanMediaName = pushTanMediaName;
  const approved = async (
    response: Awaited<ReturnType<FinTSClient['synchronize']>>,
  ): Promise<boolean> =>
    response.requiresTan
      ? approved(await fresh.synchronizeWithTan(response.tanReference ?? ''))
      : response.success;
  if (!(await approved(await fresh.synchronize()))) {
    throw new Error('The simulated login failed.');
  }
  return fresh;
};

// Asks for the pushTAN's status until the bank answers otherwise.
const approve = async (
  response: TransferResponse,
): Promise<TransferResponse> =>
  response.requiresTan
    ? approve(await client.transferWithTan(response.tanReference ?? ''))
    : response;

const invoice: CreditTransfer = {
  name: 'Stadtwerke Köln',
  iban: 'DE02370501980001802057',
  amount: 89.99,
  purpose: 'Rechnung 2026-4711',
  endToEndId: 'KONTOR-TEST-1',
};

const sentSegments = () => bank.log.map((entry) => entry.segments);

beforeEach(async () => {
  bank = startSimulatedBank({
    login: simulatedLogin,
    pin: simulatedPin,
    bankCode: simulatedBankCode,
    holder: simulatedHolder,
    accounts: simulatedAccounts(bankToday(Date.now())),
    payees: simulatedPayees,
  });
  client = await loggedInClient();
});

afterEach(() => {
  bank.stop();
});

describe('a transfer to a payee whose name matches', () => {
  it('asks for the pushTAN at once, and its approval executes the transfer', async () => {
    expect(client.canTransfer(currentAccount)).toBe(true);
    const first = await client.transfer(currentAccount, invoice);
    expect(first).toMatchObject({
      success: true,
      requiresTan: true,
      requiresVopConfirmation: false,
      vop: { result: 'match', code: 'RCVC', iban: invoice.iban },
    });
    expect(bank.transfers).toHaveLength(0);
    const done = await approve(first);
    expect(done).toMatchObject({ success: true, requiresTan: false });
    expect(bank.transfers).toEqual([
      {
        debtorIban: currentIban,
        creditorIban: invoice.iban,
        creditorName: 'Stadtwerke Köln',
        amountCents: 8999,
        purpose: 'Rechnung 2026-4711',
        endToEndId: 'KONTOR-TEST-1',
        executedOn: bankToday(Date.now()),
      },
    ]);
    expect(sentSegments().some((segments) => segments.includes('HKVPA'))).toBe(
      false,
    );
  });

  it('keeps an end-to-end reference with an apostrophe as sent', async () => {
    await approve(
      await client.transfer(currentAccount, {
        ...invoice,
        endToEndId: "INV'42",
      }),
    );
    expect(bank.transfers[0]?.endToEndId).toBe("INV'42");
  });

  it('matches a name that differs only in case and spacing', async () => {
    const first = await client.transfer(currentAccount, {
      ...invoice,
      name: 'STADTWERKE  köln',
    });
    expect(first.vop?.result).toBe('match');
  });

  it('books the transfer, so a later statement shows it', async () => {
    await approve(await client.transfer(currentAccount, invoice));
    const statements = await client.getAccountStatements(
      currentAccount,
      new Date(),
    );
    expect(statements.success).toBe(true);
    const bookings = statements.statements.flatMap(
      (statement) => statement.transactions,
    );
    expect(
      bookings.some(
        (booking) =>
          booking.remoteAccountNumber === invoice.iban &&
          booking.amount === -89.99,
      ),
    ).toBe(true);
  });

  it('executes nothing when David declines the pushTAN', async () => {
    bank.controls.rejectApprovals(true);
    const first = await client.transfer(currentAccount, invoice);
    const ended = await client.transferWithTan(first.tanReference ?? '');
    expect(ended.success).toBe(false);
    expect(bank.transfers).toHaveLength(0);
  });
});

describe('a transfer whose payee check deviates', () => {
  it('hands back a close match with the name the payee’s bank holds, and asks for no TAN', async () => {
    const first = await client.transfer(currentAccount, {
      ...invoice,
      name: 'Stadtwerk Köln',
    });
    expect(first).toMatchObject({
      success: true,
      requiresTan: false,
      requiresVopConfirmation: true,
      vop: {
        result: 'closeMatch',
        code: 'RVMC',
        suggestedName: 'Stadtwerke Köln',
      },
    });
    expect(first.vop?.notice).toContain('haftet');
    await client.cancelTransfer(first.transferId);
    expect(bank.transfers).toHaveLength(0);
  });

  it('hands back no match, and cancelling sends nothing more than the dialog’s end', async () => {
    const first = await client.transfer(currentAccount, {
      ...invoice,
      name: 'Mallory Betrug GmbH',
    });
    expect(first).toMatchObject({
      requiresVopConfirmation: true,
      vop: { result: 'noMatch', code: 'RVNM' },
    });
    const before = bank.log.length;
    await client.cancelTransfer(first.transferId);
    expect(sentSegments().slice(before)).toEqual([
      ['HNHBK', 'HNSHK', 'HKEND', 'HNSHA', 'HNHBS'],
    ]);
    expect(bank.transfers).toHaveLength(0);
  });

  it('hands back a check that was not possible for an IBAN no payee’s bank answers for', async () => {
    const first = await client.transfer(currentAccount, {
      ...invoice,
      iban: 'DE89370400440532013000',
    });
    expect(first).toMatchObject({
      requiresVopConfirmation: true,
      vop: {
        result: 'notApplicable',
        code: 'RVNA',
        notApplicableReason: 'Die Empfängerbank nimmt nicht teil.',
      },
    });
  });

  it('executes a deviation only after HKVPA and the pushTAN', async () => {
    const first = await client.transfer(currentAccount, {
      ...invoice,
      name: 'Mallory Betrug GmbH',
    });
    const confirmed = await client.confirmTransfer(first.transferId);
    expect(confirmed).toMatchObject({ requiresTan: true });
    expect(bank.transfers).toHaveLength(0);
    expect(sentSegments().some((segments) => segments.includes('HKVPA'))).toBe(
      true,
    );
    const done = await approve(confirmed);
    expect(done.success).toBe(true);
    expect(bank.transfers).toHaveLength(1);
  });
});

describe('what the bank refuses', () => {
  it('refuses an amount over the online transfer limit before any check', async () => {
    bank.controls.setTransferLimit(5000);
    const first = await client.transfer(currentAccount, invoice);
    expect(first.success).toBe(false);
    expect(first.bankAnswers.map((answer) => answer.code)).toContain(9010);
    expect(first.outcomeUncertain).toBe(false);
    expect(bank.transfers).toHaveLength(0);
  });
});

describe('what the bank checks in a transfer message', () => {
  const state = () =>
    createBankState({
      login: simulatedLogin,
      pin: simulatedPin,
      bankCode: simulatedBankCode,
      holder: simulatedHolder,
      accounts: simulatedAccounts(bankToday(Date.now())),
      payees: simulatedPayees,
    });
  const dialog = () => ({
    id: 'SIM-DIALOG-1',
    ready: true,
    approvedHere: false,
    forTanMedia: false,
    continuationApproved: false,
  });
  const pain = (name: string) =>
    buildPain001(
      { name: simulatedHolder, iban: currentIban, bic: 'COLSDE33XXX' },
      { ...invoice, name },
    ).bytes;
  const pain001 = 'urn:iso:std:iso:20022:tech:xsd:pain.001.001.09';
  const request = (
    order: {
      readonly pain: string;
      readonly account?: string;
      readonly descriptor?: string;
    },
    first: RequestSegment,
    hktanFor = 'HKCCS',
  ): ReadonlyArray<RequestSegment> => [
    first,
    {
      header: { segId: 'HKCCS', segNr: 4 },
      account: { iban: order.account ?? currentIban, bic: 'COLSDE33XXX' },
      sepaDescriptor: order.descriptor ?? pain001,
      sepaPainMessage: order.pain,
    },
    {
      header: { segId: 'HKTAN', segNr: 5 },
      tanProcess: '4',
      segId: hktanFor,
    },
  ];
  const hkvpp: RequestSegment = {
    header: { segId: 'HKVPP', segNr: 3 },
  };
  const codes = (segments: ReadonlyArray<ResponseSegment>) =>
    answerCodes(segments);

  it('refuses an order whose TAN request names another order', () => {
    const bankState = state();
    const answer = handleTransfer(
      bankState,
      dialog(),
      request({ pain: pain('Stadtwerke Köln') }, hkvpp, 'HKSAL'),
    );
    expect(codes(answer)).toEqual([9050]);
    expect(bankState.pending.size).toBe(0);
  });

  // The document stays the same, so only the changed field can tell the
  // authorised order from the checked one.
  it.each([
    ['account', { account: 'DE66370501980009876543' }],
    [
      'descriptor',
      { descriptor: 'urn:iso:std:iso:20022:tech:xsd:pain.001.001.03' },
    ],
  ])(
    'authorises a deviation only for the order as checked, not another %s',
    (_field, change) => {
      const bankState = state();
      const ownDialog = dialog();
      const checkedPain = pain('Mallory Betrug GmbH');
      const checked = handleTransfer(
        bankState,
        ownDialog,
        request({ pain: checkedPain }, hkvpp),
      );
      const [vopId] = checked.flatMap((value) =>
        value.kind === 'structured' && value.segId === 'HIVPP'
          ? [value.fields.vopId as string]
          : [],
      );
      expect(vopId).toBeDefined();
      const hkvpa: RequestSegment = {
        header: { segId: 'HKVPA', segNr: 3 },
        vopId,
      };
      const changed = handleTransfer(
        bankState,
        ownDialog,
        request({ pain: checkedPain, ...change }, hkvpa),
      );
      expect(codes(changed)).toEqual([9210]);
      expect(bankState.pending.size).toBe(0);
      const same = handleTransfer(
        bankState,
        ownDialog,
        request({ pain: checkedPain }, hkvpa),
      );
      expect(codes(same)).toEqual([30, 3955]);
      expect(bankState.pending.size).toBe(1);
    },
  );
});
