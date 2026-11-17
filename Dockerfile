# syntax=docker/dockerfile:1

# Bun runs the CLI's TypeScript directly, so the image holds production
# dependencies and source, without a build step. prod-1 runs it as several
# users (the reader in the long-running app container, the sync role in the
# sync and login containers, the owner for migrations), so every file stays
# root-owned and world-readable.

FROM docker.io/oven/bun:1.4.3-alpine AS prod-deps
WORKDIR /app

COPY package.json bun.lock ./
COPY patches ./patches
COPY apps/cli/package.json ./apps/cli/package.json
COPY packages/a11y-testing/package.json ./packages/a11y-testing/package.json
COPY packages/archive/package.json ./packages/archive/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY packages/typescript-config/package.json ./packages/typescript-config/package.json
RUN bun install --frozen-lockfile --production

FROM docker.io/oven/bun:1.4.3-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/apps/cli/node_modules ./apps/cli/node_modules
COPY --from=prod-deps /app/packages/db/node_modules ./packages/db/node_modules
COPY package.json ./package.json
COPY apps/cli/package.json ./apps/cli/package.json
COPY apps/cli/src ./apps/cli/src
COPY packages/archive/package.json ./packages/archive/package.json
COPY packages/archive/src ./packages/archive/src
COPY packages/db/package.json ./packages/db/package.json
COPY packages/db/src ./packages/db/src
COPY packages/db/drizzle ./packages/db/drizzle

RUN printf '#!/bin/sh\nexec bun /app/apps/cli/src/app/cli.ts "$@"\n' >/usr/local/bin/kontor \
  && chmod 0755 /usr/local/bin/kontor

USER bun

CMD ["kontor", "idle"]
