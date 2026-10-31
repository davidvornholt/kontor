import { Effect } from 'effect';
import { parseFilter, type RawFilter } from '../features/archive/filters';
import {
  computeTotals,
  type Grouping,
  groupings,
  listAccounts,
  listBalances,
  listTransactions,
} from '../features/archive/queries';
import { currentApprovalStatus } from '../shared/approval-state';
import { defineCommand, flag, UsageError } from '../shared/command-line';
import { type CommandEffect, json } from './command-support';

// The commands that only read, which are all the agent door serves.

const defaultLimit = 100;
const maxLimit = 1000;

const checkedLimit = (limit: number | undefined) =>
  limit !== undefined && limit > maxLimit
    ? Effect.fail(
        new UsageError({ message: `--limit must be at most ${maxLimit}` }),
      )
    : Effect.succeed(limit ?? defaultLimit);

const statusCommand = defineCommand(
  {
    name: 'status',
    summary: 'When Kontor last synced and whether it needs a pushTAN approval',
    flags: {
      json: flag.switch('Print JSON (the only format; accepted for clarity)'),
    },
  },
  (): CommandEffect =>
    currentApprovalStatus().pipe(
      Effect.map((status) =>
        json({
          lastSyncAt: status.lastSyncAt,
          approvalExpiresAt: status.approvalExpiresAt,
          daysLeft: status.daysLeft,
          approvalNeeded: status.approvalNeeded,
          reason: status.reason,
          lastSyncOutcome: status.lastSyncOutcome,
        }),
      ),
    ),
);

const accountsCommand = defineCommand(
  {
    name: 'accounts',
    summary: 'The archived accounts',
    flags: {},
  },
  (): CommandEffect =>
    listAccounts().pipe(Effect.map((accounts) => json({ accounts }))),
);

const balancesCommand = defineCommand(
  {
    name: 'balances',
    summary: 'The latest balance of each account, or their history',
    flags: {
      account: flag.optionalText('iban', 'Only this account'),
      history: flag.switch('Every balance Kontor observed, newest first'),
      limit: flag.optionalInteger(
        'n',
        `With --history, at most this many (default ${defaultLimit}, at most ${maxLimit})`,
      ),
    },
  },
  (values): CommandEffect =>
    Effect.gen(function* () {
      const limit = yield* checkedLimit(values.limit);
      const balances = yield* listBalances({
        account: values.account,
        history: values.history,
        limit,
      });
      return json({ balances });
    }),
);

const filterFlags = {
  account: flag.optionalText('iban', 'Only this account'),
  from: flag.optionalText('date', 'Booked on or after this day (YYYY-MM-DD)'),
  to: flag.optionalText('date', 'Booked on or before this day (YYYY-MM-DD)'),
  text: flag.optionalText(
    'text',
    'Text anywhere in the remittance, counterparty, booking text or references',
  ),
  counterparty: flag.optionalText(
    'name-or-iban',
    'Part of the counterparty name, or their exact IBAN',
  ),
  amount: flag.optionalText(
    'amount',
    'Exactly this amount, in or out (34.99); with a sign only that way (-34.99)',
  ),
  minAmount: flag.optionalText('amount', 'At least this amount, in or out'),
  maxAmount: flag.optionalText('amount', 'At most this amount, in or out'),
  direction: flag.optionalText('in|out', 'Only money in or only money out'),
} as const;

const rawFilter = (values: RawFilter): RawFilter => ({
  account: values.account,
  from: values.from,
  to: values.to,
  text: values.text,
  counterparty: values.counterparty,
  amount: values.amount,
  minAmount: values.minAmount,
  maxAmount: values.maxAmount,
  direction: values.direction,
});

const transactionsCommand = defineCommand(
  {
    name: 'transactions',
    summary: 'Archived bookings that match, newest first',
    description:
      'Archived bookings that match every given filter, newest first. Amounts are signed: negative is money out. Use kontor totals for sums; do not add amounts up yourself.',
    flags: {
      ...filterFlags,
      limit: flag.optionalInteger(
        'n',
        `At most this many (default ${defaultLimit}, at most ${maxLimit}); "more" says whether there are others`,
      ),
    },
  },
  (values): CommandEffect =>
    Effect.gen(function* () {
      const filter = yield* parseFilter(rawFilter(values));
      const limit = yield* checkedLimit(values.limit);
      return json(yield* listTransactions(filter, limit));
    }),
);

const isGrouping = (value: string): value is Grouping =>
  (groupings as ReadonlyArray<string>).includes(value);

const totalsCommand = defineCommand(
  {
    name: 'totals',
    summary: 'Sums of the bookings that match, computed by Kontor',
    description:
      'Money in, money out and the net sum of the archived bookings that match every given filter, per group and currency, computed exactly by Kontor.',
    flags: {
      ...filterFlags,
      groupBy: flag.optionalText(
        'grouping',
        `One of ${groupings.join(', ')} (default none)`,
      ),
    },
  },
  (values): CommandEffect =>
    Effect.gen(function* () {
      const filter = yield* parseFilter(rawFilter(values));
      const grouping = values.groupBy ?? 'none';
      if (!isGrouping(grouping)) {
        return yield* new UsageError({
          message: `--group-by must be one of ${groupings.join(', ')}, not "${grouping}"`,
        });
      }
      return json({
        groupBy: grouping,
        totals: yield* computeTotals(filter, grouping),
      });
    }),
);

export const readCommands = [
  statusCommand,
  accountsCommand,
  balancesCommand,
  transactionsCommand,
  totalsCommand,
];
