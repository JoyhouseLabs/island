import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./e2e",
  testMatch: /learning\.spec\.ts$/,
  timeout: 90000,
  workers: 1,
  use: {
    channel: "chrome",
    // A failing test keeps its trace: what the page showed, step by step.
    trace: "retain-on-failure",
    baseURL: "http://127.0.0.1:5196",
    viewport: { width: 1440, height: 1000 },
  },
  webServer: [
    {
      command:
        "node --env-file-if-exists=.env scripts/learning-test-server.mjs",
      url: "http://127.0.0.1:3110/api/health",
      reuseExistingServer: false,
    },
    {
      command:
        "pnpm --filter @island/web exec vite --config ../../../e2e/learning-vite.config.mjs",
      url: "http://127.0.0.1:5196",
      reuseExistingServer: false,
    },
    {
      command:
        "pnpm --filter @island/admin exec vite --config ../../e2e/learning-admin-vite.config.mjs",
      url: "http://127.0.0.1:5197",
      reuseExistingServer: false,
    },
  ],
  reporter: [
    ["list"],
    ["json", { outputFile: ".local/learning-e2e-results.json" }],
  ],
});
