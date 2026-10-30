// A booking's identity across fetches. Banks give no stable id for a booking
// (the bank reference is optional and not always unique), so Kontor hashes
// the fields that do not change once a booking is booked. Identical bookings
// on the same day (two equal card payments) share a fingerprint and are told
// apart by `occurrence`, their position among equals within one fetch. A
// later fetch that covers the same day numbers them the same way, so it adds
// nothing; one that sees a third adds exactly that one.

export type FingerprintFields = {
  readonly bookingDate: string;
  readonly valueDate: string;
  readonly amountCents: bigint;
  readonly currency: string;
  readonly counterpartyIban: string | null;
  readonly remittance: string | null;
};

const normalise = (value: string | null): string =>
  (value ?? '').replaceAll(/\s+/gu, '').toLowerCase();

export const fingerprintOf = (fields: FingerprintFields): string =>
  new Bun.CryptoHasher('sha256')
    .update(
      [
        fields.bookingDate,
        fields.valueDate,
        fields.amountCents.toString(),
        fields.currency.toUpperCase(),
        normalise(fields.counterpartyIban),
        normalise(fields.remittance),
      ].join('\u001f'),
    )
    .digest('hex');

// Numbers each item among the items of one fetch that share its fingerprint,
// in the order the bank sent them.
export const withOccurrences = <A extends { readonly fingerprint: string }>(
  items: ReadonlyArray<A>,
): ReadonlyArray<A & { readonly occurrence: number }> => {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const occurrence = seen.get(item.fingerprint) ?? 0;
    seen.set(item.fingerprint, occurrence + 1);
    return { ...item, occurrence };
  });
};
