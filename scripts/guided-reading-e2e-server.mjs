// Test-only services. No real voice engine credentials are loaded into Config.
import { createApplication } from "../apps/api/dist/app.js";
import { migrateTestDatabase } from "./migrate-test-database.mjs";
import { createServer } from "../open/apps/web/node_modules/vite/dist/node/index.js";
import pg from "pg";
import { adminProxy } from "../apps/admin/dev-proxy.ts";
const url = process.env.TEST_DATABASE_URL;
if (!url || !new URL(url).pathname.endsWith("_test"))
  throw Error("Explicit *_test database required");
const pool = new pg.Pool({ connectionString: url });
try {
  await migrateTestDatabase(pool);
} finally {
  await pool.end();
}
const game = "http://127.0.0.1:5206",
  admin = "http://127.0.0.1:5207";
const app = await createApplication({
  databaseUrl: url,
  origin: game,
  origins: [game, admin],
  adminOrigins: [admin],
  adminSubjects: ["guided_flow_editor"],
  production: false,
  devAuth: true,
  guidedVoice: null,
});
await app.listen(3206, "127.0.0.1");
const servers = [];
for (const [root, port] of [
  ["open/apps/web", 5206],
  ["apps/admin", 5207],
]) {
  const server = await createServer({
    root,
    configFile: root + "/vite.config.ts",
    server: {
      host: "127.0.0.1",
      port,
      strictPort: true,
      proxy: {
        "/api":
          root === "apps/admin"
            ? adminProxy("http://127.0.0.1:3206")
            : "http://127.0.0.1:3206",
      },
    },
  });
  await server.listen();
  servers.push(server);
}
for (const sig of ["SIGINT", "SIGTERM"])
  process.once(sig, async () => {
    await Promise.all(servers.map((s) => s.close()));
    await app.close();
    process.exit(0);
  });
