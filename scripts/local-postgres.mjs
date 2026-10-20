import { spawnSync } from "node:child_process";
import { mkdirSync, existsSync, writeFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
const data = resolve(".local/postgres"),
  logs = resolve(".local/postgres.log");
mkdirSync(resolve(".local"), { recursive: true });
function run(command, args, allowFailure = false) {
  const r = spawnSync(command, args, { stdio: "inherit" });
  if (r.error)
    throw new Error(
      `${command} unavailable. Install PostgreSQL or use infra/compose.yaml.`,
    );
  if (r.status !== 0 && !allowFailure) process.exit(r.status ?? 1);
  return r.status;
}
if (process.argv[2] === "stop") {
  if (existsSync(data)) run("pg_ctl", ["-D", data, "stop", "-m", "fast"], true);
  process.exit(0);
}
if (!existsSync(resolve(data, "PG_VERSION")))
  run("initdb", [
    "-D",
    data,
    "-U",
    "island_dev",
    "--auth=trust",
    "--encoding=UTF8",
    "--locale=C",
  ]);
if (run("pg_ctl", ["-D", data, "status"], true) !== 0)
  run("pg_ctl", [
    "-D",
    data,
    "-l",
    logs,
    "-o",
    `-p 15432 -h 127.0.0.1 -k ${resolve(".local")}`,
    "start",
  ]);
for (const name of ["island", "island_test"]) {
  const check = spawnSync(
    "psql",
    [
      "-h",
      "127.0.0.1",
      "-p",
      "15432",
      "-U",
      "island_dev",
      "-d",
      "postgres",
      "-tAc",
      `SELECT 1 FROM pg_database WHERE datname='${name}'`,
    ],
    { encoding: "utf8" },
  );
  if (check.stdout?.trim() !== "1")
    run("createdb", [
      "-h",
      "127.0.0.1",
      "-p",
      "15432",
      "-U",
      "island_dev",
      name,
    ]);
}
if (!existsSync(".env")) writeFileSync(".env", readFileSync(".env.example"));
console.log(
  "Dedicated development PostgreSQL ready on 127.0.0.1:15432. Existing PostgreSQL services were not changed.",
);
