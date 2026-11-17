import process from 'node:process';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

// Next.js renders the inline scripts that carry each page's data without a
// nonce once Cache Components prerenders the shell, so scripts are limited
// to this origin and its inline scripts. React escapes every booking text it
// renders, which is what keeps a hostile remittance from becoming markup.
// Sign-in leaves for GitHub through a form, so forms may go there too.
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self' https://github.com",
  "frame-ancestors 'none'",
].join('; ');

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  reactCompiler: true,
  output: 'standalone',
  outputFileTracingRoot: fileURLToPath(new URL('../..', import.meta.url)),
  poweredByHeader: false,
  transpilePackages: ['@kontor/archive', '@kontor/db'],
  headers: () =>
    Promise.resolve([
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: contentSecurityPolicy },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()',
          },
        ],
      },
      {
        // Bank data must not stay in any cache; the build's hashed assets may.
        source: '/((?!_next/static).*)',
        headers: [{ key: 'Cache-Control', value: 'private, no-store' }],
      },
    ]),
};

export default nextConfig;
