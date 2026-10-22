import { defineConfig } from "@playwright/test";
import wilderness from "./playwright.wilderness.config";
// Activity/navigation tests run against the built client, without HMR reloads.
export default defineConfig({
  ...wilderness,
  testMatch: /(?:scene-menu|dinosaur|wilderness)\.spec\.ts$/,
  outputDir: ".local/menu-test-results",
  reporter: [["list"], ["json", { outputFile: ".local/menu-e2e-results.json" }]],
});
