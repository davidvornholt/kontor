import {
  computeTotals,
  listAccounts,
  listTransactions,
} from '@kontor/archive/queries';
import { readArchive } from '@/shared/archive';
import { requireSession } from '@/shared/auth/session';
import type { SearchParams } from '@/shared/search-params';
import { Amount } from '@/shared/ui/amount';
import { bookingLine } from '@/shared/ui/booking-line';
import { BookingList } from '@/shared/ui/booking-list';
import { EmptyLine, Statement } from '@/shared/ui/statement';
import { BookingSearchForm } from './booking-search-form';
import { parseBookingSearch } from './search';

const pageSize = 100;

export const BookingResults = async ({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) => {
  await requireSession();
  const search = parseBookingSearch(await searchParams);
  const accounts = await readArchive(listAccounts());
  const form = (
    <BookingSearchForm
      accounts={accounts.map((account) => ({
        iban: account.iban,
        product: account.product,
      }))}
      values={search.values}
      problems={search.problems}
    />
  );
  if (search.problems.length > 0) {
    return form;
  }
  const [found, totals] = await Promise.all([
    readArchive(listTransactions(search.filter, pageSize)),
    search.active
      ? readArchive(computeTotals(search.filter, 'none'))
      : Promise.resolve([]),
  ]);
  return (
    <>
      {form}
      <Statement
        title={search.active ? 'Found' : 'Latest bookings'}
        aside={
          totals.length === 0 ? null : (
            <div className="flex flex-col items-end gap-0.5 text-sm">
              {totals.map((total) => (
                <dl
                  key={total.currency}
                  className="flex flex-wrap justify-end gap-x-4"
                >
                  <div className="flex gap-1.5">
                    <dt className="text-ink-muted">
                      {total.count === 1 ? 'Booking' : 'Bookings'}
                    </dt>
                    <dd className="printer">{total.count}</dd>
                  </div>
                  <div className="flex gap-1.5">
                    <dt className="text-ink-muted">In</dt>
                    <dd>
                      <Amount
                        amount={total.incoming ?? '0.00'}
                        currency={total.currency}
                      />
                    </dd>
                  </div>
                  <div className="flex gap-1.5">
                    <dt className="text-ink-muted">Out</dt>
                    <dd>
                      <Amount
                        amount={total.outgoing ?? '0.00'}
                        currency={total.currency}
                      />
                    </dd>
                  </div>
                  <div className="flex gap-1.5">
                    <dt className="text-ink-muted">Net</dt>
                    <dd>
                      <Amount
                        amount={total.net ?? '0.00'}
                        currency={total.currency}
                        className="font-semibold"
                      />
                    </dd>
                  </div>
                </dl>
              ))}
            </div>
          )
        }
      >
        {found.transactions.length === 0 ? (
          <EmptyLine>
            {search.active
              ? 'No booking matches. Try fewer words or a wider date range.'
              : 'No bookings yet.'}
          </EmptyLine>
        ) : (
          <BookingList bookings={found.transactions.map(bookingLine)} />
        )}
        {found.more ? (
          <p className="border-rule border-t border-dashed pt-3 text-ink-muted text-sm">
            Showing the newest {pageSize}. Narrow the search to see older ones
            {search.active ? '; the totals count every match' : ''}.
          </p>
        ) : null}
      </Statement>
    </>
  );
};
