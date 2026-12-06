import process from 'node:process';
import { approvalValidityDaysFrom } from '@kontor/archive/approval';
import { Context, Effect, Layer } from 'effect';
import { SettingsError } from './errors/settings';

// What a Kontor process is told through its environment. Only the database
// address is needed by every command; the bank settings are read, and their
// files opened, only by the commands that talk to the bank (sync, login and
// approve-payment), so a read command never sees the PIN.

// The bank connection as configured. Secrets are paths to files, never values
// in the environment, where `podman inspect` and /proc would show them.
export type BankSettings = {
  readonly url: string | undefined;
  readonly bankCode: string | undefined;
  readonly loginFile: string | undefined;
  readonly pinFile: string | undefined;
  readonly productIdFile: string | undefined;
};

export class Settings extends Context.Service<
  Settings,
  {
    readonly databaseUrl: string;
    // How long Kontor assumes a pushTAN approval stays valid at the bank.
    readonly approvalValidityDays: number;
    readonly bank: BankSettings;
  }
>()('kontor/shared/Settings') {
  static readonly fromEnvironment = (
    environment: Readonly<Record<string, string | undefined>>,
  ): Effect.Effect<Settings['Service'], SettingsError> =>
    Effect.gen(function* () {
      const read = (name: string): string | undefined => {
        const value = environment[name]?.trim();
        return value === undefined || value === '' ? undefined : value;
      };
      const databaseUrl = read('DATABASE_URL');
      if (databaseUrl === undefined) {
        return yield* new SettingsError({
          message: 'DATABASE_URL is not set.',
        });
      }
      const approvalValidityDays = approvalValidityDaysFrom(
        read('KONTOR_APPROVAL_VALIDITY_DAYS'),
      );
      if (approvalValidityDays === undefined) {
        return yield* new SettingsError({
          message:
            'KONTOR_APPROVAL_VALIDITY_DAYS must be a whole number of days from 1 to 180.',
        });
      }
      return Settings.of({
        databaseUrl,
        approvalValidityDays,
        bank: {
          url: read('KONTOR_FINTS_URL'),
          bankCode: read('KONTOR_FINTS_BANK_CODE'),
          loginFile: read('KONTOR_FINTS_LOGIN_FILE'),
          pinFile: read('KONTOR_FINTS_PIN_FILE'),
          productIdFile: read('KONTOR_FINTS_PRODUCT_ID_FILE'),
        },
      });
    });

  static readonly layer = Layer.effect(
    Settings,
    Effect.suspend(() => Settings.fromEnvironment(process.env)),
  );
}

// The command line an agent sent over SSH, which sshd hands the door's forced
// command in SSH_ORIGINAL_COMMAND, so it never appears in an argument list.
export const sshOriginalCommand: Effect.Effect<string> = Effect.sync(
  () => process.env.SSH_ORIGINAL_COMMAND ?? '',
);
