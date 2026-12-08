// biome-ignore-all lint/style/useNamingConvention: The server's settings are environment variables.
// biome-ignore lint/correctness/noNodejsModules: This script orchestrates the server process under Bun.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
// biome-ignore lint/correctness/noNodejsModules: This script orchestrates the server process under Bun.
import { mkdir, writeFile } from 'node:fs/promises';
// biome-ignore lint/correctness/noNodejsModules: This script orchestrates the server process under Bun.
import { tmpdir } from 'node:os';
// biome-ignore lint/correctness/noNodejsModules: This script orchestrates the server process under Bun.
import { dirname, join } from 'node:path';
// biome-ignore lint/correctness/noNodejsModules: This script orchestrates the server process under Bun.
import process from 'node:process';
import { serveOnFreshDatabase } from '@davidvornholt/browser-testing/fresh-database';
import { seedSyntheticArchive } from '@kontor/archive/testing';
import { asRole, prepareTestDatabase } from '@kontor/db/testing';
import { Effect } from 'effect';
import { createAuth } from '../src/shared/auth/auth';
import { readWebSettings } from '../src/shared/settings';
import { signInWithFakeGitHub } from '../src/testing/github-sign-in';
import { fixture } from './fixture';

// Serves the production build on a fresh database holding a synthetic
// archive, read as kontor_reader exactly as on the server. Before the server
// starts, it signs the fixture account in through the real GitHub callback
// with GitHub's answers faked, and leaves that session for the browsers.

const sessionSeconds = 12 * 60 * 60;
const today = new Date().toISOString().slice(0, 10);

// serveOnFreshDatabase ends the process when the server stops, so the secret
// files go when the process exits.
const secrets = mkdtempSync(join(tmpdir(), 'kontor-web-browser-'));
process.once('exit', () => rmSync(secrets, { recursive: true, force: true }));
const authSecretFile = join(secrets, 'auth-secret');
const clientSecretFile = join(secrets, 'github-client-secret');
writeFileSync(authSecretFile, fixture.authSecret);
writeFileSync(clientSecretFile, fixture.githubClientSecret);

const serverEnvironment = (databaseUrl: string) => ({
  DATABASE_URL: asRole(databaseUrl, 'kontor_reader'),
  KONTOR_WEB_URL: fixture.baseUrl,
  KONTOR_WEB_AUTH_SECRET_FILE: authSecretFile,
  KONTOR_WEB_GITHUB_CLIENT_ID: fixture.githubClientId,
  KONTOR_WEB_GITHUB_CLIENT_SECRET_FILE: clientSecretFile,
  KONTOR_WEB_GITHUB_ACCOUNT_ID: String(fixture.githubAccount.id),
});

const writeSession = async (databaseUrl: string) => {
  const settings = await Effect.runPromise(
    readWebSettings(serverEnvironment(databaseUrl), (path) =>
      readFileSync(path, 'utf8'),
    ),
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
};

await serveOnFreshDatabase({
  databasePrefix: 'kontor_browser',
  prepare: async (databaseUrl) => {
    await prepareTestDatabase(databaseUrl);
    await seedSyntheticArchive(databaseUrl, today);
    await writeSession(databaseUrl);
  },
  command: [
    process.execPath,
    'run',
    'start',
    '--hostname',
    '127.0.0.1',
    '--port',
    String(fixture.port),
  ],
  environment: serverEnvironment,
});
