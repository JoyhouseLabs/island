import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./e2e",
  testMatch: /training\.spec\.ts$/,
  timeout: 90000,
  workers: 1,
  use: {
    channel: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? undefined : "chrome",
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE },
    baseURL: "http://127.0.0.1:5202",
    viewport: { width: 1440, height: 1000 },
  },
  webServer: [
    {
      command:
        "node --env-file-if-exists=.env scripts/training-test-server.mjs",
      url: "http://127.0.0.1:3122/api/health",
      reuseExistingServer: false,
    },
    {
      command:
        "pnpm --filter @island/web exec vite --config ../../../e2e/training-vite.config.mjs",
      url: "http://127.0.0.1:5202",
      reuseExistingServer: false,
    },
  ],
  reporter: [
    ["list"],
    ["json", { outputFile: ".local/training-e2e-results.json" }],
  ],
});
