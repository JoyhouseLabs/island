import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { createApplication } from "../dist/app.js";
import { migrateTestDatabase } from "../../../scripts/migrate-test-database.mjs";
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("explicit *_test database required");
const pool = new pg.Pool({ connectionString: databaseUrl }),
  origin = "http://localhost:5178";
let app, http, owner, other, world;
const request = (method, path, payload, cookie = owner, from = origin) =>
  http.inject({
    method,
    url: `/api${path}`,
    headers: { origin: from, ...(cookie ? { cookie } : {}) },
    ...(payload === undefined ? {} : { payload }),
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
    const r = await request(
      "POST",
      "/auth/development",
      { name: `explore_${who}_${randomUUID().slice(0, 8)}` },
      "",
    );
    assert.equal(r.statusCode, 201);
    if (who === "owner") owner = r.headers["set-cookie"].split(";")[0];
    else other = r.headers["set-cookie"].split(";")[0];
  }
  world = (
    await request("POST", "/worlds", { seed: 717, name: "外围存档测试" })
  ).json();
});
after(async () => {
  await app?.close();
  await pool.end();
});
const state = () => ({
  generatorVersion: 2,
  seed: 717,
  position: { chunk: { x: -2, z: 3 }, x: 12, z: 34 },
  explored: [
    { x: 0, z: 0 },
    { x: -2, z: 3 },
  ],
  discoveries: ["wild2:0:0:0:raptor"],
});
const save = (overrides = {}) => ({
  revision: 0,
  mutationId: randomUUID(),
  state: state(),
  ...overrides,
});
test("exploration is private, validates its version/budget, and belongs to a main world", async () => {
  const path = `/worlds/${world.id}/exploration`;
  assert.equal((await request("GET", path, undefined, "")).statusCode, 401);
  assert.equal((await request("GET", path, undefined, other)).statusCode, 404);
  assert.equal((await request("PUT", path, save(), other)).statusCode, 404);
  assert.equal(
    (await request("PUT", path, save(), owner, "https://wrong.example"))
      .statusCode,
    403,
  );
  for (const invalid of [
    { seed: 718 },
    { generatorVersion: 99 },
    { position: { chunk: { x: 1000000, z: 0 }, x: 0, z: 0 } },
    { explored: Array(257).fill({ x: 0, z: 0 }) },
    { discoveries: ["invalid"] },
  ])
    assert.equal(
      (await request("PUT", path, save({ state: { ...state(), ...invalid } })))
        .statusCode,
      400,
    );
  const child = (
    await request("POST", `/worlds/${world.id}/scenes/dinosaur`, {})
  ).json();
  assert.equal(
    (await request("PUT", `/worlds/${child.id}/exploration`, save()))
      .statusCode,
    404,
  );
  assert.deepEqual((await request("GET", path)).json(), {
    revision: 0,
    state: null,
    mutationId: null,
  });
});
test("exploration saves independently, retries idempotently and rejects concurrent overwrites", async () => {
  const path = `/worlds/${world.id}/exploration`,
    first = save();
  const results = await Promise.all([
    request("PUT", path, first),
    request("PUT", path, first),
  ]);
  for (const r of results) assert.equal(r.statusCode, 200);
  assert.deepEqual(results[0].json(), results[1].json());
  assert.equal(results[0].json().revision, 1);
  assert.deepEqual((await request("GET", path)).json().state, state());
  assert.equal(
    (await request("GET", `/worlds/${world.id}`)).json().revision,
    world.revision,
  );
  assert.equal(
    (
      await request("PUT", path, {
        ...first,
        state: { ...state(), discoveries: [] },
      })
    ).statusCode,
    409,
  );
  const competing = await Promise.all([
    request("PUT", path, save({ revision: 1 })),
    request("PUT", path, save({ revision: 1 })),
  ]);
  assert.deepEqual(competing.map((r) => r.statusCode).sort(), [200, 409]);
  assert.equal((await request("GET", path)).json().revision, 2);
  assert.equal(
    (await request("PUT", path, save())).json().error.code,
    "EXPLORATION_CONFLICT",
  );
});
