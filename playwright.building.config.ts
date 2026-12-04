import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./e2e",
  testMatch: /building.*\.spec\.js$/,
  timeout: 120000,
  workers: 1,
  use: {
    channel: "chrome",
    baseURL: "http://127.0.0.1:5193",
    // A failing test keeps its trace: what the page showed, step by step.
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command:
        "node --env-file-if-exists=.env scripts/building-test-server.mjs",
      url: "http://127.0.0.1:3107/api/health",
      reuseExistingServer: true,
    },
    {
      command:
        "pnpm --filter @island/web exec vite --config ../../../e2e/building-vite.config.mjs",
      url: "http://127.0.0.1:5193",
      reuseExistingServer: true,
    },
  ],
  reporter: [
    ["list"],
    ["json", { outputFile: ".local/building-e2e-results.json" }],
  ],
});
