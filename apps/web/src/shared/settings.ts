import { readFileSync } from 'node:fs';
import process from 'node:process';
import { approvalValidityDaysFrom } from '@kontor/archive/approval';
import { Effect, Schema } from 'effect';

// What the web page is told through its environment. Secrets are paths to
// files, never values in the environment, where `podman inspect` and /proc
// would show them. The page reads the archive as kontor_reader, so its
// DATABASE_URL names that role.

export class SettingsError extends Schema.TaggedError<SettingsError>()(
  'SettingsError',
  { message: Schema.String },
) {}

export type WebSettings = {
  readonly databaseUrl: string;
  readonly approvalValidityDays: number;
  // The page's own address, which GitHub sends the user back to.
  readonly url: string;
  readonly authSecret: string;
  readonly githubClientId: string;
  readonly githubClientSecret: string;
  // The one GitHub account that may sign in, by its numeric ID, which unlike
  // the login name cannot be taken over by someone else.
  readonly githubAccountId: string;
};

const minimumSecretLength = 32;
const githubAccountIdPattern = /^[1-9]\d*$/u;

export const readWebSettings = (
  environment: Readonly<Record<string, string | undefined>>,
  readSecretFile: (path: string) => string,
): Effect.Effect<WebSettings, SettingsError> =>
  Effect.gen(function* () {
    const read = (name: string): string | undefined => {
      const value = environment[name]?.trim();
      return value === undefined || value === '' ? undefined : value;
    };
    const required = (name: string): Effect.Effect<string, SettingsError> => {
      const value = read(name);
      return value === undefined
        ? Effect.fail(new SettingsError({ message: `${name} is not set.` }))
        : Effect.succeed(value);
    };
    const secret = (name: string): Effect.Effect<string, SettingsError> =>
      Effect.gen(function* () {
        const path = yield* required(name);
        const value = yield* Effect.try({
          try: () => readSecretFile(path).trim(),
          catch: () =>
            new SettingsError({
              message: `${name} names a file Kontor cannot read.`,
            }),
        });
        if (value === '') {
          return yield* new SettingsError({
            message: `${name} names an empty file.`,
          });
        }
        return value;
      });
    const databaseUrl = yield* required('DATABASE_URL');
    const approvalValidityDays = approvalValidityDaysFrom(
      read('KONTOR_APPROVAL_VALIDITY_DAYS'),
    );
    if (approvalValidityDays === undefined) {
      return yield* new SettingsError({
        message:
          'KONTOR_APPROVAL_VALIDITY_DAYS must be a whole number of days from 1 to 180.',
      });
    }
    const url = yield* required('KONTOR_WEB_URL');
    if (!URL.canParse(url)) {
      return yield* new SettingsError({
        message: 'KONTOR_WEB_URL must be an absolute URL.',
      });
    }
    const githubAccountId = yield* required('KONTOR_WEB_GITHUB_ACCOUNT_ID');
    if (!githubAccountIdPattern.test(githubAccountId)) {
      return yield* new SettingsError({
        message:
          'KONTOR_WEB_GITHUB_ACCOUNT_ID must be a numeric GitHub account ID.',
      });
    }
    const authSecret = yield* secret('KONTOR_WEB_AUTH_SECRET_FILE');
    if (authSecret.length < minimumSecretLength) {
      return yield* new SettingsError({
        message: `KONTOR_WEB_AUTH_SECRET_FILE must hold at least ${minimumSecretLength} characters.`,
      });
    }
    return {
      databaseUrl,
      approvalValidityDays,
      url: new URL(url).origin,
      authSecret,
      githubClientId: yield* required('KONTOR_WEB_GITHUB_CLIENT_ID'),
      githubClientSecret: yield* secret('KONTOR_WEB_GITHUB_CLIENT_SECRET_FILE'),
      githubAccountId,
    };
  });

let settings: WebSettings | undefined;

// Read once per process, on the first request that needs them, so a build
// never asks for them.
export const webSettings = (): WebSettings => {
  settings ??= Effect.runSync(
    readWebSettings(process.env, (path) => readFileSync(path, 'utf8')),
  );
  return settings;
};
