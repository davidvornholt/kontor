import { bankToday } from '@kontor/archive/dates';
import { pgClientLayer } from '@kontor/db/connections';
import {
  type ArchiveRole,
  asRole,
  createTestDatabase,
  type TestDatabase,
} from '@kontor/db/testing';
import { Clock, Effect, Layer } from 'effect';
import type { SqlClient } from 'effect/sql/SqlClient';
import { Settings } from '../shared/settings';
import {
  simulatedAccounts,
  simulatedBankCode,
  simulatedHolder,
  simulatedLogin,
  simulatedPayees,
  simulatedPin,
} from './bank-simulator/fixtures';
import {
  type SimulatedBank,
  startSimulatedBank,
} from './bank-simulator/simulated-bank';

// Kontor against the simulated bank and a migrated database of its own.
// Kontor's clock and the bank's move together, so a test can let 90 days
// pass between a login and a sync. Credentials live in files under /tmp, as
// systemd hands them over on the server.

const dayMillis = 24 * 60 * 60 * 1000;

export type Harness = {
  readonly bank: SimulatedBank;
  readonly database: TestDatabase;
  // The settings every run gets, for tests that start Kontor processes.
  readonly settings: Settings['Service'];
  readonly today: () => string;
  // Moves both clocks forward.
  readonly travel: (days: number) => void;
  readonly writePin: (pin: string) => Promise<void>;
  readonly run: <A, E>(
    effect: Effect.Effect<A, E, Settings | SqlClient>,
    role?: ArchiveRole | 'owner',
  ) => Promise<A>;
  readonly close: () => Promise<void>;
};

const shiftedClock = (
  clock: Clock.Clock,
  offset: () => number,
): Clock.Clock => ({
  currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe() + offset(),
  currentTimeMillis: Effect.sync(
    () => clock.currentTimeMillisUnsafe() + offset(),
  ),
  currentTimeNanosUnsafe: () =>
    clock.currentTimeNanosUnsafe() + BigInt(offset()) * 1_000_000n,
  currentTimeNanos: Effect.sync(
    () => clock.currentTimeNanosUnsafe() + BigInt(offset()) * 1_000_000n,
  ),
  monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
  monotonicTimeNanos: clock.monotonicTimeNanos,
  sleep: (duration) => clock.sleep(duration),
});

export const startHarness = async (
  prefix: string,
  options: { readonly pageSize?: number } = {},
): Promise<Harness> => {
  const database = await createTestDatabase(prefix);
  let offset = 0;
  const now = () => new Date(Date.now() + offset);
  const bank = startSimulatedBank({
    login: simulatedLogin,
    pin: simulatedPin,
    bankCode: simulatedBankCode,
    holder: simulatedHolder,
    accounts: simulatedAccounts(bankToday(Date.now())),
    payees: simulatedPayees,
    now,
    ...(options.pageSize === undefined ? {} : { pageSize: options.pageSize }),
  });
  const directory = `/tmp/kontor-test-${crypto.randomUUID()}`;
  const files = {
    login: `${directory}/login`,
    pin: `${directory}/pin`,
    productId: `${directory}/product-id`,
  };
  await Bun.write(files.login, `${simulatedLogin}\n`);
  await Bun.write(files.pin, `${simulatedPin}\n`);
  await Bun.write(files.productId, 'SIMULATEDPRODUCT01\n');
  const settings = Settings.of({
    databaseUrl: database.url,
    approvalValidityDays: 90,
    bank: {
      url: bank.url,
      bankCode: simulatedBankCode,
      loginFile: files.login,
      pinFile: files.pin,
      productIdFile: files.productId,
    },
  });
  return {
    bank,
    database,
    settings,
    today: () => bankToday(now().getTime()),
    travel: (days) => {
      offset += days * dayMillis;
    },
    writePin: async (pin) => {
      await Bun.write(files.pin, `${pin}\n`);
    },
    run: (effect, role = 'kontor_sync') => {
      const url = role === 'owner' ? database.url : asRole(database.url, role);
      const layer = Layer.merge(
        pgClientLayer(url),
        Layer.succeed(Settings, settings),
      );
      return Effect.runPromise(
        Effect.clockWith((clock) =>
          effect.pipe(
            Effect.provideService(
              Clock.Clock,
              shiftedClock(clock, () => offset),
            ),
          ),
        ).pipe(Effect.provide(layer), Effect.scoped),
      );
    },
    close: async () => {
      await bank.stop();
      await Bun.$`rm -rf ${directory}`;
      await database.drop();
    },
  };
};
