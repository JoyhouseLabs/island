import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./e2e",
  testMatch: "guided-reading.spec.ts",
  workers: 1,
  timeout: 90000,
  expect: { timeout: 12000 },
  reporter: "list",
  use: {
    actionTimeout: 12000,
    baseURL: "http://127.0.0.1:5206",
    viewport: { width: 390, height: 844 },
    channel: "chrome",
    trace: "off",
  },
  webServer: {
    command:
      "node --experimental-strip-types --env-file-if-exists=.env scripts/guided-reading-e2e-server.mjs",
    url: "http://127.0.0.1:5207",
    reuseExistingServer: false,
    timeout: 60000,
  },
});
