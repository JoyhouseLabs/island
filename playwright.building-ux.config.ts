import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./e2e",
  testMatch: /building(-(ux|placement|visitor|homestead))?\.spec\.js$/,
  timeout: 120000,
  workers: 1,
  use: {
    channel: "chrome",
    baseURL: "http://127.0.0.1:5199",
    screenshot: "only-on-failure",
    actionTimeout: 15000,
  },
  webServer: [
    {
      command:
        "node --env-file-if-exists=.env scripts/building-test-server.mjs",
      env: {
        BIRDS_ENABLED: "true",
        BUILDING_TEST_API_PORT: "3134",
        BUILDING_TEST_ORIGIN: "http://127.0.0.1:5199",
      },
      url: "http://127.0.0.1:3134/api/health",
      reuseExistingServer: false,
    },
    {
      command:
        "pnpm --filter @island/web exec vite --config ../../../e2e/building-ux-vite.config.mjs",
      url: "http://127.0.0.1:5199",
      reuseExistingServer: false,
    },
  ],
  reporter: [["list"]],
});
