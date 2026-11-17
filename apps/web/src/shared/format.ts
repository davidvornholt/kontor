// How the page writes amounts, dates and IBANs. Amounts arrive from the
// archive as exact decimal strings ("-1234.50") and are only regrouped here,
// never turned into numbers.

const minus = '−';
const thousands = /\B(?=(?:\d{3})+(?!\d))/gu;
const sign = /^[-+]/u;
const ibanGroup = /(?<group>.{4})(?=.)/gu;

export const formatAmount = (amount: string, currency: string): string => {
  const negative = amount.startsWith('-');
  const [whole = '0', fraction = '00'] = amount.replace(sign, '').split('.');
  const grouped = `${whole.replaceAll(thousands, ',')}.${fraction}`;
  const unit = currency === 'EUR' ? '€' : `${currency} `;
  return `${negative ? minus : ''}${unit}${grouped}`;
};

export const isOutgoing = (amount: string): boolean => amount.startsWith('-');

const dayFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

const momentFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/Berlin',
});

// A bank date (2026-11-17) as "17 Nov 2026".
export const formatDay = (isoDate: string): string =>
  dayFormat.format(new Date(`${isoDate}T00:00:00Z`));

// A moment (an ISO timestamp) in German time, as "17 Nov, 06:00".
export const formatMoment = (iso: string): string =>
  momentFormat.format(new Date(iso));

// An IBAN in groups of four, as printed on a statement.
export const formatIban = (iban: string): string =>
  iban.replaceAll(ibanGroup, '$<group> ');
