# syntax=docker/dockerfile:1

# Bun runs the CLI's TypeScript directly, so the image holds production
# dependencies and source, without a build step. The web page is the one
# part that is built: Next.js's standalone output, which carries the
# dependencies it traced, also runs under Bun. prod-1 runs the image as
# several users (the reader in the long-running app and web containers, the
# sync role in the sync and login containers, the owner for migrations), so
# every file stays root-owned and world-readable.

FROM docker.io/oven/bun:1.4.5-alpine AS prod-deps
WORKDIR /app

COPY package.json bun.lock ./
COPY apps/cli/package.json ./apps/cli/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/a11y-testing/package.json ./packages/a11y-testing/package.json
COPY packages/browser-testing/package.json ./packages/browser-testing/package.json
COPY packages/archive/package.json ./packages/archive/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY packages/typescript-config/package.json ./packages/typescript-config/package.json
RUN bun install --frozen-lockfile --production --filter @kontor/cli

FROM docker.io/oven/bun:1.4.5-alpine AS web-build
WORKDIR /app

ENV NEXT_TELEMETRY_DISABLED=1

COPY package.json bun.lock ./
COPY apps/cli/package.json ./apps/cli/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/a11y-testing/package.json ./packages/a11y-testing/package.json
COPY packages/browser-testing/package.json ./packages/browser-testing/package.json
COPY packages/archive/package.json ./packages/archive/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY packages/typescript-config/package.json ./packages/typescript-config/package.json
RUN bun install --frozen-lockfile --filter @kontor/web
COPY packages/typescript-config ./packages/typescript-config
COPY packages/archive ./packages/archive
COPY packages/db ./packages/db
COPY apps/web ./apps/web
RUN cd apps/web && bun run build \
  && cp -R .next/static .next/standalone/apps/web/.next/static

FROM docker.io/oven/bun:1.4.5-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/apps/cli/node_modules ./apps/cli/node_modules
COPY --from=prod-deps /app/packages/archive/node_modules ./packages/archive/node_modules
COPY --from=prod-deps /app/packages/db/node_modules ./packages/db/node_modules
COPY package.json ./package.json
COPY apps/cli/package.json ./apps/cli/package.json
COPY apps/cli/src ./apps/cli/src
COPY packages/archive/package.json ./packages/archive/package.json
COPY packages/archive/src ./packages/archive/src
COPY packages/db/package.json ./packages/db/package.json
COPY packages/db/src ./packages/db/src
COPY packages/db/drizzle ./packages/db/drizzle
COPY --from=web-build /app/apps/web/.next/standalone ./web

RUN printf '#!/bin/sh\nexec bun /app/apps/cli/src/app/cli.ts "$@"\n' >/usr/local/bin/kontor \
  && chmod 0755 /usr/local/bin/kontor \
  && printf '#!/bin/sh\nexec bun /app/web/apps/web/server.js "$@"\n' >/usr/local/bin/kontor-web \
  && chmod 0755 /usr/local/bin/kontor-web

USER bun

CMD ["kontor", "idle"]
