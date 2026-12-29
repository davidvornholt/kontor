import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Effect } from 'effect';
import { SqlClient } from 'effect/sql/SqlClient';
import { type Harness, startHarness } from '../testing/harness';
import { errorMessage } from './database-error';

const timeoutMs = 60_000;

let harness: Harness;

beforeAll(async () => {
  harness = await startHarness('kontor_database_error');
}, timeoutMs);

afterAll(async () => {
  await harness?.close();
}, timeoutMs);

const failure = (statement: string) =>
  harness.run(
    Effect.gen(function* () {
      const sql = yield* SqlClient;
      return yield* Effect.flip(sql.unsafe(statement));
    }),
    'kontor_reader',
  );

describe('errorMessage', () => {
  it('names a table the migrations have not created', async () => {
    expect(errorMessage(await failure('select * from missing'))).toContain(
      'relation "missing" does not exist',
    );
  });

  it('names what the role may not do', async () => {
    const message = errorMessage(await failure('select * from payment'));
    expect(message).toContain('permission denied for table payment');
    expect(message).toContain('kontor-bank');
  });

  it('leaves every other error as it is', () => {
    expect(errorMessage({ message: 'No payment has the id 1.' })).toBe(
      'No payment has the id 1.',
    );
  });
});
