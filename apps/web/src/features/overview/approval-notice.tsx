import type { ApprovalReason, ApprovalStatus } from '@kontor/archive/approval';
import { TriangleAlert } from 'lucide-react';
import { formatMoment } from '@/shared/format';

// Why syncs stopped, in the words the user acts on. Only a new login on the server
// starts them again; the agent door on the user's workstation can't log in.
const pausedBecause: Partial<Record<ApprovalReason, string>> = {
  'never-approved':
    'Kontor has not been approved at the bank yet. Syncs start after the first `sudo kontor-login` on the server.',
  expired:
    'The pushTAN approval has run out. Syncs are paused until the next `sudo kontor-login` on the server.',
  'bank-asked':
    'The bank asked for a new pushTAN approval. Syncs are paused until the next `sudo kontor-login` on the server.',
  'bank-rejected':
    'The bank refused the last login. Syncs are paused; check the PIN before the next `sudo kontor-login` on the server.',
  'outcome-unclear':
    'A sync ended without learning how the bank answered. Syncs are paused until the next `sudo kontor-login` on the server.',
};

const Command = ({ text }: { readonly text: string }) => {
  const parts = text.split('`');
  return parts.map((part, index) =>
    index % 2 === 1 ? (
      // eslint-disable-next-line react/no-array-index-key -- The parts of a fixed sentence never move.
      <code key={index} className="printer">
        {part}
      </code>
    ) : (
      part
    ),
  );
};

// The office stamp on the statement: when Kontor last synced, and for how
// long the bank's approval still holds.
export const SyncStamp = ({ status }: { readonly status: ApprovalStatus }) => (
  <p className="stamp inline-flex flex-col rounded-sm px-2.5 py-1 text-xs leading-snug tracking-wide uppercase">
    <span>
      {status.lastSyncAt === null
        ? 'Never synced'
        : `Synced ${formatMoment(status.lastSyncAt)}`}
    </span>
    {status.approvalNeeded ? (
      <span>Syncs paused</span>
    ) : (
      <span>
        {status.reason === 'bank-still-accepts'
          ? 'Old approval still accepted'
          : `Approval ${status.daysLeft} ${status.daysLeft === 1 ? 'day' : 'days'} left`}
      </span>
    )}
  </p>
);

export const ApprovalNotice = ({
  status,
}: {
  readonly status: ApprovalStatus;
}) => {
  const reason = pausedBecause[status.reason];
  if (!status.approvalNeeded || reason === undefined) {
    return null;
  }
  return (
    <div className="border-alert bg-paper flex gap-3 rounded-sm border-2 p-4 text-sm">
      <TriangleAlert
        aria-hidden="true"
        className="text-alert size-5 shrink-0"
      />
      <p>
        <strong className="font-semibold">Balances may be out of date. </strong>
        <Command text={reason} />
      </p>
    </div>
  );
};
