import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 120_000,
  retries: 0,
  workers: 1,
  use: {
    channel: "chrome",
    baseURL: "http://127.0.0.1:5178",
    viewport: { width: 1280, height: 800 },
  },
  webServer: [
    {
      command: "pnpm --filter @island/api start",
      url: "http://127.0.0.1:3001/api/health",
      reuseExistingServer: true,
      env: { DEV_AUTH_ENABLED: "true" },
    },
    {
      command: "pnpm --filter @island/web dev",
      url: "http://127.0.0.1:5178",
      reuseExistingServer: true,
    },
  ],
  projects: [{ name: "chromium", use: { channel: "chrome" } }],
});
