// The API for the email sign-up browser check: the *_test database, email
// sign-up on, and a mail sink on this machine that takes the mail and keeps
// it. So "忘记密码" and the hint about an unconfirmed address are on exactly
// as on a server that has a mail server, without anything being delivered.
import { createApplication } from "../apps/api/dist/app.js";
import { migrateTestDatabase } from "./migrate-test-database.mjs";
import { startMailSink } from "./mail-sink.mjs";
import pg from "pg";
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("explicit *_test database required");
const pool = new pg.Pool({ connectionString: databaseUrl });
await migrateTestDatabase(pool);
await pool.end();
const sink = await startMailSink();
process.env.LEARNING_ENABLED = "true";
const app = await createApplication({
  databaseUrl,
  origin: "http://127.0.0.1:5200",
  origins: ["http://127.0.0.1:5200"],
  adminOrigins: [],
  adminSubjects: [],
  production: false,
  devAuth: false,
  emailAuth: {
    smtp: {
      host: "127.0.0.1",
      port: sink.port,
      secure: false,
      requireTLS: false,
      auth: undefined,
    },
    from: "心灵家园 <no-reply@island.test>",
  },
  host: "127.0.0.1",
  port: 3113,
  websiteId: "",
  websiteSecret: "",
  h5Id: "",
  h5Secret: "",
  platformId: "",
});
await app.listen(3113, "127.0.0.1");
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    void app.close().then(() => sink.close()).then(() => process.exit(0));
  });
