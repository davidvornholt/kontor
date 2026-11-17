import {
  listAccounts,
  listBalances,
  listTransactions,
} from '@kontor/archive/queries';
import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
// biome-ignore lint/correctness/noUnresolvedImports: Biome's resolver misses React's Suspense, which @types/react declares as a namespace constant.
import { Suspense } from 'react';
import { emptyFilter } from '@/features/bookings/search';
import { ApprovalNotice, SyncStamp } from '@/features/overview/approval-notice';
import { readApprovalStatus, readArchive } from '@/shared/archive';
import { requireSession } from '@/shared/auth/session';
import { formatDay, formatIban } from '@/shared/format';
import { Amount } from '@/shared/ui/amount';
import { bookingLine } from '@/shared/ui/booking-line';
import { BookingList } from '@/shared/ui/booking-list';
import { Reading } from '@/shared/ui/reading';
import { EmptyLine, Statement } from '@/shared/ui/statement';

const recentCount = 12;

const Overview = async () => {
  await requireSession();
  const [status, accounts, balances, recent] = await Promise.all([
    readApprovalStatus(),
    readArchive(listAccounts()),
    readArchive(listBalances({ account: undefined, history: false, limit: 0 })),
    readArchive(listTransactions(emptyFilter, recentCount)),
  ]);
  return (
    <>
      <ApprovalNotice status={status} />
      <Statement title="Balances" aside={<SyncStamp status={status} />}>
        {accounts.length === 0 ? (
          <EmptyLine>
            No accounts yet. They appear after the first sync.
          </EmptyLine>
        ) : (
          <ul className="divide-y divide-rule">
            {accounts.map((account) => {
              const balance = balances.find(
                (entry) => entry.iban === account.iban,
              );
              return (
                <li
                  key={account.iban}
                  className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1 py-4"
                >
                  <div className="min-w-0">
                    <p className="font-medium">
                      {account.product ?? 'Account'}
                    </p>
                    <p className="printer text-ink-muted text-sm">
                      {formatIban(account.iban)}
                    </p>
                  </div>
                  {balance === undefined ? (
                    <p className="text-ink-muted text-sm">No balance yet</p>
                  ) : (
                    <div className="text-right">
                      <Amount
                        amount={balance.booked ?? '0.00'}
                        currency={balance.currency}
                        className="font-semibold text-2xl sm:text-3xl"
                      />
                      <p className="text-ink-muted text-xs">
                        on {formatDay(balance.balanceDate)}
                        {balance.available === null ? null : (
                          <>
                            <span aria-hidden="true"> · </span>
                            <Amount
                              amount={balance.available}
                              currency={balance.currency}
                            />{' '}
                            available
                          </>
                        )}
                      </p>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Statement>
      <Statement
        title="Recent bookings"
        aside={
          <Link
            href="/bookings"
            className="flex items-center gap-1 rounded-sm text-sm text-stamp underline-offset-4 hover:underline"
          >
            Search bookings
            <ArrowRight aria-hidden="true" className="size-4" />
          </Link>
        }
      >
        {recent.transactions.length === 0 ? (
          <EmptyLine>No bookings yet.</EmptyLine>
        ) : (
          <BookingList bookings={recent.transactions.map(bookingLine)} />
        )}
      </Statement>
    </>
  );
};

export default function OverviewPage() {
  return (
    <>
      <h1 className="sr-only">Overview</h1>
      <Suspense fallback={<Reading />}>
        <Overview />
      </Suspense>
    </>
  );
}
