import { defineConfig } from "@playwright/test";
// The email sign-up suite: its own API on the *_test database, with a mail
// sink, and the client served by Vite. See scripts/email-login-test-server.mjs.
export default defineConfig({
  testDir: "./e2e",
  testMatch: /email-login\.spec\.ts$/,
  timeout: 90000,
  workers: 1,
  use: {
    channel: "chrome",
    baseURL: "http://127.0.0.1:5200",
    viewport: { width: 1360, height: 900 },
  },
  webServer: [
    {
      command:
        "node --env-file-if-exists=.env scripts/email-login-test-server.mjs",
      url: "http://127.0.0.1:3113/api/health",
      reuseExistingServer: false,
    },
    {
      command:
        "pnpm --filter @island/web exec vite --config ../../../e2e/email-login-vite.config.mjs",
      url: "http://127.0.0.1:5200",
      reuseExistingServer: false,
    },
  ],
  reporter: [["list"]],
});
