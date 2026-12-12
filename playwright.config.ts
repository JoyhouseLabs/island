import { defineConfig } from "@playwright/test";
import building from "./playwright.building.config";
// Every browser suite uses the isolated, explicitly named *_test database.
export default defineConfig({
  ...building,
  testIgnore: /(learning|email-login|bird-riding|guided-reading)\.spec\.ts$/,
  testMatch: /.*\.spec\.[jt]s$/,
  use: { ...building.use, viewport: { width: 1280, height: 800 } },
});
