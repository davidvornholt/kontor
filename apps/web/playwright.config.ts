import { createBrowserTestConfig } from '@davidvornholt/browser-testing/playwright-config';
import { fixture } from './browser/fixture';

const config = createBrowserTestConfig({
  baseUrl: fixture.baseUrl,
  webServerCommand: 'bun browser/serve.ts',
});

export default {
  ...config,
  use: { ...config.use, storageState: fixture.sessionFile },
  webServer: { ...config.webServer, url: `${fixture.baseUrl}/api/healthz` },
};
