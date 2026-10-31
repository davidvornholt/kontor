import { describe, expect, it } from 'bun:test';
import { Effect, Result } from 'effect';
import { Settings } from './settings';

// Environment variables as name and value pairs, which keeps their names
// as the environment spells them.
const read = (...variables: ReadonlyArray<readonly [string, string]>) =>
  Effect.runSync(
    Effect.result(Settings.fromEnvironment(Object.fromEntries(variables))),
  );

const database = ['DATABASE_URL', 'postgresql://reader@db/kontor'] as const;

describe('settings', () => {
  it('needs only the database for read commands', () => {
    const settings = Result.getOrThrow(read(database));
    expect(settings.approvalValidityDays).toBe(90);
    expect(settings.bank.pinFile).toBeUndefined();
  });

  it('refuses a missing database and an implausible approval period', () => {
    expect(Result.isFailure(read())).toBe(true);
    for (const days of ['0', '181', '90.5', 'ninety']) {
      const result = read(database, ['KONTOR_APPROVAL_VALIDITY_DAYS', days]);
      expect(Result.isFailure(result)).toBe(true);
    }
  });

  it('takes the bank settings as file paths', () => {
    const settings = Result.getOrThrow(
      read(
        database,
        ['KONTOR_APPROVAL_VALIDITY_DAYS', '180'],
        ['KONTOR_FINTS_PIN_FILE', ' /run/credentials/kontor-sync.service/pin '],
      ),
    );
    expect(settings.approvalValidityDays).toBe(180);
    expect(settings.bank.pinFile).toBe(
      '/run/credentials/kontor-sync.service/pin',
    );
  });
});
