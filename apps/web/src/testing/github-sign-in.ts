import type { Auth } from '../shared/auth/auth';
import { handleAuthRequest } from '../shared/auth/auth';

// Signs in through Better Auth's real GitHub round trip, with GitHub's token
// and user endpoints answered here instead of by GitHub. For tests only.

type FakeAccount = { readonly id: number; readonly login: string };

const githubAnswers = (account: FakeAccount) => {
  const realFetch = globalThis.fetch;
  const fake = (input: string | URL | Request): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.href === 'https://github.com/login/oauth/access_token') {
      return Promise.resolve(
        Response.json({
          access_token: 'test-access-token',
          token_type: 'bearer',
          scope: 'read:user,user:email',
        }),
      );
    }
    if (url.href === 'https://api.github.com/user') {
      return Promise.resolve(
        Response.json({
          id: account.id,
          login: account.login,
          name: null,
          email: null,
          avatar_url: '',
        }),
      );
    }
    if (url.href === 'https://api.github.com/user/emails') {
      return Promise.resolve(
        Response.json([
          {
            email: `${account.login}@example.test`,
            primary: true,
            verified: true,
          },
        ]),
      );
    }
    return Promise.reject(new Error(`Unexpected request to ${url.href}`));
  };
  globalThis.fetch = Object.assign(fake, { preconnect: realFetch.preconnect });
  return () => {
    globalThis.fetch = realFetch;
  };
};

// The cookies a response sets, as a request's Cookie header would send
// them back; cookies it clears are left out.
export const cookieHeader = (response: Response): string =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0] ?? '')
    .filter((cookie) => !cookie.endsWith('='))
    .join('; ');

export const signInWithFakeGitHub = async (
  auth: Auth,
  origin: string,
  account: FakeAccount,
) => {
  const started = await auth.handler(
    new Request(`${origin}/api/auth/sign-in/social`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'github', callbackURL: '/' }),
    }),
  );
  const { url } = (await started.json()) as { readonly url: string };
  const authorize = new URL(url);
  const restore = githubAnswers(account);
  try {
    const callback = await handleAuthRequest(
      auth,
      new Request(
        `${origin}/api/auth/callback/github?code=test-code&state=${authorize.searchParams.get('state')}`,
        { headers: { cookie: cookieHeader(started) } },
      ),
    );
    return { authorize, callback };
  } finally {
    restore();
  }
};
