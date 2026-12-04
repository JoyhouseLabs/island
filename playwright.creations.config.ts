import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./e2e",
  testMatch: /(?:creations|island-experience|bird-riding)\.spec\.ts$/,
  timeout: 120000,
  workers: 1,
  use: {
    channel: "chrome",
    actionTimeout: 15000,
    navigationTimeout: 20000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    baseURL: "http://127.0.0.1:5196",
    viewport: { width: 1440, height: 1000 },
  },
  webServer: [
    {
      command: "node --env-file-if-exists=.env scripts/creations-test-server.mjs",
      env: { STUDY_ENABLED: "true", LEARNING_ENABLED: "true", BIRDS_ENABLED: "true" },
      url: "http://127.0.0.1:3196/api/health",
      reuseExistingServer: false,
    },
    {
      command:
        "pnpm --filter @island/web exec vite build --config ../../../e2e/creations-vite.config.mjs && pnpm --filter @island/web exec vite preview --config ../../../e2e/creations-vite.config.mjs",
      url: "http://127.0.0.1:5196",
      reuseExistingServer: false,
    },
  ],
  reporter: [
    ["list"],
    ["json", { outputFile: ".local/creations-e2e-results.json" }],
  ],
});
