# The tests' simulated bank as a server. The published Kontor image leaves it
# out.
FROM docker.io/oven/bun:1.5.0-alpine
WORKDIR /app
COPY . .
RUN bun install --frozen-lockfile --production --filter @kontor/cli
USER bun
CMD ["bun", "apps/cli/src/testing/bank-simulator/serve.ts"]
