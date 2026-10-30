import { Duration, Effect } from 'effect';
import type { LoginOptions } from '../features/sync/login';

// Login options for tests: no terminal, fast polling, and what Kontor said
// kept for assertions.
export const testLogin = (
  overrides: Partial<LoginOptions> = {},
): { readonly options: LoginOptions; readonly said: Array<string> } => {
  const said: Array<string> = [];
  return {
    said,
    options: {
      historyFrom: undefined,
      tanMedia: undefined,
      retryAfterRejection: false,
      fresh: false,
      say: (line) =>
        Effect.sync(() => {
          said.push(line);
        }),
      minPollInterval: Duration.millis(1),
      approvalTimeout: Duration.seconds(10),
      ...overrides,
    },
  };
};
