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
  use: { ...building.use, viewport: { width: 1280, height: 800 } },
  webServer: [
    building.webServer![0],
    {
      command:
        "pnpm --filter @island/web exec vite preview --config ../../../e2e/building-vite.config.mjs --host 127.0.0.1 --port 5193 --strictPort",
      url: "http://127.0.0.1:5193",
      reuseExistingServer: false,
    },
  ],
});
