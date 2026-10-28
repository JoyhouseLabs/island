// Public read-only checks: no sign-in, learner enrollment, or production save writes.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const release = process.argv[2];
if (!release) throw Error("Pass the verified local release directory");
const game = process.env.ISLAND_ORIGIN ?? "https://island.joyhouse.chat";
const admin = "https://joy-admin.joyhouse.chat";
const hash = b => createHash("sha256").update(b).digest("hex");
for (const [origin, directory, paths] of [
  [game, "web", ["/learn/programs", "/learn/programs/spatial-models-starter", "/learn/programs/emotion-awareness-response", "/learn/plans/00000000-0000-4000-8000-000000000000", "/learn/attempts/00000000-0000-4000-8000-000000000000", "/learn/reports/00000000-0000-4000-8000-000000000000"]],
  [admin, "admin", ["/lessons", "/credits"]],
]) {
  const index = await readFile(`${release}/${directory}/index.html`, "utf8");
  for (const path of paths) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), index);
  }
  for (const match of index.matchAll(/(?:src|href)="(\/assets\/[^\"]+)"/g)) {
    const asset = match[1];
    const response = await fetch(origin + asset);
    assert.equal(response.status, 200);
    assert.equal(hash(Buffer.from(await response.arrayBuffer())), hash(await readFile(`${release}/${directory}${asset}`)));
  }
  const capabilities = await (await fetch(origin + "/api/capabilities")).json();
  assert.equal(capabilities.features.learning, true);
  assert.equal(capabilities.features.adaptiveLearning, true);
  const auth = await (await fetch(origin + "/api/auth/config")).json();
  assert.equal(auth.development, false);
  assert.equal(auth.joyhouse, true);
  for (const path of ["/api/learning/programs", "/api/learning/plans/00000000-0000-4000-8000-000000000000", "/api/learning/attempts/00000000-0000-4000-8000-000000000000"]) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  console.log("Training routes, entry hashes, enabled flags and anonymous access protection:", origin);
}
// Cover lazy modules too, not merely an index.html that can return 200 for any route.
const { readdir } = await import("node:fs/promises");
const chunks = (await readdir(`${release}/web/assets`)).filter(name => /^Training(Center|Plan|Player)-.*\.js$/.test(name));
assert.equal(chunks.length, 3);
for (const chunk of chunks) {
  const response = await fetch(`${game}/assets/${chunk}`);
  assert.equal(response.status, 200);
  assert.equal(hash(Buffer.from(await response.arrayBuffer())), hash(await readFile(`${release}/web/assets/${chunk}`)));
}
console.log("All three training lazy modules match the verified build.");
