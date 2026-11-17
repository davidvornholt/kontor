import { describe, expect, it } from 'bun:test';
import {
  cookieHeader,
  signInWithFakeGitHub,
} from '../../testing/github-sign-in';
import type { WebSettings } from '../settings';
import { createAuth, handleAuthRequest, readSession } from './auth';

// The whole GitHub round trip against Better Auth itself, with GitHub's
// token and user endpoints answered by the test.

const origin = 'http://127.0.0.1:3197';
const allowedId = '157214705';

const settings: WebSettings = {
  databaseUrl: 'postgresql://unused',
  approvalValidityDays: 90,
  url: origin,
  authSecret: 'test-secret-that-is-long-enough-for-better-auth-0123456789',
  githubClientId: 'test-client',
  githubClientSecret: 'test-client-secret',
  githubAccountId: allowedId,
};

const signInAs = async (id: number, login: string) => {
  const auth = createAuth(settings);
  const { authorize, callback } = await signInWithFakeGitHub(auth, origin, {
    id,
    login,
  });
  return { auth, authorize, callback };
};

const cookiesOf = cookieHeader;

describe('GitHub sign-in', () => {
  it('sends the browser to GitHub, which sends it back to the callback', async () => {
    const { authorize } = await signInAs(Number(allowedId), 'owner');
    expect(authorize.origin).toBe('https://github.com');
    expect(authorize.searchParams.get('redirect_uri')).toBe(
      `${origin}/api/auth/callback/github`,
    );
  });

  it('lets the configured account in, with a session in its cookies alone', async () => {
    const { auth, callback } = await signInAs(Number(allowedId), 'owner');
    expect(callback.status).toBe(302);
    expect(callback.headers.get('location')).toBe('/');
    const cookies = new Headers({ cookie: cookiesOf(callback) });
    expect(await readSession(auth, allowedId, cookies)).toEqual({
      name: 'owner',
    });
    // A fresh instance has none of the first one's memory: the cookie alone
    // carries the session, as after a restart.
    expect(await readSession(createAuth(settings), allowedId, cookies)).toEqual(
      { name: 'owner' },
    );
  });

  it('turns any other account away before a session exists', async () => {
    const { callback } = await signInAs(4242, 'owner-lookalike');
    expect(callback.status).toBe(302);
    const location = new URL(callback.headers.get('location') ?? '', origin);
    expect(location.origin).toBe(origin);
    expect(location.pathname).toBe('/sign-in');
    expect(location.searchParams.get('error')).toBe('account_not_allowed');
    expect(
      callback.headers
        .getSetCookie()
        .some(
          (cookie) =>
            cookie.includes('session_token=') &&
            !cookie.includes('session_token=;'),
        ),
    ).toBe(false);
  });

  it('stops counting a session once another account is configured', async () => {
    const { auth, callback } = await signInAs(Number(allowedId), 'owner');
    const cookies = new Headers({ cookie: cookiesOf(callback) });
    expect(await readSession(auth, '999', cookies)).toBeNull();
  });

  it('refuses a session sealed with another secret', async () => {
    const { callback } = await signInAs(Number(allowedId), 'owner');
    const cookies = new Headers({ cookie: cookiesOf(callback) });
    const other = createAuth({
      ...settings,
      authSecret: 'another-secret-that-is-long-enough-for-better-auth-98765',
    });
    expect(await readSession(other, allowedId, cookies)).toBeNull();
  });

  it('serves none of the other Better Auth endpoints', async () => {
    const auth = createAuth(settings);
    const { callback } = await signInAs(Number(allowedId), 'owner');
    const cookie = cookiesOf(callback);
    for (const [method, path] of [
      ['POST', '/api/auth/update-user'],
      ['POST', '/api/auth/sign-in/social'],
      ['GET', '/api/auth/get-session'],
      ['GET', '/api/auth/list-accounts'],
      ['POST', '/api/auth/callback/github'],
    ] as const) {
      // biome-ignore lint/performance/noAwaitInLoops: One request after another keeps the failure readable.
      const response = await handleAuthRequest(
        auth,
        new Request(`${origin}${path}`, {
          method,
          headers: { cookie, origin, 'content-type': 'application/json' },
          ...(method === 'POST' ? { body: '{"githubAccountId":"1"}' } : {}),
        }),
      );
      expect(response.status).toBe(404);
    }
  });

  it('has no session without cookies', async () => {
    expect(
      await readSession(createAuth(settings), allowedId, new Headers()),
    ).toBeNull();
  });
});
