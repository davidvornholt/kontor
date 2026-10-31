import process from 'node:process';
import { defineConfig } from 'drizzle-kit';

// Migrations also run in the deploy container, where only DATABASE_URL is
// set. The db:* scripts load .env.local via `bun --env-file`.
const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl === '') {
  throw new Error('DATABASE_URL is not set.');
}

export default defineConfig({
  out: './drizzle',
  schema: './src/schema.ts',
  dialect: 'postgresql',
  dbCredentials: {
    url: databaseUrl,
  },
});
