import 'server-only';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { webSettings } from '../settings';
import { readSession, type Session, signInPath } from './auth';
import { serverAuth } from './server';

export const sessionFor = (requestHeaders: Headers): Promise<Session | null> =>
  readSession(serverAuth(), webSettings().githubAccountId, requestHeaders);

// For a page that shows archive data: the session, or off to sign in. Call
// it before any read, inside the page's Suspense boundary.
export const requireSession = async (): Promise<Session> => {
  const session = await sessionFor(await headers());
  if (session === null) {
    redirect(signInPath);
  }
  return session;
};
