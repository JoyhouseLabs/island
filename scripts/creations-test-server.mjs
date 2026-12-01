import { createApplication } from "../apps/api/dist/app.js";
import { migrateTestDatabase } from "./migrate-test-database.mjs";
import pg from "pg";
import { execFileSync } from "node:child_process";
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("test db required");
const pool = new pg.Pool({ connectionString: databaseUrl });
await migrateTestDatabase(pool);
await pool.end();
if (process.env.STUDY_ENABLED === "true") {
  execFileSync(process.execPath, ["scripts/publish-starter-study.mjs"], {
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: "inherit",
  });
}
const port=Number(process.env.CREATION_TEST_API_PORT ?? 3196);
const origin = process.env.CREATION_TEST_ORIGIN ?? "http://127.0.0.1:5196";
const app = await createApplication({
  databaseUrl,
  origin,
  origins: [origin],
  adminOrigins: [],
  adminSubjects: [],
  production: false,
  devAuth: true,
  host: "127.0.0.1",
  port,
  websiteId: "",
  websiteSecret: "",
  h5Id: "",
  h5Secret: "",
  platformId: "",
  wechatPay: null,
});
await app.listen(port, "127.0.0.1");
