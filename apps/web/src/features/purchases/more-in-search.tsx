import Link from 'next/link';
import { formatDay } from '@/shared/format';
import { purchaseLimit } from './window';

// Shown when a list holds only the newest purchases of the period, with the
// booking search that finds the rest.
export const MoreInSearch = ({
  text,
  from,
}: {
  readonly text: string;
  readonly from: string;
}) => (
  <p className="border-rule border-t border-dashed pt-3 text-ink-muted text-sm">
    Showing the newest {purchaseLimit}.{' '}
    <Link
      href={`/bookings?${new URLSearchParams({ text, from }).toString()}`}
      className="text-ink underline underline-offset-2"
    >
      Search every {text === 'amazon' ? 'Amazon' : 'PayPal'} booking since{' '}
      {formatDay(from)}
    </Link>
    .
  </p>
);
