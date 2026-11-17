import { ChevronDown } from 'lucide-react';
import { formatDay } from '../format';
import { Amount } from './amount';
import type { BookingLine } from './booking-line';

const Details = ({
  details,
}: {
  readonly details: ReadonlyArray<readonly [string, string | null]>;
}) => {
  const shown = details.filter(
    (entry): entry is readonly [string, string] => entry[1] !== null,
  );
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 pt-2 pb-1 text-sm">
      {shown.map(([term, value]) => (
        <div key={term} className="contents">
          <dt className="text-ink-muted">{term}</dt>
          <dd className="printer break-all">{value}</dd>
        </div>
      ))}
    </dl>
  );
};

const Line = ({ booking }: { readonly booking: BookingLine }) => {
  const summary = (
    <>
      <span className="printer w-[6.5rem] shrink-0 pt-0.5 text-ink-muted text-xs sm:w-28 sm:text-sm">
        {formatDay(booking.bookingDate)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">
          {booking.counterpartyName ?? 'No counterparty'}
        </span>
        {booking.remittance === null ? null : (
          <span className="line-clamp-2 break-words text-ink-muted text-sm">
            {booking.remittance}
          </span>
        )}
      </span>
      <Amount
        amount={booking.amount}
        currency={booking.currency}
        className="pt-0.5"
      />
    </>
  );
  if (booking.details === undefined) {
    return <li className="flex gap-3 py-3">{summary}</li>;
  }
  return (
    <li>
      <details className="group py-3">
        <summary className="flex cursor-pointer list-none gap-3 rounded-sm [&::-webkit-details-marker]:hidden">
          {summary}
          <ChevronDown
            aria-hidden="true"
            className="mt-1 size-4 shrink-0 text-ink-muted transition-transform group-open:rotate-180 motion-reduce:transition-none"
          />
        </summary>
        <Details details={booking.details} />
      </details>
    </li>
  );
};

export const BookingList = ({
  bookings,
}: {
  readonly bookings: ReadonlyArray<BookingLine>;
}) => (
  <ul className="divide-y divide-rule">
    {bookings.map((booking) => (
      <Line key={booking.id} booking={booking} />
    ))}
  </ul>
);
