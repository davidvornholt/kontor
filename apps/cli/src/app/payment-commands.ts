import process from 'node:process';
import { Duration, Effect, Result } from 'effect';
import { doorArguments, paymentDoorCommands } from '../features/door/door';
import {
  cancelPayment,
  listPayments,
  paymentView,
  proposePayment,
  readPayment,
} from '../features/sync/payment-proposals';
import { approvePayment } from '../features/sync/payment-run';
import { defineCommand, flag, UsageError } from '../shared/command-line';
import { type Program, resolve } from '../shared/command-program';
import { sshOriginalCommand } from '../shared/settings';
import { type CommandEffect, json, printed } from './command-support';

// The payment door is a door of its own, with its own SSH key, so the
// read-only agent door stays read-only.

// How often Kontor asks whether David approved the pushTAN, at the least,
// and how long it waits before it ends the transfer.
const minPollInterval = Duration.fromInputUnsafe('2 seconds');
const approvalTimeout = Duration.fromInputUnsafe('5 minutes');

const say = (line: string) =>
  Effect.sync(() => {
    process.stderr.write(`${line}\n`);
  });

const proposeCommand = defineCommand(
  {
    name: 'propose-payment',
    summary: 'Propose paying an invoice; nothing reaches the bank yet',
    description:
      'Records a proposal and prints what David approves: the invoice, payee, IBAN, amount, reference, the account it comes from, and how often the archive shows that IBAN was paid before. Show it to David in full.',
    flags: {
      invoice: flag.text(
        'text',
        'Which invoice this pays: sender, number, date, and where you found it',
      ),
      payee: flag.text(
        'name',
        'The payee as the invoice names the account holder',
      ),
      iban: flag.text('iban', 'The payee’s IBAN, from the invoice'),
      amount: flag.text('euros', 'The amount, such as 89.99'),
      reference: flag.text(
        'text',
        'The reference (Verwendungszweck) the invoice asks for',
      ),
      from: flag.optionalText(
        'iban',
        'The account to pay from, if the archive holds more than one',
      ),
    },
  },
  (values): CommandEffect =>
    proposePayment(values).pipe(Effect.map((payment) => json({ payment }))),
);

const paymentsCommand = defineCommand(
  {
    name: 'payments',
    summary: 'Show one payment, or the most recent ones',
    flags: {
      id: flag.optionalText('id', 'Only this payment'),
    },
  },
  (values): CommandEffect =>
    values.id === undefined
      ? listPayments().pipe(Effect.map((payments) => json({ payments })))
      : readPayment(values.id).pipe(
          Effect.map((payment) => json({ payment: paymentView(payment) })),
        ),
);

const approveCommand = defineCommand(
  {
    name: 'approve-payment',
    summary:
      'Send a proposal David approved; the bank usually asks him for a pushTAN (waits up to 5 minutes)',
    description:
      'Run it only after David approved this proposal in the thread, with the IBAN and amount he saw, because the bank may execute the transfer on it alone. The bank checks the payee first: anything but a match drops the transfer, and Kontor confirms nothing. On a match the bank usually sends David a pushTAN and executes the transfer only when he approves it, but it may waive the pushTAN and execute the transfer straight away. A proposal reaches the bank at most once.',
    flags: {
      id: flag.text('id', 'The payment David approved'),
      iban: flag.text('iban', 'The IBAN David approved'),
      amount: flag.text('euros', 'The amount David approved'),
    },
  },
  (values): CommandEffect =>
    approvePayment({
      id: values.id,
      iban: values.iban,
      amount: values.amount,
      say,
      minPollInterval,
      approvalTimeout,
    }).pipe(
      Effect.map((payment) => json({ payment }, payment.status !== 'executed')),
    ),
);

const cancelCommand = defineCommand(
  {
    name: 'cancel-payment',
    summary: 'Drop a proposal David did not approve',
    flags: {
      id: flag.text('id', 'The payment to drop'),
    },
  },
  (values): CommandEffect =>
    cancelPayment(values.id).pipe(Effect.map((payment) => json({ payment }))),
);

export const paymentCommands = [
  proposeCommand,
  paymentsCommand,
  approveCommand,
  cancelCommand,
];

export const paymentDoorProgram: Program<CommandEffect> = {
  name: 'kontor',
  summary:
    'Kontor’s payment door: propose payments, and send the ones David approved.',
  footer:
    'Money moves only after David approved the proposal in the thread. The bank usually asks for a pushTAN in his app as well, but it may execute the transfer without one, so his approval in the thread is the final one. Any payee check other than a match stops the payment.',
  commands: paymentCommands,
};

export const runPaymentDoor = (line: string): CommandEffect => {
  const args = doorArguments(line, paymentDoorCommands);
  if (Result.isFailure(args)) {
    return Effect.fail(new UsageError({ message: args.failure }));
  }
  const resolution = resolve(paymentDoorProgram, args.success);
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

export const paymentDoorCommand = defineCommand(
  {
    name: 'payment-door',
    summary:
      'Run the payment command in SSH_ORIGINAL_COMMAND (the payment door’s forced command)',
    flags: {},
  },
  (): CommandEffect => Effect.flatMap(sshOriginalCommand, runPaymentDoor),
);
