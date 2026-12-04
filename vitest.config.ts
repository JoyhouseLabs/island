import { defineConfig } from "vitest/config";
// The client's tests are the same set its own CI runs (open/vitest.config.ts):
// every test under its source. Keep the two in step. `scripts/` holds the
// tests of this repository's own command-line tools.
export default defineConfig({ test: { include: ["packages/**/*.test.ts", "scripts/**/*.test.ts", "open/packages/**/*.test.ts", "open/apps/web/src/**/*.test.ts"] } });
