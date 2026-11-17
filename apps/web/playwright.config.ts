import { createA11yPlaywrightConfig } from '@davidvornholt/a11y-testing/playwright-config';
import { fixture } from './a11y/fixture';

const config = createA11yPlaywrightConfig({
  baseUrl: fixture.baseUrl,
  webServerCommand: 'bun a11y/server.ts',
});

export default {
  ...config,
  use: { ...config.use, storageState: fixture.sessionFile },
  webServer: {
    ...config.webServer,
    url: `${fixture.baseUrl}/api/healthz`,
    gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 10_000 },
  },
};
