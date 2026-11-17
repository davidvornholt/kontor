import 'server-only';
import { approvalStatus, readApprovalFacts } from '@kontor/archive/approval';
import { pgClientLayer } from '@kontor/db/connections';
import { Effect, ManagedRuntime } from 'effect';
import type { SqlClient } from 'effect/sql/SqlClient';
import { webSettings } from './settings';

// The page's one way into the archive: a runtime holding the read-only
// connection pool, built on the first query. Every read the page makes goes
// through here, and the role it connects as can only read.

const makeRuntime = () =>
  ManagedRuntime.make(pgClientLayer(webSettings().databaseUrl));

let runtime: ReturnType<typeof makeRuntime> | undefined;

const archiveRuntime = () => {
  runtime ??= makeRuntime();
  return runtime;
};

export const readArchive = <A, E>(
  effect: Effect.Effect<A, E, SqlClient>,
): Promise<A> => archiveRuntime().runPromise(effect);

export const readApprovalStatus = () =>
  readArchive(
    readApprovalFacts().pipe(
      Effect.map((facts) =>
        approvalStatus(facts, Date.now(), webSettings().approvalValidityDays),
      ),
    ),
  );
