// Public, loopback-only values for the browser suite. Nothing here is a real
// account or secret.
export const fixture = {
  baseUrl: 'http://127.0.0.1:3185',
  port: 3185,
  sessionFile: 'test-results/browser-session.json',
  githubAccount: { id: 4_242_424, login: 'kontor-browser-test' },
  authSecret: 'public-loopback-browser-fixture-secret-at-least-32-characters',
  githubClientId: 'browser-fixture-client',
  githubClientSecret: 'browser-fixture-client-secret',
} as const;
