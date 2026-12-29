import process from 'node:process';
import { isIsoDate } from '@kontor/archive/dates';
import { createPool } from '@kontor/db/connections';
import { migrateDatabase } from '@kontor/db/migrate';
import { Duration, Effect, Result } from 'effect';
import { doorArguments } from '../features/door/door';
import { runLogin } from '../features/sync/login';
import { exemptionDays, overlapDays } from '../features/sync/run-support';
import { runSync } from '../features/sync/sync';
import { defineCommand, flag, UsageError } from '../shared/command-line';
import { type Program, resolve } from '../shared/command-program';
import { Settings, sshOriginalCommand } from '../shared/settings';
import {
  type CommandEffect,
  json,
  printed,
  reportOutcome,
} from './command-support';
import { paymentCommands, paymentDoorCommand } from './payment-commands';
import { readCommands } from './read-commands';

const footer =
  'Kontor reads the user’s bank accounts into an append-only archive and sends the payments the user approves. Only sync, login and approve-payment talk to the bank.';

const syncCommand = defineCommand(
  {
    name: 'sync',
    summary: 'Archive balances and recent bookings (run this on a schedule)',
    description: `Archives balances and the bookings from ${overlapDays} days before each account’s latest archived booking, reaching back at most ${exemptionDays} days. Contacts the bank only while the last pushTAN approval is valid and nothing since has blocked syncing; otherwise records a skipped run.`,
    flags: {},
  },
  (): CommandEffect => runSync().pipe(Effect.map(reportOutcome)),
);

// How often login asks the bank whether the user approved, at the least, and
// how long it waits for the approval before leaving it for the next login.
const minPollInterval = Duration.fromInputUnsafe('2 seconds');
const approvalTimeout = Duration.fromInputUnsafe('5 minutes');

const say = (line: string) =>
  Effect.sync(() => {
    process.stderr.write(`${line}\n`);
  });

const loginCommand = defineCommand(
  {
    name: 'login',
    summary:
      'Approve Kontor’s bank access with pushTAN (the user, at a terminal)',
    description:
      'Opens a bank dialog the user approves in the pushTAN app, which lets kontor sync run unattended for about 90 days, and fetches the accounts. With --history-from it also fetches older bookings, which the bank lets through only with another approval.',
    flags: {
      historyFrom: flag.optionalText(
        'date',
        'Also fetch bookings from this day on (YYYY-MM-DD)',
      ),
      tanMedia: flag.optionalText(
        'name',
        'The pushTAN device name, if the bank asks for one',
      ),
      retryAfterRejection: flag.switch(
        'Try again after the bank refused the last attempt',
      ),
      fresh: flag.switch('Fetch the bank’s parameters again, as on first use'),
    },
  },
  (values): CommandEffect =>
    Effect.gen(function* () {
      if (process.stdin.isTTY !== true) {
        return yield* new UsageError({
          message:
            'kontor login waits for a pushTAN approval; run it at a terminal.',
        });
      }
      if (values.historyFrom !== undefined && !isIsoDate(values.historyFrom)) {
        return yield* new UsageError({
          message: `--history-from must be a date like 2025-01-01, not "${values.historyFrom}"`,
        });
      }
      const report = yield* runLogin({
        historyFrom: values.historyFrom,
        tanMedia: values.tanMedia,
        retryAfterRejection: values.retryAfterRejection,
        fresh: values.fresh,
        say,
        minPollInterval,
        approvalTimeout,
      });
      return reportOutcome(report);
    }),
);

export const doorProgram: Program<CommandEffect> = {
  name: 'kontor',
  summary: 'Kontor through the agent door: read-only queries of the archive.',
  footer:
    'Amounts are signed (negative is money out). Use totals for sums. Sync and login are not available here.',
  commands: readCommands,
};

// Runs what the agent asked for, if the door serves it.
export const runDoor = (line: string): CommandEffect => {
  const args = doorArguments(line);
  if (Result.isFailure(args)) {
    return Effect.fail(new UsageError({ message: args.failure }));
  }
  const resolution = resolve(doorProgram, args.success);
  if (resolution._tag === 'Invalid') {
    return Effect.fail(resolution.error);
  }
  if (resolution._tag === 'Help') {
    return Effect.sync(() => {
      process.stdout.write(`${resolution.text}\n`);
      return printed(false);
    });
  }
  return resolution.value;
};

const doorCommand = defineCommand(
  {
    name: 'door',
    summary:
      'Run the read-only command in SSH_ORIGINAL_COMMAND (the SSH door’s forced command)',
    flags: {},
  },
  (): CommandEffect => Effect.flatMap(sshOriginalCommand, runDoor),
);

const migrateCommand = defineCommand(
  {
    name: 'migrate',
    summary: 'Apply the database migrations (needs the owner role)',
    flags: {},
  },
  (): CommandEffect =>
    Effect.gen(function* () {
      const settings = yield* Settings;
      const pool = createPool(settings.databaseUrl);
      yield* migrateDatabase(pool).pipe(
        Effect.ensuring(Effect.promise(() => pool.end())),
      );
      return json({ migrated: true });
    }),
);

// The idle command's interval does nothing but hold the event loop open.
const keepAliveMillis = Duration.toMillis(Duration.minutes(1));

// The app container only idles, so a release can prove with `kontor status`
// that the image reaches the archive.
const idleCommand = defineCommand(
  {
    name: 'idle',
    summary: 'Wait until stopped (the app container’s main process)',
    flags: {},
  },
  (): CommandEffect =>
    Effect.callback<void>((resume) => {
      const keepAlive = setInterval(() => undefined, keepAliveMillis);
      const stop = () => {
        clearInterval(keepAlive);
        resume(Effect.void);
      };
      process.once('SIGTERM', stop);
      process.once('SIGINT', stop);
      return Effect.sync(() => {
        clearInterval(keepAlive);
        process.off('SIGTERM', stop);
        process.off('SIGINT', stop);
      });
    }).pipe(Effect.as(printed(false))),
);

export const program: Program<CommandEffect> = {
  name: 'kontor',
  summary: 'Kontor: the user’s bank accounts, read and archived.',
  footer,
  commands: [
    ...readCommands,
    syncCommand,
    loginCommand,
    ...paymentCommands,
    doorCommand,
    paymentDoorCommand,
    migrateCommand,
    idleCommand,
  ],
};
