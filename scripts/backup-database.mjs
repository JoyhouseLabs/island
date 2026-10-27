#!/usr/bin/env node
// Daily database backup for production, following the release scripts'
// convention: pg_dump -Fc via runuser(peer auth), dumps under
// /var/backups/island. Verifies each dump with pg_restore --list and prunes
// old files by retention count. Outside production (or without root) it
// falls back to plain pg_dump with DATABASE_URL so it can be rehearsed
// locally against the development database.
import { execFile } from "node:child_process";
import { mkdir, readdir, stat, unlink } from "node:fs/promises";
import { resolve } from "node:path";

const run = (cmd, args) =>
  new Promise((resolveRun, rejectRun) => {
    execFile(cmd, args, (error, stdout, stderr) => {
      if (error) rejectRun(Object.assign(error, { stderr }));
      else resolveRun({ stdout, stderr });
    });
  });

const backupDir = process.env.ISLAND_BACKUP_DIR ?? "/var/backups/island/daily";
const dbName = process.env.ISLAND_DB_NAME ?? "island_prod";
const keep = Number(process.env.ISLAND_BACKUP_KEEP ?? 14);
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "");
const target = resolve(backupDir, `island-${stamp}.dump`);
await mkdir(backupDir, { recursive: true, mode: 0o700 });
const isRoot = process.getuid?.() === 0;
let dump = ["pg_dump", ["--format=custom", "--file", target, process.env.DATABASE_URL ?? ""]];
let verify = ["pg_restore", ["--list", target]];
if (isRoot) {
  // Production: peer-auth dump as the postgres system user, exactly like
  // scripts/activate-production.sh does before every release.
  dump = ["runuser", ["-u", "postgres", "--", "pg_dump", "--format=custom", "--file", target, dbName]];
  verify = ["runuser", ["-u", "postgres", "--", "pg_restore", "--list", target]];
} else if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL required when not running as root");
}
const started = Date.now();
await run(dump[0], dump[1]);
// A dump that cannot even be listed is worse than no dump: it would restore
// a false sense of safety. Fail loudly (and remove the bad file) instead.
try {
  await run(verify[0], verify[1]);
} catch (error) {
  await unlink(target).catch(() => {});
  throw new Error(`backup verification failed: ${error.stderr ?? error.message}`);
}
const { size } = await stat(target);
const files = await Promise.all(
  (await readdir(backupDir))
    .filter((f) => /^island-.*\.dump$/.test(f))
    .map(async (f) => ({ f, mtime: (await stat(resolve(backupDir, f))).mtimeMs })),
).then((list) => list.sort((a, b) => b.mtime - a.mtime));
for (const { f } of files.slice(keep)) await unlink(resolve(backupDir, f)).catch(() => {});
console.log(
  `island backup ok: ${target} (${(size / 1e6).toFixed(1)} MB, ${Date.now() - started}ms, kept ${Math.min(files.length, keep)} of ${files.length})`,
);
