import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { migrateTestDatabase } from "../../../scripts/migrate-test-database.mjs";
import { createApplication } from "../dist/app.js";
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
      { name: "star_" + who + "_" + randomUUID().slice(0, 8) },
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
test("real transaction: ownership, replay, conflict, failed build rollback and restoration", async () => {
  const url = `/starlight/${world.id}`;
  assert.equal((await req("GET", url, undefined, other)).statusCode, 404);
  assert.equal((await req("POST", url + "/actions", {}, "")).statusCode, 401);
  const h = action(
    { op: "harvest", nodeId: "branch-east", position: { x: 13, z: 14 } },
    0,
  );
  assert.equal((await req("POST", url + "/actions", h)).statusCode, 409);
  near = true;
  let result = ok(await req("POST", url + "/actions", h));
  assert.equal(result.state.materials.branch, 3);
  assert.equal(
    ok(await req("POST", url + "/actions", h)).state.materials.branch,
    3,
  );
  const invalid = action(
    {
      op: "build",
      blueprint: "basket",
      placement: { x: 0, z: 10, rotation: 0, color: "gold" },
    },
    1,
  );
  assert.equal((await req("POST", url + "/actions", invalid)).statusCode, 422);
  result = ok(await req("GET", url));
  assert.equal(result.state.materials.branch, 3);
  assert.equal(result.state.revision, 1);
  const build = action(
    {
      op: "build",
      blueprint: "basket",
      placement: { x: 8, z: 15, rotation: 0, color: "gold" },
    },
    1,
  );
  const attempts = await Promise.all([
    req("POST", url + "/actions", build),
    req("POST", url + "/actions", { ...build, actionId: randomUUID() }),
  ]);
  assert.deepEqual(attempts.map((r) => r.statusCode).sort(), [200, 409]);
  result = ok(await req("GET", url));
  assert.equal(result.state.structures.length, 1);
  assert.equal(result.state.materials.branch, 0);
  assert.equal(ok(await req("POST", url + "/actions", h)).state.revision, 2);
  const { rows } = await pool.query(
    "SELECT material_delta FROM starlight_actions WHERE world_id=$1 ORDER BY revision",
    [world.id],
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].material_delta.branch, 3);
  assert.equal(rows[1].material_delta.branch, -3);
});

test("expanded skills: insufficient points rollback, capped recovery replay and pause protection", async () => {
  const url = `/starlight/${world.id}`;
  let result = ok(await req("GET", url));
  const perform = async (op) => {
    const r = ok(
      await req("POST", url + "/actions", action(op, result.state.revision)),
    );
    result = r;
    return r;
  };
  await perform({ op: "trial.start" });
  const revision = result.state.revision;
  assert.equal(
    (
      await req(
        "POST",
        url + "/actions",
        action({ op: "trial.turn", skill: "rush" }, revision),
      )
    ).statusCode,
    422,
  );
  assert.equal(ok(await req("GET", url)).state.revision, revision);
  await perform({ op: "trial.turn", skill: "observe" });
  await perform({ op: "trial.turn", skill: "guard" });
  assert.equal(result.state.trial.energy, 8);
  const heal = action(
    { op: "trial.turn", skill: "moonlight" },
    result.state.revision,
  );
  result = ok(await req("POST", url + "/actions", heal));
  assert.equal(result.state.trial.energy, 10);
  assert.equal(result.state.trial.points, 3);
  const replay = ok(await req("POST", url + "/actions", heal));
  assert.deepEqual(replay.state, result.state);
  assert.equal(
    (
      await req("POST", url + "/actions", {
        ...heal,
        action: { op: "trial.turn", skill: "double" },
      })
    ).statusCode,
    409,
  );
  const beforeFull = result.state.revision;
  assert.equal(
    (
      await req(
        "POST",
        url + "/actions",
        action({ op: "trial.turn", skill: "moonlight" }, beforeFull),
      )
    ).statusCode,
    422,
  );
  assert.equal(ok(await req("GET", url)).state.revision, beforeFull);
  await perform({ op: "trial.turn", skill: "double" });
  assert.equal(result.state.trial.shadow, 6);
  assert.equal(result.state.trial.energy, 5);
  await perform({ op: "trial.turn", skill: "observe" });
  await perform({ op: "trial.pause" });
  assert.equal(
    (
      await req(
        "POST",
        url + "/actions",
        action({ op: "trial.turn", skill: "rush" }, result.state.revision),
      )
    ).statusCode,
    422,
  );
  await perform({ op: "trial.resume" });
  await perform({ op: "trial.turn", skill: "rush" });
  assert.equal(result.state.trial.shadow, 0);
  assert.equal(result.state.trial.energy, 5);
  assert.equal(result.state.trial.phase, "won");
  assert.equal(result.state.starReward, true);
  const restored = ok(await req("GET", url));
  assert.deepEqual(restored.state, result.state);
});
