import { defineConfig } from "@playwright/test";
import building from "./playwright.building.config";
// Test built assets so concurrent development/HMR cannot reset a walking journey.
// Run pnpm build before this suite.
export default defineConfig({
  ...building,
  testMatch: /wilderness\.spec\.ts$/,
  outputDir: ".local/wilderness-test-results",
  reporter: [
    ["list"],
    ["json", { outputFile: ".local/wilderness-e2e-results.json" }],
  ],
  use: {
    ...building.use,
    baseURL: "http://127.0.0.1:5198",
    viewport: { width: 1280, height: 800 },
  },
  webServer: [
    {
      command:
        "node --env-file-if-exists=.env scripts/exploration-test-server.mjs",
      url: "http://127.0.0.1:3112/api/health",
      reuseExistingServer: false,
    },
    {
      command:
        "pnpm --filter @island/web exec vite preview --config ../../../e2e/wilderness-vite.config.mjs --host 127.0.0.1 --port 5198 --strictPort",
      url: "http://127.0.0.1:5198",
      reuseExistingServer: false,
    },
  ],
});
