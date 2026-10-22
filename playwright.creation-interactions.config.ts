import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./e2e",
  testMatch: /creation-interactions\.spec\.ts$/,
  timeout: 120000,
  workers: 1,
  use: {
    channel: "chrome",
    baseURL: "http://127.0.0.1:5195",
    viewport: { width: 1440, height: 1000 },
    actionTimeout: 15000,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command:
        "node --env-file-if-exists=.env scripts/creations-test-server.mjs",
      env: {
        CREATION_TEST_API_PORT: "3195",
        CREATION_TEST_ORIGIN: "http://127.0.0.1:5195",
      },
      url: "http://127.0.0.1:3195/api/health",
      reuseExistingServer: false,
    },
    {
      command:
        "pnpm --filter @island/web exec vite --config ../../../e2e/creation-interactions-vite.config.mjs",
      url: "http://127.0.0.1:5195",
      reuseExistingServer: false,
    },
  ],
  reporter: [["list"]],
});
