import { bankToday } from '@kontor/archive/dates';
import {
  listAmazonPurchases,
  listPaypalPurchases,
} from '@kontor/archive/purchases';
import { Mail } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { readArchive } from '@/shared/archive';
import { requireSession } from '@/shared/auth/session';
import { formatDay } from '@/shared/format';
import type { SearchParams } from '@/shared/search-params';
import { Amount } from '@/shared/ui/amount';
import { BookingList } from '@/shared/ui/booking-list';
import { EmptyLine, Statement } from '@/shared/ui/statement';
import { MoreInSearch } from './more-in-search';
import { purchaseWindow, windowDays, windows } from './window';

// What an Amazon or PayPal booking paid for, as far as the booking says: the
// order number or merchant, and what to search the mail for to find the
// order mail. Totals per order come from the archive, in cents.

const MailHint = ({ children }: { readonly children: ReactNode }) => (
  <p className="flex items-start gap-2 text-ink-muted text-sm">
    <Mail aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
    <span>{children}</span>
  </p>
);

const Term = ({ children }: { readonly children: ReactNode }) => (
  <q className="printer text-ink">{children}</q>
);

const WindowNav = ({ days }: { readonly days: number }) => (
  <nav aria-label="Period" className="flex gap-1 text-sm">
    {windows.map((window) => (
      <Link
        key={window.days}
        href={`/purchases?days=${window.days}`}
        aria-current={window.days === days ? 'page' : undefined}
        className="rounded-sm border border-transparent px-2.5 py-1 text-ink-muted hover:text-ink aria-[current=page]:border-stamp aria-[current=page]:text-stamp"
      >
        {window.label}
      </Link>
    ))}
  </nav>
);

export const Purchases = async ({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) => {
  await requireSession();
  const days = windowDays(await searchParams);
  const window = purchaseWindow(bankToday(Date.now()), days);
  const [amazon, paypal] = await Promise.all([
    readArchive(listAmazonPurchases(window)),
    readArchive(listPaypalPurchases(window)),
  ]);
  return (
    <>
      <WindowNav days={days} />
      <Statement title="Amazon orders">
        {amazon.orders.length === 0 ? (
          <EmptyLine>No Amazon order in this period.</EmptyLine>
        ) : (
          <ul className="divide-y divide-rule">
            {amazon.orders.map((order) => (
              <li
                key={`${order.orderNumber}-${order.currency}`}
                className="flex flex-col gap-2 py-4"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <h3 className="printer font-semibold">{order.orderNumber}</h3>
                  <dl className="flex flex-wrap gap-x-4 text-sm">
                    <div className="flex gap-1.5">
                      <dt className="text-ink-muted">Charged</dt>
                      <dd>
                        <Amount
                          amount={order.charged}
                          currency={order.currency}
                        />
                      </dd>
                    </div>
                    {order.refunded === '0.00' ? null : (
                      <div className="flex gap-1.5">
                        <dt className="text-ink-muted">Refunded</dt>
                        <dd>
                          <Amount
                            amount={order.refunded}
                            currency={order.currency}
                          />
                        </dd>
                      </div>
                    )}
                    <div className="flex gap-1.5">
                      <dt className="text-ink-muted">Net</dt>
                      <dd>
                        <Amount
                          amount={order.net}
                          currency={order.currency}
                          className="font-semibold"
                        />
                      </dd>
                    </div>
                  </dl>
                </div>
                <BookingList bookings={order.bookings} />
                <MailHint>
                  Order mail: search for <Term>{order.orderNumber}</Term>
                  {order.firstBookingDate === order.lastBookingDate
                    ? ` around ${formatDay(order.firstBookingDate)}.`
                    : `, booked ${formatDay(order.firstBookingDate)} to ${formatDay(order.lastBookingDate)}.`}
                </MailHint>
              </li>
            ))}
          </ul>
        )}
        {amazon.moreOrders ? (
          <MoreInSearch text="amazon" from={window.from} />
        ) : null}
      </Statement>
      {amazon.withoutOrder.length === 0 ? null : (
        <Statement title="Amazon, no order number">
          <BookingList bookings={amazon.withoutOrder} />
          <MailHint>
            These bookings name no order, as with subscriptions. Search the mail
            from Amazon around their dates for the amount.
          </MailHint>
          {amazon.moreWithoutOrder ? (
            <MoreInSearch text="amazon" from={window.from} />
          ) : null}
        </Statement>
      )}
      <Statement title="PayPal">
        {paypal.bookings.length === 0 ? (
          <EmptyLine>No PayPal booking in this period.</EmptyLine>
        ) : (
          <ul className="divide-y divide-rule">
            {paypal.bookings.map((booking) => (
              <li key={booking.id} className="flex flex-col gap-1 py-1">
                <BookingList bookings={[booking]} />
                <MailHint>
                  {booking.merchant === null ? (
                    <>
                      No merchant named. Search PayPal’s mail for{' '}
                      {booking.reference === null ? (
                        <>the amount on {formatDay(booking.bookingDate)}.</>
                      ) : (
                        <>
                          <Term>{booking.reference}</Term> or the amount.
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      Bought from{' '}
                      <strong className="font-semibold text-ink">
                        {booking.merchant}
                      </strong>
                      . Search for <Term>{booking.merchant}</Term>
                      {booking.reference === null ? null : (
                        <>
                          {' '}
                          or <Term>{booking.reference}</Term>
                        </>
                      )}
                      .
                    </>
                  )}
                </MailHint>
              </li>
            ))}
          </ul>
        )}
        {paypal.more ? <MoreInSearch text="paypal" from={window.from} /> : null}
      </Statement>
    </>
  );
};
