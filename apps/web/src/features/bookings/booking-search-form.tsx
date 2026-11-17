import { Search } from 'lucide-react';
import { useId } from 'react';
import { formatIban } from '@/shared/format';
import type { BookingSearch } from './search';

const fieldClass =
  'w-full rounded-sm border border-rule bg-paper px-3 py-2 text-ink placeholder:text-ink-muted';

const labelClass = 'flex flex-col gap-1 text-sm';

// A plain GET form, so a search lives in the address bar and works without
// JavaScript.
export const BookingSearchForm = ({
  accounts,
  values,
  problems,
}: {
  readonly accounts: ReadonlyArray<{
    readonly iban: string;
    readonly product: string | null;
  }>;
  readonly values: BookingSearch['values'];
  readonly problems: ReadonlyArray<string>;
}) => {
  const amountHintId = useId();
  const problemListId = useId();
  return (
    <search>
      <form
        action="/bookings"
        method="get"
        aria-describedby={problems.length > 0 ? problemListId : undefined}
        className="grid grid-cols-2 gap-3 sm:grid-cols-6"
      >
        <label className={`${labelClass} col-span-2 sm:col-span-6`}>
          Words in the booking
          <input
            type="search"
            name="text"
            defaultValue={values.text}
            placeholder="Payee, remittance or reference"
            className={fieldClass}
          />
        </label>
        <label className={`${labelClass} col-span-2 sm:col-span-3`}>
          Account
          <select
            name="account"
            defaultValue={values.account}
            className={fieldClass}
          >
            <option value="">All accounts</option>
            {accounts.map((account) => (
              <option key={account.iban} value={account.iban}>
                {account.product ?? 'Account'} · {formatIban(account.iban)}
              </option>
            ))}
          </select>
        </label>
        <label className={`${labelClass} col-span-2 sm:col-span-3`}>
          Direction
          <select
            name="direction"
            defaultValue={values.direction}
            className={fieldClass}
          >
            <option value="">Money in and out</option>
            <option value="out">Money out</option>
            <option value="in">Money in</option>
          </select>
        </label>
        <label className={`${labelClass} sm:col-span-2`}>
          From
          <input
            type="date"
            name="from"
            defaultValue={values.from}
            className={`${fieldClass} printer`}
          />
        </label>
        <label className={`${labelClass} sm:col-span-2`}>
          To
          <input
            type="date"
            name="to"
            defaultValue={values.to}
            className={`${fieldClass} printer`}
          />
        </label>
        <label className={`${labelClass} col-span-2 sm:col-span-2`}>
          Amount
          <input
            type="text"
            name="amount"
            inputMode="decimal"
            defaultValue={values.amount}
            placeholder="34.99"
            aria-describedby={amountHintId}
            className={`${fieldClass} printer`}
          />
          <span id={amountHintId} className="text-ink-muted text-xs">
            Without a sign, finds money in and out.
          </span>
        </label>
        {problems.length > 0 ? (
          // The alert wraps the list so the list keeps its own role.
          <div
            id={problemListId}
            role="alert"
            className="col-span-2 rounded-sm border-2 border-alert bg-paper py-3 pr-4 pl-8 text-sm sm:col-span-6"
          >
            <ul className="list-disc">
              {problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <div className="col-span-2 flex items-center gap-4 sm:col-span-6">
          <button
            type="submit"
            className="flex items-center gap-2 rounded-sm bg-ink px-4 py-2 font-medium text-paper hover:bg-ink/85"
          >
            <Search aria-hidden="true" className="size-4" />
            Search
          </button>
          <a
            href="/bookings"
            className="rounded-sm text-ink-muted text-sm underline-offset-4 hover:underline"
          >
            Clear
          </a>
        </div>
      </form>
    </search>
  );
};
