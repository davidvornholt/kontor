import { betterAuth } from 'better-auth';
import { APIError } from 'better-auth/api';
import { nextCookies } from 'better-auth/next-js';
import type { WebSettings } from '../settings';

// GitHub login for one account, without a database: the session lives in an
// encrypted cookie that only this page's secret opens, so the page writes
// nothing anywhere and reads the archive as kontor_reader alone. A session
// lasts twelve hours and is never extended; then the user signs in again.

const sessionSeconds = 43_200;

export const signInPath = '/sign-in';

type GitHubProfile = {
  readonly id: number | string;
  readonly login: string;
};

// Refuses every GitHub account but the configured one, by numeric ID, before
// a session exists. The ID also goes into the session, so a session issued
// before the setting changed stops counting.
export const allowOnlyAccount =
  (githubAccountId: string) => (profile: GitHubProfile) => {
    if (String(profile.id) !== githubAccountId) {
      throw new APIError('FORBIDDEN', {
        code: 'account_not_allowed',
        message: 'This GitHub account may not use Kontor.',
      });
    }
    return { name: profile.login, githubAccountId: String(profile.id) };
  };

export const createAuth = (settings: WebSettings) =>
  betterAuth({
    appName: 'Kontor',
    baseURL: settings.url,
    secret: settings.authSecret,
    telemetry: { enabled: false },
    socialProviders: {
      github: {
        clientId: settings.githubClientId,
        clientSecret: settings.githubClientSecret,
        mapProfileToUser: allowOnlyAccount(settings.githubAccountId),
      },
    },
    user: {
      additionalFields: {
        // Better Auth keeps an `input: false` field out of the user it
        // creates from the GitHub profile. Nothing else can set it: the page
        // serves none of Better Auth's endpoints that take user input.
        githubAccountId: { type: 'string', required: false, input: true },
      },
    },
    session: {
      expiresIn: sessionSeconds,
      disableSessionRefresh: true,
      cookieCache: {
        enabled: true,
        strategy: 'jwe',
        maxAge: sessionSeconds,
        refreshCache: false,
      },
    },
    account: {
      storeStateStrategy: 'cookie',
      storeAccountCookie: false,
    },
    onAPIError: { errorURL: signInPath },
    plugins: [nextCookies()],
  });

export type Auth = ReturnType<typeof createAuth>;

const callbackPath = '/api/auth/callback/github';
const forbidden = 403;

// The one Better Auth endpoint the page serves over HTTP: where GitHub sends
// the user back. Signing in and out run as server actions, and everything else
// Better Auth offers (updating the user, linking accounts) is not reachable.
// An account that may not sign in goes back to the sign-in page, told why.
export const handleAuthRequest = async (
  auth: Auth,
  request: Request,
): Promise<Response> => {
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.pathname !== callbackPath) {
    return new Response('Not found', { status: 404 });
  }
  const response = await auth.handler(request);
  if (response.status !== forbidden) {
    return response;
  }
  const signIn = new URL(signInPath, auth.options.baseURL);
  signIn.searchParams.set('error', 'account_not_allowed');
  return new Response(null, {
    status: 302,
    headers: { location: signIn.href, 'cache-control': 'no-store' },
  });
};

export type Session = {
  readonly name: string;
};

// The signed-in session in these request headers, or null. A session counts
// only for the configured GitHub account.
export const readSession = async (
  auth: Auth,
  githubAccountId: string,
  requestHeaders: Headers,
): Promise<Session | null> => {
  const session = await auth.api.getSession({ headers: requestHeaders });
  if (session?.user.githubAccountId !== githubAccountId) {
    return null;
  }
  return { name: session.user.name };
};
