import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./e2e",
  testMatch: /physics\.spec\.ts$/,
  workers: 1,
  timeout: 45000,
  outputDir: ".local/physics-test-results",
  reporter: [
    ["list"],
    ["json", { outputFile: ".local/physics-e2e-results.json" }],
  ],
  use: {
    channel: "chrome",
    baseURL: "http://127.0.0.1:5206",
    viewport: { width: 1280, height: 800 },
    trace: "retain-on-failure",
  },
  webServer: {
    command:
      "pnpm --filter @island/web exec vite preview --host 127.0.0.1 --port 5206 --strictPort",
    url: "http://127.0.0.1:5206",
    reuseExistingServer: false,
  },
});
