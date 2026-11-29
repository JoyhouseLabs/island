import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["packages/**/*.test.ts", "open/packages/**/*.test.ts", "open/apps/web/src/animals/*.test.ts", "open/apps/web/src/presence/*.test.ts", "open/apps/web/src/progress/*.test.ts", "open/apps/web/src/starlight/*.test.ts", "open/apps/web/src/stories/*.test.ts", "open/apps/web/src/study/*.test.ts"] } });
