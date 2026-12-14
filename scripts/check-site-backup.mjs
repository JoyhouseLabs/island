// Run against a stopped site, before backup and again after restore.
// Output contains counts and checksums only, never account or session data.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { join, relative, isAbsolute } from "node:path";
import pg from "pg";
import { assetStoreDir, coreAssetsDir } from "../apps/api/dist/core/paths.js";

async function verify(root, file, bytes, sha256) {
  const base = await realpath(root);
  const path = await realpath(join(base, file));
  const name = relative(base, path);
  if (!name || name.startsWith("..") || isAbsolute(name))
    throw Error("Invalid path");
  const hash = createHash("sha256");
  let count = 0;
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
    count += chunk.length;
  }
  if (count !== bytes || hash.digest("hex") !== sha256)
    throw Error("Size or SHA-256 mismatch");
}
if (!process.env.DATABASE_URL) throw Error("DATABASE_URL required");
const manifest = await readFile(join(coreAssetsDir, "manifest.json"));
const { assets } = JSON.parse(manifest);
if (!Array.isArray(assets) || !assets.length)
  throw Error("Empty core manifest");
for (const a of assets) {
  if (!/^[\w.-]+$/.test(a.file)) throw Error("Invalid core asset name");
  try {
    await verify(coreAssetsDir, a.file, a.bytes, a.sha256);
  } catch {
    throw Error("Missing or corrupt core asset: " + a.file);
  }
}
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const objects = (
    await client.query(
      "SELECT id,storage_path,bytes,sha256 FROM asset_objects ORDER BY id",
    )
  ).rows;
  for (const a of objects) {
    try {
      await verify(assetStoreDir, a.storage_path, a.bytes, a.sha256);
    } catch {
      throw Error("Missing or corrupt uploaded asset: " + a.id);
    }
  }
  const releases = (
    await client.query(`SELECT id,state,sha256,archive IS NOT NULL AS present,
    encode(sha256(archive),'hex') AS actual FROM pack_releases ORDER BY id`)
  ).rows;
  for (const r of releases) {
    if (r.present ? r.actual !== r.sha256 : r.state !== "pending")
      throw Error("Missing or corrupt archive: " + r.id);
  }
  const totals = {};
  for (const table of [
    "schema_migrations",
    "pack_bindings",
    "pack_events",
    "pack_completions",
    "learning_sessions",
    "admin_audit",
  ]) {
    totals[table] = (
      await client.query("SELECT count(*)::text AS n FROM " + table)
    ).rows[0].n;
  }
  const sha256 = createHash("sha256")
    .update(manifest)
    .update(JSON.stringify([objects, releases, totals]))
    .digest("hex");
  await client.query("COMMIT");
  console.log(
    JSON.stringify({
      core: assets.length,
      uploads: objects.length,
      releases: releases.length,
      ...totals,
      sha256,
    }),
  );
} finally {
  await client.end();
}
