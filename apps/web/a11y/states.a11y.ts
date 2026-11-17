import {
  syntheticCurrentAccount,
  syntheticHolder,
  syntheticHostileRemittance,
} from '@kontor/archive/testing';
import { test as base, expect } from '@playwright/test';
import { scan, test } from './browser';
import { fixture } from './fixture';

const searchedForMusikladen = /text=Musikladen/u;

test('booking text stays text', async ({ healthyPage: page }) => {
  await page.goto('/bookings?text=Rechnung%2042');
  await expect(
    page.getByText(syntheticHostileRemittance).first(),
  ).toBeVisible();
  expect(await page.locator('main script').count()).toBe(0);
});

test('searching narrows the bookings and keeps the form filled', async ({
  healthyPage: page,
}) => {
  await page.goto('/bookings');
  await page.getByLabel('Words in the booking').fill('Musikladen');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page).toHaveURL(searchedForMusikladen);
  await expect(page.getByLabel('Words in the booking')).toHaveValue(
    'Musikladen',
  );
  await expect(page.getByText('Musikladen').first()).toBeVisible();
  await scan(page);
});

test('a search it cannot read says why', async ({ healthyPage: page }) => {
  await page.goto('/bookings?amount=lots');
  await expect(page.getByRole('main').getByRole('alert')).toContainText(
    'Amount must be a sum like 34.99 or -34.99.',
  );
});

test('signing out ends the session', async ({ healthyPage: page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(`${fixture.baseUrl}/sign-in`);
  await page.goto('/');
  await expect(page).toHaveURL(`${fixture.baseUrl}/sign-in`);
});

// Without a session, nothing answers with archive data: pages send the
// browser to sign in and requests to the page's API are refused.
base.describe('without a session', () => {
  base.use({ storageState: { cookies: [], origins: [] } });

  for (const route of ['/', '/bookings?text=Rechnung', '/purchases']) {
    base(`${route} sends the browser to sign in`, async ({ request }) => {
      const response = await request.get(route, { maxRedirects: 0 });
      expect(response.status()).toBe(307);
      expect(response.headers().location).toBe('/sign-in');
      const body = await response.text();
      expect(body).not.toContain(syntheticHolder);
      expect(body).not.toContain(syntheticCurrentAccount);
    });
  }

  base('the page API refuses', async ({ request }) => {
    const response = await request.get('/api/anything', { maxRedirects: 0 });
    expect(response.status()).toBe(401);
  });

  base('a forged session cookie is refused', async ({ request }) => {
    const response = await request.get('/', {
      maxRedirects: 0,
      headers: { cookie: 'better-auth.session_token=forged.value' },
    });
    expect(response.status()).toBe(307);
  });
});
