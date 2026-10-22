import { createApplication } from "../apps/api/dist/app.js";
import { migrateTestDatabase } from "./migrate-test-database.mjs";
import pg from "pg";
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("test db required");
const pool = new pg.Pool({ connectionString: databaseUrl });
await migrateTestDatabase(pool);
await pool.end();
process.env.BUILDING_ENABLED = "true";
const app = await createApplication({
  databaseUrl,
  origin: "http://127.0.0.1:5198",
  origins: ["http://127.0.0.1:5198"],
  adminOrigins: [],
  adminSubjects: [],
  production: false,
  devAuth: true,
  host: "127.0.0.1",
  port: 3112,
  websiteId: "",
  websiteSecret: "",
  h5Id: "",
  h5Secret: "",
  platformId: "",
});
await app.listen(3112, "127.0.0.1");
console.log("Exploration test API ready on 3112");
