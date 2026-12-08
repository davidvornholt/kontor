import {
  syntheticAmazonOrder,
  syntheticHostileRemittance,
} from '@kontor/archive/testing';
import { expect } from '@playwright/test';
import { fixture } from './fixture';
import { scan, test } from './pages';

// The signed-in archive on the synthetic data: balances, the bookings search
// and the purchases page, with a scan at every state a journey reaches.

const searchedForMusikladen = /text=Musikladen/u;
const searchedForMoneyIn = /direction=in/u;

test('the balances page shows the archive, and signing out ends the session', async ({
  healthyPage: page,
}) => {
  const response = await page.goto('/');
  expect(response?.ok()).toBe(true);
  await expect(
    page.getByRole('heading', { name: 'Balances', exact: true }).first(),
  ).toBeVisible();
  await scan(page);

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(`${fixture.baseUrl}/sign-in`);
  await page.goto('/');
  await expect(page).toHaveURL(`${fixture.baseUrl}/sign-in`);
});

test('searching the bookings narrows them, keeps the form filled, and explains a search it cannot read', async ({
  healthyPage: page,
}) => {
  const words = page.getByLabel('Words in the booking');
  const response = await page.goto('/bookings');
  expect(response?.ok()).toBe(true);
  await expect(
    page.getByRole('heading', { name: 'Bookings', exact: true }).first(),
  ).toBeVisible();
  await scan(page);

  await page.locator('summary').first().click();
  await expect(page.getByText('Value date').first()).toBeVisible();
  await scan(page);

  await words.fill('Musikladen');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page).toHaveURL(searchedForMusikladen);
  await expect(words).toHaveValue('Musikladen');
  await expect(page.getByText('Musikladen').first()).toBeVisible();
  await scan(page);

  await words.fill('');
  await page.getByLabel('Direction').selectOption('in');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page).toHaveURL(searchedForMoneyIn);
  await expect(page.getByText('Beispiel Werke AG').first()).toBeVisible();
  await expect(page.getByText('Biomarkt am Platz')).toHaveCount(0);
  await scan(page);

  await page.goto('/bookings?text=nothing-matches-this');
  await expect(page.getByText('Musikladen')).toHaveCount(0);
  await scan(page);

  // The healthy page fails the test if this remittance's markup ever runs.
  await page.goto('/bookings?text=Rechnung%2042');
  await expect(
    page.getByText(syntheticHostileRemittance).first(),
  ).toBeVisible();
  expect(await page.locator('main script').count()).toBe(0);

  await page.goto('/bookings?amount=lots&from=2026-12-01&to=2026-01-01');
  await expect(page.getByRole('main').getByRole('alert')).toContainText(
    'Amount must be a sum like 34.99 or -34.99.',
  );
  await scan(page);
});

test('the purchases name the Amazon order to look up in every period', async ({
  healthyPage: page,
}) => {
  const order = page.getByRole('heading', { name: syntheticAmazonOrder });
  const response = await page.goto('/purchases');
  expect(response?.ok()).toBe(true);
  await expect(
    page.getByRole('heading', { name: 'Purchases', exact: true }).first(),
  ).toBeVisible();
  await expect(order).toBeVisible();
  await scan(page);

  for (const period of ['30 days', 'A year']) {
    await page
      .getByRole('navigation', { name: 'Period' })
      .getByRole('link', { name: period })
      .click();
    await expect(
      page
        .getByRole('navigation', { name: 'Period' })
        .getByRole('link', { name: period }),
    ).toHaveAttribute('aria-current', 'page');
    await expect(order).toBeVisible();
    await scan(page);
  }
});
