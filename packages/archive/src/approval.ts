import { Duration, Effect } from 'effect';
import { SqlClient } from 'effect/sql/SqlClient';

// Whether the bank still honours the user's last pushTAN approval, worked out
// from the archive alone so `kontor status` never contacts the bank. A bank
// asks for a new approval at least every 90 days (some every 180); Kontor
// counts from the last approval it saw and stops syncing when the count runs
// out, or as soon as the bank asks or refuses, so an unattended sync never
// sends a push the user did not expect and never repeats a rejected PIN. It
// stops as well after a sync that never learned how the bank answered,
// whose PIN may have been refused.

const dayMillis = Duration.toMillis(Duration.days(1));

const defaultApprovalValidityDays = 90;

// Banks ask for a new approval after 180 days at the latest.
const maxApprovalValidityDays = 180;

// KONTOR_APPROVAL_VALIDITY_DAYS as configured: the default when unset, and
// undefined when it is not a whole number of days from 1 to 180.
export const approvalValidityDaysFrom = (
  text: string | undefined,
): number | undefined => {
  const days = text === undefined ? defaultApprovalValidityDays : Number(text);
  return Number.isInteger(days) && days >= 1 && days <= maxApprovalValidityDays
    ? days
    : undefined;
};

type BlockKind = 'sca_requested' | 'bank_rejected' | 'outcome_unclear';

export type ApprovalFacts = {
  readonly lastSyncAt: string | undefined;
  readonly lastApprovedAt: string | undefined;
  // The last approval or login that the bank accepted without asking.
  readonly lastClearedAt: string | undefined;
  readonly lastBlock:
    | {
        readonly kind: BlockKind;
        readonly at: string;
      }
    | undefined;
  readonly lastSyncOutcome: string | undefined;
};

export type ApprovalReason =
  | 'valid'
  | 'never-approved'
  | 'expired'
  | 'bank-asked'
  | 'bank-rejected'
  // A sync contacted the bank and did not learn how it answered.
  | 'outcome-unclear'
  // Kontor's count ran out, but a later login found the bank still accepts
  // the old approval; syncs continue until the bank asks.
  | 'bank-still-accepts';

// What `kontor status --json` answers; README.md says which fields /wrap relies on.
export type ApprovalStatus = {
  readonly lastSyncAt: string | null;
  readonly approvalExpiresAt: string | null;
  readonly daysLeft: number;
  readonly approvalNeeded: boolean;
  readonly reason: ApprovalReason;
  readonly lastSyncOutcome: string | null;
};

const millis = (iso: string | undefined): number =>
  iso === undefined ? Number.NEGATIVE_INFINITY : Date.parse(iso);

const needed = (
  reason: ApprovalReason,
): { readonly approvalNeeded: boolean; readonly reason: ApprovalReason } => ({
  approvalNeeded: reason !== 'valid' && reason !== 'bank-still-accepts',
  reason,
});

const reasonFor = (
  facts: ApprovalFacts,
  expiresAt: number,
  nowMillis: number,
): ApprovalReason => {
  const cleared = millis(facts.lastClearedAt);
  // Event times have millisecond precision, so a block can share its
  // millisecond with the approval or confirmation the same login recorded
  // just before it. It still counts.
  const block =
    facts.lastBlock !== undefined && millis(facts.lastBlock.at) >= cleared
      ? facts.lastBlock.kind
      : undefined;
  // A refusal counts even before the first approval: a wrong PIN at the
  // first login must not be retried without the user saying so.
  if (block === 'bank_rejected') {
    return 'bank-rejected';
  }
  if (facts.lastApprovedAt === undefined) {
    return 'never-approved';
  }
  if (block === 'sca_requested') {
    return 'bank-asked';
  }
  if (block === 'outcome_unclear') {
    return 'outcome-unclear';
  }
  if (nowMillis < expiresAt) {
    return 'valid';
  }
  return cleared >= expiresAt ? 'bank-still-accepts' : 'expired';
};

export const approvalStatus = (
  facts: ApprovalFacts,
  nowMillis: number,
  validityDays: number,
): ApprovalStatus => {
  const expiresAt =
    facts.lastApprovedAt === undefined
      ? undefined
      : millis(facts.lastApprovedAt) + validityDays * dayMillis;
  const { approvalNeeded, reason } = needed(
    reasonFor(facts, expiresAt ?? Number.NEGATIVE_INFINITY, nowMillis),
  );
  const daysLeft =
    approvalNeeded || expiresAt === undefined
      ? 0
      : Math.max(0, Math.ceil((expiresAt - nowMillis) / dayMillis));
  return {
    lastSyncAt: facts.lastSyncAt ?? null,
    approvalExpiresAt:
      expiresAt === undefined ? null : new Date(expiresAt).toISOString(),
    daysLeft,
    approvalNeeded,
    reason,
    lastSyncOutcome: facts.lastSyncOutcome ?? null,
  };
};

type FactsRow = {
  readonly lastSyncAt: string | null;
  readonly lastApprovedAt: string | null;
  readonly lastClearedAt: string | null;
  readonly lastBlockKind: BlockKind | null;
  readonly lastBlockAt: string | null;
  readonly lastSyncOutcome: string | null;
};

const isoOf = (column: string) =>
  `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const definedOrUndefined = <A>(value: A | null | undefined): A | undefined =>
  value ?? undefined;

// Readable by the read-only role: only sync_run, approval_event and
// bank_contact. A bank contact without its sync_run row counts as a block
// from when it started: that run died or failed to commit how it ended, or
// is still running. A payment's run reads no account, so it counts for the
// blocks but not as a sync.
export const readApprovalFacts = Effect.fn('readApprovalFacts')(function* () {
  const sql = yield* SqlClient;
  const [row] = yield* sql.unsafe<FactsRow>(`
    select
      (select ${isoOf('max(finished_at)')} from sync_run where outcome = 'ok' and kind <> 'payment') as last_sync_at,
      (select ${isoOf('max(occurred_at)')} from approval_event where kind = 'approved') as last_approved_at,
      (select ${isoOf('max(occurred_at)')} from approval_event where kind in ('approved', 'confirmed')) as last_cleared_at,
      block.kind as last_block_kind,
      ${isoOf('block.occurred_at')} as last_block_at,
      (select outcome::text from sync_run where kind <> 'payment' order by finished_at desc, started_at desc limit 1) as last_sync_outcome
    from (select 1) as anchor
    left join lateral (
      select kind, occurred_at from (
        select kind::text as kind, occurred_at, id
        from approval_event
        where kind in ('sca_requested', 'bank_rejected', 'outcome_unclear')
        union all
        select 'outcome_unclear', started_at, 0
        from bank_contact
        where not exists (
          select from sync_run where sync_run.id = bank_contact.id
        )
      ) as blocks
      order by occurred_at desc, id desc
      limit 1
    ) as block on true
  `);
  const blockKind = definedOrUndefined(row?.lastBlockKind);
  const blockAt = definedOrUndefined(row?.lastBlockAt);
  const facts: ApprovalFacts = {
    lastSyncAt: definedOrUndefined(row?.lastSyncAt),
    lastApprovedAt: definedOrUndefined(row?.lastApprovedAt),
    lastClearedAt: definedOrUndefined(row?.lastClearedAt),
    lastBlock:
      blockKind === undefined || blockAt === undefined
        ? undefined
        : { kind: blockKind, at: blockAt },
    lastSyncOutcome: definedOrUndefined(row?.lastSyncOutcome),
  };
  return facts;
});
