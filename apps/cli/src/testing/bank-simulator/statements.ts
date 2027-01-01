// The simulated accounts and the statement documents the bank sends for
// them: CAMT (camt.052) for current accounts, MT940 for accounts that offer
// only that.

export type SimulatedTransaction = {
  readonly bookingDate: string;
  readonly valueDate: string;
  readonly amountCents: number;
  readonly counterpartyName: string;
  readonly counterpartyIban?: string;
  readonly counterpartyBic?: string;
  readonly remittance: string;
  readonly endToEndReference?: string;
  readonly mandateReference?: string;
  readonly creditorId?: string;
  readonly bookingText: string;
  readonly bankReference: string;
};

export type SimulatedAccount = {
  readonly iban: string;
  readonly bic: string;
  readonly accountNumber: string;
  readonly product: string;
  readonly currency: string;
  readonly statementFormat: 'camt' | 'mt940';
  readonly bookedCents: number;
  readonly creditLimitCents?: number;
  readonly transactions: ReadonlyArray<SimulatedTransaction>;
};

const decimal = (cents: number, separator: '.' | ','): string =>
  (Math.abs(cents) / 100).toFixed(2).replace('.', separator);

const xmlText = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const sum = (transactions: ReadonlyArray<SimulatedTransaction>): number =>
  transactions.reduce(
    (total, transaction) => total + transaction.amountCents,
    0,
  );

const camtBalance = (code: string, cents: number, date: string): string =>
  `<Bal><Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry></Tp>` +
  `<Amt Ccy="EUR">${decimal(cents, '.')}</Amt>` +
  `<CdtDbtInd>${cents < 0 ? 'DBIT' : 'CRDT'}</CdtDbtInd>` +
  `<Dt><Dt>${date}</Dt></Dt></Bal>`;

const camtEntry = (transaction: SimulatedTransaction): string => {
  const isDebit = transaction.amountCents < 0;
  const party = isDebit ? 'Cdtr' : 'Dbtr';
  const agent = isDebit ? 'CdtrAgt' : 'DbtrAgt';
  const references = [
    transaction.endToEndReference === undefined
      ? ''
      : `<EndToEndId>${xmlText(transaction.endToEndReference)}</EndToEndId>`,
    transaction.mandateReference === undefined
      ? ''
      : `<MndtId>${xmlText(transaction.mandateReference)}</MndtId>`,
  ].join('');
  return (
    `<Ntry>` +
    `<Amt Ccy="EUR">${decimal(transaction.amountCents, '.')}</Amt>` +
    `<CdtDbtInd>${isDebit ? 'DBIT' : 'CRDT'}</CdtDbtInd>` +
    `<Sts><Cd>BOOK</Cd></Sts>` +
    `<BookgDt><Dt>${transaction.bookingDate}</Dt></BookgDt>` +
    `<ValDt><Dt>${transaction.valueDate}</Dt></ValDt>` +
    `<AcctSvcrRef>${xmlText(transaction.bankReference)}</AcctSvcrRef>` +
    `<BkTxCd><Domn><Cd>PMNT</Cd><Fmly><Cd>RCDT</Cd><SubFmlyCd>ESCT</SubFmlyCd></Fmly></Domn></BkTxCd>` +
    `<NtryDtls><TxDtls>${
      references === '' ? '' : `<Refs>${references}</Refs>`
    }<RltdPties><${party}><Nm>${xmlText(transaction.counterpartyName)}</Nm></${party}>${
      transaction.counterpartyIban === undefined
        ? ''
        : `<${party}Acct><Id><IBAN>${transaction.counterpartyIban}</IBAN></Id></${party}Acct>`
    }</RltdPties>${
      transaction.counterpartyBic === undefined
        ? ''
        : `<RltdAgts><${agent}><FinInstnId><BICFI>${transaction.counterpartyBic}</BICFI></FinInstnId></${agent}></RltdAgts>`
    }<RmtInf><Ustrd>${xmlText(transaction.remittance)}</Ustrd></RmtInf>` +
    `</TxDtls></NtryDtls>` +
    `<AddtlNtryInf>${xmlText(transaction.bookingText)}</AddtlNtryInf>` +
    `</Ntry>`
  );
};

// One camt.052 report as the bank sends it inside HICAZ: UTF-8 bytes, which
// lib-fints receives as a latin1 string and converts back.
export const camtDocument = (options: {
  readonly account: SimulatedAccount;
  readonly transactions: ReadonlyArray<SimulatedTransaction>;
  readonly reportId: string;
  readonly from: string;
  readonly to: string;
}): string => {
  const closing = options.account.bookedCents;
  const opening = closing - sum(options.transactions);
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.052.001.08">` +
    `<BkToCstmrAcctRpt>` +
    `<GrpHdr><MsgId>${options.reportId}</MsgId><CreDtTm>${options.to}T12:00:00+01:00</CreDtTm></GrpHdr>` +
    `<Rpt><Id>${options.reportId}</Id><ElctrncSeqNb>1</ElctrncSeqNb>` +
    `<Acct><Id><IBAN>${options.account.iban}</IBAN></Id><Ccy>EUR</Ccy></Acct>${camtBalance(
      'PRCD',
      opening,
      options.from,
    )}${camtBalance('CLBD', closing, options.to)}${options.transactions
      .map(camtEntry)
      .join('')}</Rpt></BkToCstmrAcctRpt></Document>`;
  return Buffer.from(xml, 'utf8').toString('latin1');
};

const mt940Date = (isoDate: string): string =>
  isoDate.slice(2, 4) + isoDate.slice(5, 7) + isoDate.slice(8, 10);

const mt940Balance = (tag: string, cents: number, isoDate: string): string =>
  `${tag}${cents < 0 ? 'D' : 'C'}${mt940Date(isoDate)}EUR${decimal(cents, ',')}`;

// Field 86 carries the purpose in 27-character subfields, ?20 onwards, with
// SEPA keywords (EREF+, MREF+, CRED+, SVWZ+) each starting a new subfield.
const purposeSubfields = (transaction: SimulatedTransaction): Array<string> => {
  const parts = [
    transaction.endToEndReference === undefined
      ? undefined
      : `EREF+${transaction.endToEndReference}`,
    transaction.mandateReference === undefined
      ? undefined
      : `MREF+${transaction.mandateReference}`,
    transaction.creditorId === undefined
      ? undefined
      : `CRED+${transaction.creditorId}`,
    `SVWZ+${transaction.remittance}`,
  ].filter((part) => part !== undefined);
  return parts.flatMap((part) => part.match(/.{1,27}/gu) ?? []);
};

const purposeTags = [20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 60, 61, 62, 63];

const mt940Entry = (transaction: SimulatedTransaction): Array<string> => {
  const subfields = purposeSubfields(transaction).map(
    (text, index) => `?${purposeTags[index]}${text}`,
  );
  return [
    `:61:${mt940Date(transaction.valueDate)}${mt940Date(transaction.bookingDate).slice(2)}` +
      `${transaction.amountCents < 0 ? 'D' : 'C'}${decimal(transaction.amountCents, ',')}` +
      `NMSCNONREF//${transaction.bankReference}`,
    `:86:166?00${transaction.bookingText}`,
    ...subfields,
    ...(transaction.counterpartyBic === undefined
      ? []
      : [`?30${transaction.counterpartyBic}`]),
    ...(transaction.counterpartyIban === undefined
      ? []
      : [`?31${transaction.counterpartyIban}`]),
    `?32${transaction.counterpartyName.slice(0, 27)}`,
    ...(transaction.counterpartyName.length > 27
      ? [`?33${transaction.counterpartyName.slice(27, 54)}`]
      : []),
  ];
};

// One MT940 statement, latin1 as the bank sends it inside HIKAZ.
export const mt940Document = (options: {
  readonly account: SimulatedAccount;
  readonly bankCode: string;
  readonly transactions: ReadonlyArray<SimulatedTransaction>;
  readonly statementNumber: number;
  readonly from: string;
  readonly to: string;
}): string => {
  const closing = options.account.bookedCents;
  const opening = closing - sum(options.transactions);
  const lines = [
    ':20:STARTUMSE',
    `:25:${options.bankCode}/${options.account.accountNumber}`,
    `:28C:${String(options.statementNumber).padStart(5, '0')}/001`,
    mt940Balance(':60F:', opening, options.from),
    ...options.transactions.flatMap(mt940Entry),
    mt940Balance(':62F:', closing, options.to),
    '-',
  ];
  return `\r\n${lines.join('\r\n')}\r\n`;
};
