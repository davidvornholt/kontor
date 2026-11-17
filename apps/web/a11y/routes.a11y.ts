import { syntheticAmazonOrder } from '@kontor/archive/testing';
import type * as playwright from '@playwright/test';
import { expect } from '@playwright/test';
import { scan, test } from './browser';

const routes = [
  ['/', 'Balances'],
  ['/bookings', 'Bookings'],
  ['/bookings?text=Musikladen', 'Bookings'],
  ['/bookings?direction=in', 'Bookings'],
  ['/bookings?text=nothing-matches-this', 'Bookings'],
  ['/bookings?amount=lots&from=2026-12-01&to=2026-01-01', 'Bookings'],
  ['/purchases', 'Purchases'],
  ['/purchases?days=30', 'Purchases'],
  ['/purchases?days=365', 'Purchases'],
] as const;

for (const [route, heading] of routes) {
  test(`accessible route ${route}`, async ({ healthyPage: page }) => {
    const response = await page.goto(route);
    expect(response?.ok()).toBe(true);
    await expect(
      page.getByRole('heading', { name: heading, exact: true }).first(),
    ).toBeVisible();
    await scan(page);
  });
}

test('an opened booking shows its details', async ({ healthyPage: page }) => {
  await page.goto('/bookings');
  await page.locator('summary').first().click();
  await expect(page.getByText('Value date').first()).toBeVisible();
  await scan(page);
});

test('purchases name the Amazon order to look up', async ({
  healthyPage: page,
}) => {
  await page.goto('/purchases');
  await expect(
    page.getByRole('heading', { name: syntheticAmazonOrder }),
  ).toBeVisible();
});

const signIn = async (page: playwright.Page, route: string) => {
  await page.context().clearCookies();
  await page.goto(route);
  await expect(
    page.getByRole('button', { name: 'Sign in with GitHub' }),
  ).toBeVisible();
};

test('accessible sign-in', async ({ healthyPage: page }) => {
  await signIn(page, '/sign-in');
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  await scan(page);
});

for (const [error, problem] of [
  ['account_not_allowed', 'That GitHub account may not use Kontor.'],
  ['access_denied', 'GitHub sign-in was cancelled.'],
  ['github_unavailable', 'GitHub sign-in did not finish.'],
] as const) {
  test(`accessible sign-in after ${error}`, async ({ healthyPage: page }) => {
    await signIn(page, `/sign-in?error=${error}`);
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      problem,
    );
    await scan(page);
  });
}
