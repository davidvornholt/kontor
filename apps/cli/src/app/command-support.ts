import type { Effect } from 'effect';
import type { SqlClient } from 'effect/sql/SqlClient';
import type { RunReport } from '../features/sync/run-support';
import type { Settings } from '../shared/settings';

// A command either returns JSON for stdout or has already written its own
// output. `failed` exits 1 without an error, as when a sync ends in an error
// the run's report describes.
export type Outcome =
  | { readonly _tag: 'Json'; readonly value: unknown; readonly failed: boolean }
  | { readonly _tag: 'Printed'; readonly failed: boolean };

export const json = (value: unknown, failed = false): Outcome => ({
  _tag: 'Json',
  value,
  failed,
});

export const printed = (failed: boolean): Outcome => ({
  _tag: 'Printed',
  failed,
});

// Every error a command fails with is a tagged error with a message.
export type CommandError = {
  readonly _tag: string;
  readonly message: string;
};

export type CommandEffect = Effect.Effect<
  Outcome,
  CommandError,
  Settings | SqlClient
>;

// A run that skipped the bank or waits for an approval did what it should;
// one that failed or that the bank refused needs attention.
export const reportOutcome = (report: RunReport): Outcome =>
  json(
    report,
    report.outcome === 'error' || report.outcome === 'bank_rejected',
  );
