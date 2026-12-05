import type { RequestSegment } from './wire';

// The order a transfer message carries: HKCCS and its pain.001 document.

export type Order = {
  readonly pain: string;
  readonly debtorIban: string;
  readonly creditorIban: string;
  readonly creditorName: string;
  readonly amountCents: number;
  readonly purpose: string | undefined;
  readonly endToEndId: string | undefined;
};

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
export const readOrder = (hkccs: RequestSegment): Order | undefined => {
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
  const endToEndId = xmlValue(element(xml, 'EndToEndId'));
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

// Everything HKCCS carries, to compare an authorisation's order with the
// checked one.
export const sentOrder = (hkccs: RequestSegment): string =>
  JSON.stringify([hkccs.account, hkccs.sepaDescriptor, hkccs.sepaPainMessage]);
