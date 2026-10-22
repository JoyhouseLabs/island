import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";

/** Upgrade the final schema on persistent test data, under a single lock.
 * Production uses the version ledger in migrate.mjs. Test databases predate
 * that ledger; replay once, then track file hashes in a separate test ledger.
 * Replaying DDL in every parallel suite can deadlock against active test writes. Do not reinstall
 * the 0004 whitelist that 0012 removed: it rejects already-saved new rooms.
 */
export async function migrateTestDatabase(pool) {
  const client = await pool.connect();
  try {
    const { rows } = await client.query("SELECT current_database() AS name");
    if (!rows[0].name.endsWith("_test")) throw Error("test database required");
    const dir = new URL("../packages/database/migrations/", import.meta.url);
    const files = (await readdir(dir)).filter(f => f.endsWith(".sql")).sort();
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(18470001)");
    await client.query("CREATE TABLE IF NOT EXISTS test_schema_migrations (name text PRIMARY KEY, hash text NOT NULL)");
    for (const name of files) {
      if (name === "0004_scene_keys.sql" && files.includes("0012_scene_registry.sql")) continue;
      // Older content whitelists reject persistent lessons/cards on replay.
      if (["0004_place.sql", "0017_card.sql"].includes(name) && files.includes("0018_learning.sql")) continue;
      const source = await readFile(new URL(name, dir), "utf8");
      const hash = createHash("sha256").update(source).digest("hex");
      const prior = await client.query("SELECT hash FROM test_schema_migrations WHERE name=$1", [name]);
      if (prior.rows[0]?.hash === hash) continue;
      await client.query(source);
      await client.query("INSERT INTO test_schema_migrations(name,hash) VALUES($1,$2) ON CONFLICT(name) DO UPDATE SET hash=excluded.hash", [name,hash]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}
