import { readFile, readdir } from "node:fs/promises";

/** Replay the final schema on persistent test data, under a single lock.
 * Production uses the version ledger in migrate.mjs. Test databases predate
 * that ledger and deliberately replay idempotent migrations. Do not reinstall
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
    for (const name of files) {
      if (name === "0004_scene_keys.sql" && files.includes("0012_scene_registry.sql")) continue;
      // Older content whitelists reject persistent lessons/cards on replay.
      if (["0004_place.sql", "0017_card.sql"].includes(name) && files.includes("0018_learning.sql")) continue;
      await client.query(await readFile(new URL(name, dir), "utf8"));
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}
