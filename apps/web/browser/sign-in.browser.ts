import {
  syntheticCurrentAccount,
  syntheticHolder,
} from '@kontor/archive/testing';
import { test as base, expect } from '@playwright/test';
import { scan, test } from './pages';

// Without a session, nothing answers with archive data: pages send the
// browser to sign in, and the sign-in page explains each way a GitHub
// sign-in can fail.

test.use({ storageState: { cookies: [], origins: [] } });

test('the sign-in page explains each failed GitHub sign-in', async ({
  healthyPage: page,
}) => {
  await page.goto('/sign-in');
  await expect(
    page.getByRole('button', { name: 'Sign in with GitHub' }),
  ).toBeVisible();
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  await scan(page);

  for (const [error, problem] of [
    ['account_not_allowed', 'That GitHub account may not use Kontor.'],
    ['access_denied', 'GitHub sign-in was cancelled.'],
    ['github_unavailable', 'GitHub sign-in did not finish.'],
  ] as const) {
    await page.goto(`/sign-in?error=${error}`);
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      problem,
    );
    await scan(page);
  }
});

base(
  'without a valid session, pages send the browser to sign in and the page API refuses',
  async ({ request }) => {
    for (const route of ['/', '/bookings?text=Rechnung', '/purchases']) {
      const response = await request.get(route, { maxRedirects: 0 });
      expect(response.status(), route).toBe(307);
      expect(response.headers().location, route).toBe('/sign-in');
      const body = await response.text();
      expect(body, route).not.toContain(syntheticHolder);
      expect(body, route).not.toContain(syntheticCurrentAccount);
    }

    const api = await request.get('/api/anything', { maxRedirects: 0 });
    expect(api.status()).toBe(401);

    const forged = await request.get('/', {
      maxRedirects: 0,
      headers: { cookie: 'better-auth.session_token=forged.value' },
    });
    expect(forged.status()).toBe(307);
  },
);
