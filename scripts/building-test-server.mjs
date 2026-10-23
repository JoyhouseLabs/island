import { createApplication } from "../apps/api/dist/app.js";
import { migrateTestDatabase } from "./migrate-test-database.mjs";
import pg from "pg";
const databaseUrl = process.env.TEST_DATABASE_URL;
const port = Number(process.env.BUILDING_TEST_API_PORT || 3107);
const origin = process.env.BUILDING_TEST_ORIGIN || "http://127.0.0.1:5193";
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("test db required");
const pool = new pg.Pool({ connectionString: databaseUrl });
await migrateTestDatabase(pool);
await pool.end();
process.env.BUILDING_ENABLED = "true";
// The shared browser suite also exercises learning and training.
process.env.LEARNING_ENABLED = "true";
process.env.ADAPTIVE_LEARNING_ENABLED = "true";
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
});
await app.listen(port, "127.0.0.1");
console.log(`Building test API ready on ${port}`);
