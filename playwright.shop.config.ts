import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./e2e",
  testMatch: /shop\.spec\.ts$/,
  timeout: 120000,
  workers: 1,
  use: {
    channel: "chrome",
    baseURL: "http://127.0.0.1:5197",
    viewport: { width: 1440, height: 1000 },
  },
  webServer: [
    {
      command: "node --env-file-if-exists=.env scripts/shop-test-server.mjs",
      url: "http://127.0.0.1:3197/api/health",
      reuseExistingServer: false,
    },
    {
      command:
        "pnpm --filter @island/web exec vite build --config ../../../e2e/shop-vite.config.mjs && pnpm --filter @island/web exec vite preview --config ../../../e2e/shop-vite.config.mjs",
      url: "http://127.0.0.1:5197",
      reuseExistingServer: false,
    },
  ],
  reporter: [
    ["list"],
    ["json", { outputFile: ".local/shop-e2e-results.json" }],
  ],
});
