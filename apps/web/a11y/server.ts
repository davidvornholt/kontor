// biome-ignore lint/correctness/noNodejsModules: This fixture orchestrates the server process under Bun.
import { readFileSync } from 'node:fs';
// biome-ignore lint/correctness/noNodejsModules: This fixture orchestrates the server process under Bun.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
// biome-ignore lint/correctness/noNodejsModules: This fixture orchestrates the server process under Bun.
import { tmpdir } from 'node:os';
// biome-ignore lint/correctness/noNodejsModules: This fixture orchestrates the server process under Bun.
import { dirname, join } from 'node:path';
// biome-ignore lint/correctness/noNodejsModules: This fixture orchestrates the server process under Bun.
import process from 'node:process';
import { seedSyntheticArchive } from '@kontor/archive/testing';
import { asRole, createTestDatabase } from '@kontor/db/testing';
// biome-ignore lint/nursery/noBunModules: The browser fixture server runs only under Bun.
import { spawn } from 'bun';
import { Effect } from 'effect';
import { createAuth } from '../src/shared/auth/auth';
import { readWebSettings } from '../src/shared/settings';
import { signInWithFakeGitHub } from '../src/testing/github-sign-in';
import { fixture } from './fixture';

// Serves the production build against a freshly seeded synthetic archive,
// read as kontor_reader exactly as on the server. Before the page starts, it
// signs the fixture account in through the real GitHub callback with
// GitHub's answers faked, and leaves that session for the browsers.

const sessionSeconds = 12 * 60 * 60;
const today = new Date().toISOString().slice(0, 10);

const database = await createTestDatabase('kontor_web_a11y');
const secrets = await mkdtemp(join(tmpdir(), 'kontor-web-a11y-'));
try {
  await seedSyntheticArchive(database.url, today);
  const authSecretFile = join(secrets, 'auth-secret');
  const clientSecretFile = join(secrets, 'github-client-secret');
  await writeFile(authSecretFile, fixture.authSecret);
  await writeFile(clientSecretFile, fixture.githubClientSecret);
  const environment = {
    ...process.env,
    DATABASE_URL: asRole(database.url, 'kontor_reader'),
    KONTOR_WEB_URL: fixture.baseUrl,
    KONTOR_WEB_AUTH_SECRET_FILE: authSecretFile,
    KONTOR_WEB_GITHUB_CLIENT_ID: fixture.githubClientId,
    KONTOR_WEB_GITHUB_CLIENT_SECRET_FILE: clientSecretFile,
    KONTOR_WEB_GITHUB_ACCOUNT_ID: String(fixture.githubAccount.id),
  };

  const settings = await Effect.runPromise(
    readWebSettings(environment, (path) => readFileSync(path, 'utf8')),
  );
  const { callback } = await signInWithFakeGitHub(
    createAuth(settings),
    fixture.baseUrl,
    fixture.githubAccount,
  );
  const expires = Math.floor(Date.now() / 1000) + sessionSeconds;
  const cookies = callback.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0] ?? '')
    .map((pair) => {
      const separator = pair.indexOf('=');
      return {
        name: pair.slice(0, separator),
        value: pair.slice(separator + 1),
      };
    })
    .filter(({ value }) => value !== '')
    .map(({ name, value }) => ({
      name,
      value,
      domain: '127.0.0.1',
      path: '/',
      expires,
      httpOnly: true,
      secure: false,
      sameSite: 'Lax' as const,
    }));
  if (!cookies.some(({ name }) => name.endsWith('session_token'))) {
    throw new Error('The fixture sign-in set no session cookie.');
  }
  await mkdir(dirname(fixture.sessionFile), { recursive: true });
  await writeFile(
    fixture.sessionFile,
    JSON.stringify({ cookies, origins: [] }),
  );

  const server = spawn(
    [
      process.execPath,
      'run',
      'start',
      '--hostname',
      '127.0.0.1',
      '--port',
      String(fixture.port),
    ],
    { env: environment, stdout: 'inherit', stderr: 'inherit' },
  );
  const stop = () => server.kill('SIGTERM');
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    process.exitCode = await server.exited;
  } finally {
    stop();
    await server.exited;
  }
} finally {
  await rm(secrets, { recursive: true, force: true });
  await database.drop();
}
