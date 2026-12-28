import { type NextRequest, NextResponse } from 'next/server';
import { readSession, signInPath } from './shared/auth/auth';
import { serverAuth } from './shared/auth/server';
import { webSettings } from './shared/settings';

// Turns away every request without the user's session before any page renders.
// Each page checks the session again before it reads the archive.

const publicPaths = new Set([signInPath, '/api/healthz']);

const isPublic = (pathname: string): boolean =>
  publicPaths.has(pathname) || pathname.startsWith('/api/auth/');

export const proxy = async (request: NextRequest): Promise<NextResponse> => {
  if (isPublic(request.nextUrl.pathname)) {
    return NextResponse.next();
  }
  const settings = webSettings();
  const session = await readSession(
    serverAuth(),
    settings.githubAccountId,
    request.headers,
  );
  if (session !== null) {
    return NextResponse.next();
  }
  if (request.nextUrl.pathname.startsWith('/api/')) {
    return NextResponse.json(
      { error: 'Sign in first.' },
      { status: 401, headers: { 'cache-control': 'no-store' } },
    );
  }
  return NextResponse.redirect(new URL(signInPath, settings.url));
};

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
