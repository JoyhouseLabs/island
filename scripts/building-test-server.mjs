import { createApplication } from "../apps/api/dist/app.js";
import { readFile, readdir } from "node:fs/promises";
import pg from "pg";
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("test db required");
const pool = new pg.Pool({ connectionString: databaseUrl });
for (const f of (await readdir("packages/database/migrations"))
  .filter((f) => f.endsWith(".sql"))
  .sort())
  await pool.query(await readFile("packages/database/migrations/" + f, "utf8"));
await pool.end();
process.env.BUILDING_ENABLED = "true";
const app = await createApplication({
  databaseUrl,
  origin: "http://127.0.0.1:5193",
  origins: ["http://127.0.0.1:5193"],
  adminOrigins: [],
  adminSubjects: [],
  production: false,
  devAuth: true,
  host: "127.0.0.1",
  port: 3107,
  websiteId: "",
  websiteSecret: "",
  h5Id: "",
  h5Secret: "",
  platformId: "",
});
await app.listen(3107, "127.0.0.1");
console.log("Building test API ready on 3107");
