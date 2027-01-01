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

// A line that opens shortens its counterparty and remittance until it is
// opened; a line that can't open shows them in full.
const Line = ({ booking }: { readonly booking: BookingLine }) => {
  const opens = booking.details !== undefined;
  const summary = (
    <>
      <span className="printer text-ink-muted w-[6.5rem] shrink-0 pt-0.5 text-xs sm:w-28 sm:text-sm">
        {formatDay(booking.bookingDate)}
      </span>
      <span className="min-w-0 flex-1">
        <span
          className={`block font-medium ${opens ? 'truncate group-open:break-words group-open:whitespace-normal' : 'break-words'}`}
        >
          {booking.counterpartyName ?? 'No counterparty'}
        </span>
        {booking.remittance === null ? null : (
          <span
            className={`text-ink-muted text-sm break-words ${opens ? 'line-clamp-2 group-open:line-clamp-none' : ''}`}
          >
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
            className="text-ink-muted mt-1 size-4 shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none"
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
  <ul className="divide-rule divide-y">
    {bookings.map((booking) => (
      <Line key={booking.id} booking={booking} />
    ))}
  </ul>
);
