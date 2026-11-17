import { describe, expect, it } from 'bun:test';
import { Effect, Result } from 'effect';
import { readWebSettings } from './settings';

const files: Record<string, string> = {
  '/run/secrets/auth': 'a-secret-that-is-at-least-thirty-two-characters\n',
  '/run/secrets/github': 'github-client-secret\n',
  '/run/secrets/short': 'too-short',
  '/run/secrets/empty': '\n',
};

const readFile = (path: string): string => {
  const content = files[path];
  if (content === undefined) {
    throw new Error(`ENOENT: ${path}`);
  }
  return content;
};

const complete = {
  DATABASE_URL: 'postgresql://kontor_reader@/kontor?host=/run/postgresql',
  KONTOR_WEB_URL: 'https://kontor.example.test/',
  KONTOR_WEB_AUTH_SECRET_FILE: '/run/secrets/auth',
  KONTOR_WEB_GITHUB_CLIENT_ID: 'client-id',
  KONTOR_WEB_GITHUB_CLIENT_SECRET_FILE: '/run/secrets/github',
  KONTOR_WEB_GITHUB_ACCOUNT_ID: '157214705',
};

const problem = (environment: Record<string, string | undefined>) => {
  const result = Effect.runSync(
    Effect.result(readWebSettings(environment, readFile)),
  );
  return Result.isFailure(result) ? result.failure.message : undefined;
};

describe('web settings', () => {
  it('reads secrets from their files and the rest from the environment', () => {
    expect(Effect.runSync(readWebSettings(complete, readFile))).toEqual({
      databaseUrl: complete.DATABASE_URL,
      approvalValidityDays: 90,
      url: 'https://kontor.example.test',
      authSecret: 'a-secret-that-is-at-least-thirty-two-characters',
      githubClientId: 'client-id',
      githubClientSecret: 'github-client-secret',
      githubAccountId: '157214705',
    });
  });

  it('names what is missing or wrong without showing a secret', () => {
    expect(problem({ ...complete, DATABASE_URL: ' ' })).toBe(
      'DATABASE_URL is not set.',
    );
    expect(problem({ ...complete, KONTOR_WEB_URL: 'kontor' })).toBe(
      'KONTOR_WEB_URL must be an absolute URL.',
    );
    expect(
      problem({ ...complete, KONTOR_WEB_GITHUB_ACCOUNT_ID: 'davidvornholt' }),
    ).toBe('KONTOR_WEB_GITHUB_ACCOUNT_ID must be a numeric GitHub account ID.');
    expect(
      problem({
        ...complete,
        KONTOR_WEB_AUTH_SECRET_FILE: '/run/secrets/short',
      }),
    ).toBe('KONTOR_WEB_AUTH_SECRET_FILE must hold at least 32 characters.');
    expect(
      problem({
        ...complete,
        KONTOR_WEB_GITHUB_CLIENT_SECRET_FILE: '/run/secrets/empty',
      }),
    ).toBe('KONTOR_WEB_GITHUB_CLIENT_SECRET_FILE names an empty file.');
    expect(
      problem({
        ...complete,
        KONTOR_WEB_GITHUB_CLIENT_SECRET_FILE: '/nowhere',
      }),
    ).toBe(
      'KONTOR_WEB_GITHUB_CLIENT_SECRET_FILE names a file Kontor cannot read.',
    );
    expect(problem({ ...complete, KONTOR_APPROVAL_VALIDITY_DAYS: '365' })).toBe(
      'KONTOR_APPROVAL_VALIDITY_DAYS must be a whole number of days from 1 to 180.',
    );
  });
});
