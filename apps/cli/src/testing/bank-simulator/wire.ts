import { encode, Message } from '@davidvornholt/lib-fints';

// The FinTS wire format, from the bank's side. Requests are decoded and
// response segments encoded with lib-fints's own codec, so the simulator
// tests how Kontor handles a bank's behaviour, not lib-fints's protocol
// conformance: a codec bug both sides share would not show up here.

export type Answer = {
  readonly code: number;
  readonly text: string;
  readonly params?: ReadonlyArray<string>;
};

// A response segment: either a structured segment lib-fints can encode, or
// the raw text of a parameter segment it has no definition for (such as
// HISALS), which lib-fints reads only for its version.
export type ResponseSegment =
  | {
      readonly kind: 'structured';
      readonly segId: string;
      readonly version: number;
      readonly refSegNr?: number;
      readonly fields: Readonly<Record<string, unknown>>;
    }
  | {
      readonly kind: 'raw';
      readonly segId: string;
      readonly version: number;
      readonly body: string;
    };

export const segment = (
  segId: string,
  version: number,
  fields: Readonly<Record<string, unknown>>,
  refSegNr?: number,
): ResponseSegment => ({
  kind: 'structured',
  segId,
  version,
  fields,
  ...(refSegNr === undefined ? {} : { refSegNr }),
});

export const rawSegment = (
  segId: string,
  version: number,
  body: string,
): ResponseSegment => ({ kind: 'raw', segId, version, body });

export const messageAnswers = (answers: ReadonlyArray<Answer>) =>
  segment('HIRMG', 2, { answers });

export const segmentAnswers = (
  answers: ReadonlyArray<Answer>,
  refSegNr?: number,
) => segment('HIRMS', 2, { answers }, refSegNr);

type SegmentHeader = {
  readonly segId: string;
  readonly segNr: number;
  readonly version: number;
  readonly refSegNr?: number;
};

const encodeFields = (
  header: SegmentHeader,
  fields: Readonly<Record<string, unknown>>,
): string => encode({ header, ...fields });

const encodeSegment = (value: ResponseSegment, segNr: number): string =>
  value.kind === 'raw'
    ? `${value.segId}:${segNr}:${value.version}+${value.body}'`
    : encodeFields(
        {
          segId: value.segId,
          segNr,
          version: value.version,
          ...(value.refSegNr === undefined ? {} : { refSegNr: value.refSegNr }),
        },
        value.fields,
      );

// HNHBK, then the encryption envelope (HNVSK, HNVSD) around the payload, then
// HNHBS: the layout a PIN/TAN bank answers with.
export const encodeResponse = (options: {
  readonly dialogId: string;
  readonly msgNr: number;
  readonly bankCode: string;
  readonly login: string;
  readonly now: Date;
  readonly segments: ReadonlyArray<ResponseSegment>;
}): string => {
  const inner = options.segments
    .map((value, index) => encodeSegment(value, index + 2))
    .join('');
  const envelope = [
    encodeFields(
      { segId: 'HNVSK', segNr: 998, version: 3 },
      {
        secProfile: { secMethod: 'PIN', secVersion: 2 },
        secFunc: 998,
        secRole: 1,
        secId: { partyType: 2 },
        dateTime: { type: 1, date: options.now, time: options.now },
        encryption: {
          use: 2,
          mode: 2,
          algorithm: 13,
          keyParamValue: '00000000',
          keyParamName: 5,
          initParamName: 1,
        },
        key: {
          bank: { country: 280, bankId: options.bankCode },
          userId: options.login,
          keyType: 'V',
          keyNr: 0,
          keyVersion: 0,
        },
        compressMethod: 0,
      },
    ),
    encodeFields(
      { segId: 'HNVSD', segNr: 999, version: 1 },
      {
        encryptedData: inner,
      },
    ),
    encodeFields(
      { segId: 'HNHBS', segNr: options.segments.length + 2, version: 1 },
      {
        msgNr: options.msgNr,
      },
    ),
  ].join('');
  const header = (messageLength: number) =>
    encodeFields(
      { segId: 'HNHBK', segNr: 1, version: 3 },
      {
        messageLength,
        hbciVersion: 300,
        dialogId: options.dialogId,
        msgNr: options.msgNr,
        refMsg: { dialogId: options.dialogId, msgNr: options.msgNr },
      },
    );
  // The header's length field has a fixed width, so its own length is known.
  return header(header(0).length + envelope.length) + envelope;
};

// A decoded request segment. lib-fints decodes into plain objects keyed by
// the element names of its segment definitions.
export type RequestSegment = {
  readonly header: { readonly segId: string; readonly segNr: number };
  readonly [field: string]: unknown;
};

export const decodeRequest = (body: string): ReadonlyArray<RequestSegment> => {
  const text = Buffer.from(body, 'base64').toString('latin1');
  return Message.decode(text)
    .segments as unknown as ReadonlyArray<RequestSegment>;
};

export const encodeBody = (message: string): string =>
  Buffer.from(message, 'latin1').toString('base64');
