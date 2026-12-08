import { scanWcag22AaViolations } from '@davidvornholt/browser-testing/axe';
import type * as playwright from '@playwright/test';
import { test as base, expect } from '@playwright/test';

// Every page must load without an uncaught error and without a single script
// running from booking text: the synthetic archive carries a remittance that
// would call alert() if it ever became markup.
export const test = base.extend<{ readonly healthyPage: playwright.Page }>({
  healthyPage: async ({ page }, use) => {
    const errors: Array<string> = [];
    const dialogs: Array<string> = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('dialog', async (dialog) => {
      dialogs.push(dialog.message());
      await dialog.dismiss();
    });
    await use(page);
    expect(errors, 'The page must hydrate without uncaught errors').toEqual([]);
    expect(dialogs, 'No booking text may run as a script').toEqual([]);
  },
});

export const scan = async (page: playwright.Page) => {
  expect(await scanWcag22AaViolations(page)).toEqual([]);
};
