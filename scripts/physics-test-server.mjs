import { createApplication } from "../apps/api/dist/app.js";
import { migrateTestDatabase } from "./migrate-test-database.mjs";
import pg from "pg";
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("test db required");
const pool = new pg.Pool({ connectionString: databaseUrl });
await migrateTestDatabase(pool);
await pool.end();
const port = Number(process.env.PHYSICS_TEST_API_PORT ?? 3207);
const origin = process.env.PHYSICS_TEST_ORIGIN ?? "http://127.0.0.1:5207";
process.env.LEARNING_ENABLED = "true";
process.env.KNOWLEDGE_CARDS_ENABLED = "true";
process.env.SPEAKING_ENTITIES_ENABLED = "true";
const app = await createApplication({
  databaseUrl,
  origin,
  origins: [origin],
  adminOrigins: [],
  adminSubjects: [],
  production: false,
  devAuth: true,
  physicsEnabled: true,
  physicsMaxRooms: 8,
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
