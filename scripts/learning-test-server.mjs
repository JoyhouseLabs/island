import { createApplication } from "../apps/api/dist/app.js";
import { migrateTestDatabase } from "./migrate-test-database.mjs";
import pg from "pg";
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("explicit *_test database required");
const pool = new pg.Pool({ connectionString: databaseUrl });
await migrateTestDatabase(pool);
await pool.end();
process.env.LEARNING_ENABLED = "true";
const app = await createApplication({
  databaseUrl,
  origin: "http://127.0.0.1:5196",
  origins: ["http://127.0.0.1:5196", "http://127.0.0.1:5197"],
  adminOrigins: ["http://127.0.0.1:5197"],
  adminSubjects: ["learning_test_admin"],
  production: false,
  devAuth: true,
  host: "127.0.0.1",
  port: 3110,
  websiteId: "",
  websiteSecret: "",
  h5Id: "",
  h5Secret: "",
  platformId: "",
});
await app.listen(3110, "127.0.0.1");
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    void app.close().then(() => process.exit(0));
  });
