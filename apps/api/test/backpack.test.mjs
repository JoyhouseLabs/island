import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { migrateTestDatabase } from "../../../scripts/migrate-test-database.mjs";
import { createApplication } from "../dist/app.js";
import { InventoryService } from "../dist/content/inventory.js";
import { PresenceHub } from "../dist/core/presence.js";
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("Explicit _test database required");
const pool = new pg.Pool({
  connectionString: databaseUrl,
  connectionTimeoutMillis: 3000,
});
const origin = "http://localhost:5193";
let app,
  http,
  owner,
  other,
  world,
  parent,
  near = false;
const req = (method, url, payload, cookie = owner) =>
  http.inject({
    method,
    url: "/api" + url,
    headers: { origin, ...(cookie ? { cookie } : {}) },
    ...(payload === undefined ? {} : { payload }),
  });
const ok = (r, status = 200) => {
  assert.equal(r.statusCode, status, r.body);
  return r.json();
};
const action = (op, revision, key = randomUUID()) => ({
  actionId: key,
  expectedRevision: revision,
  action: op,
});
before(async () => {
  await migrateTestDatabase(pool);
  app = await createApplication({
    databaseUrl,
    origin,
    origins: [origin],
    adminOrigins: [],
    adminSubjects: [],
    production: false,
    devAuth: true,
    host: "127.0.0.1",
    port: 0,
    websiteId: "",
    websiteSecret: "",
    h5Id: "",
    h5Secret: "",
    platformId: "",
  });
  http = app.getHttpAdapter().getInstance();
  for (const who of ["owner", "other"]) {
    const r = await req(
      "POST",
      "/auth/development",
      { name: "bag_" + who + "_" + randomUUID().slice(0, 8) },
      "",
    );
    ok(r, 201);
    const cookie = r.headers["set-cookie"].split(";")[0];
    if (who === "owner") owner = cookie;
    else other = cookie;
  }
  parent = ok(
    await req("POST", "/worlds", { name: "观星角测试", seed: 20261111 }),
    201,
  );
  world = ok(
    await req("POST", `/worlds/${parent.id}/scenes/starlight`, {}),
    201,
  );
  // Isolate movement transport; database auth/serialization/receipts use real code and PostgreSQL.
  app.get(PresenceHub).hasPlayerNear = () => near;
});
after(async () => {
  await app?.close();
  await pool.end();
});

test("backpack authenticates the viewer and rejects another owner's root or a child ID", async () => {
  const anon = await req("GET", "/backpack", undefined, "");
  assert.equal(anon.statusCode, 401);
  assert.equal(anon.headers["cache-control"], "no-store");
  assert.equal(
    (await req("GET", `/backpack?homeWorldId=${parent.id}`, undefined, other))
      .statusCode,
    404,
  );
  assert.equal(
    (await req("GET", `/backpack?homeWorldId=${world.id}`)).statusCode,
    404,
  );
  assert.equal((await req("GET", "/backpack?homeWorldId=bad")).statusCode, 400);
  const theirs = ok(await req("GET", "/backpack", undefined, other));
  assert.equal(theirs.homeWorldId, null);
  assert.equal(theirs.starlight.data.worldId, null);
});
test("aggregate reads never create wallets, journals, scenes or play records", async () => {
  const untouched = ok(
    await req("POST", "/worlds", { name: "未到访秘境", seed: 77 }),
    201,
  );
  const counts = async () =>
    (
      await pool.query(`SELECT
    (SELECT count(*) FROM credit_wallets WHERE user_id=(SELECT owner_id FROM worlds WHERE id='${untouched.id}'))::int AS wallets,
    (SELECT count(*) FROM growth_journals WHERE user_id=(SELECT owner_id FROM worlds WHERE id='${untouched.id}'))::int AS journals,
    (SELECT count(*) FROM world_scenes WHERE parent_id='${untouched.id}')::int AS scenes,
    (SELECT count(*) FROM starlight_play WHERE world_id IN(SELECT world_id FROM world_scenes WHERE parent_id='${untouched.id}'))::int AS play`)
    ).rows[0];
  const before = await counts();
  const result = ok(await req("GET", `/backpack?homeWorldId=${untouched.id}`));
  assert.equal(result.starlight.status, "ready");
  assert.equal(result.starlight.data.worldId, null);
  assert.equal(result.starlight.data.state.materials.branch, 0);
  assert.deepEqual(await counts(), before);
});
test("existing materials remain attached to their root and have stable revision", async () => {
  near = true;
  const harvested = ok(
    await req(
      "POST",
      `/starlight/${world.id}/actions`,
      action(
        { op: "harvest", nodeId: "branch-east", position: { x: 13, z: 14 } },
        0,
      ),
    ),
  );
  const result = ok(await req("GET", `/backpack?homeWorldId=${parent.id}`));
  assert.equal(result.homeWorldId, parent.id);
  assert.equal(result.starlight.data.worldId, world.id);
  assert.equal(
    result.starlight.data.state.materials.branch,
    harvested.state.materials.branch,
  );
  assert.equal(result.starlight.data.state.revision, harvested.state.revision);
  assert.ok(result.starlight.data.updatedAt);
  assert.equal(result.furniture.status, "ready");
});
test("one failed source is reported as unavailable, not a zero balance", async () => {
  const inventory = app.get(InventoryService),
    read = inventory.read;
  inventory.read = async () => {
    throw Error("simulated source outage");
  };
  try {
    const result = ok(await req("GET", `/backpack?homeWorldId=${parent.id}`));
    assert.equal(result.collection.status, "error");
    assert.equal(result.collection.data, undefined);
    assert.equal(result.starlight.status, "ready");
    assert.equal(result.starlight.data.state.materials.branch, 3);
    assert.equal(result.furniture.status, "ready");
  } finally {
    inventory.read = read;
  }
});
