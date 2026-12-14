// Only dispose of random names that we successfully created ourselves.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

export async function withLocalDatabases(run) {
  const pg = createRequire(
    new URL("../apps/api/package.json", import.meta.url),
  )("pg");
  const root = new URL(process.env.TEST_DATABASE_URL || "about:blank");
  assert(
    ["postgres:", "postgresql:"].includes(root.protocol) &&
      ["localhost", "127.0.0.1"].includes(root.hostname) &&
      /^\/[a-zA-Z0-9_-]+_test$/.test(root.pathname) &&
      !root.search &&
      !root.hash,
    "Use a loopback PostgreSQL TEST_DATABASE_URL ending in _test, without query parameters.",
  );
  const admin = new pg.Client({ connectionString: root.href });
  const names = [];
  async function create(migrate = true) {
    const name = "island_local_" + randomUUID().replaceAll("-", "") + "_test";
    await admin.query("CREATE DATABASE " + name);
    names.push(name);
    const databaseUrl = new URL("/" + name, root).href;
    if (!migrate) return databaseUrl;
    // These databases are brand new. Exercise the same ledger as a fresh
    // installation, without using the caller's .env or persistent test schema.
    await promisify(execFile)(process.execPath, ["scripts/migrate.mjs"], {
      cwd: new URL("../", import.meta.url),
      env: { DATABASE_URL: databaseUrl },
    });
    return databaseUrl;
  }
  await admin.connect();
  try {
    const first = await create(),
      second = await create();
    assert.notEqual(first, second);
    await run(first, second, () => create(false));
  } finally {
    try {
      for (const name of names) await admin.query("DROP DATABASE " + name);
      console.log("Disposed of " + names.length + " temporary test databases");
    } finally {
      await admin.end();
    }
  }
}
