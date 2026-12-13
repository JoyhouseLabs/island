import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { createApplication } from "../dist/app.js";
import { migrateTestDatabase } from "../../../scripts/migrate-test-database.mjs";
import { creationPlacementError } from "../../../open/packages/world-core/dist/index.js";
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("test database required");
const pool = new pg.Pool({ connectionString: databaseUrl }),
  origin = "http://localhost:5178";
let app, http, owner, other;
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
const draft = () => ({
  id: randomUUID(),
  expectedVersion: 0,
  idempotencyKey: randomUUID(),
  blueprint: {
    name: "小积木",
    parts: [
      {
        id: randomUUID(),
        shape: "box",
        color: "#8bb8a2",
        x: 0,
        y: 0.5,
        z: 0,
        width: 1,
        height: 1,
        depth: 1,
        rotation: 0,
      },
    ],
  },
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
  for (const role of ["owner", "other"]) {
    const r = await req(
      "POST",
      "/auth/development",
      { name: `creation_${role}_${randomUUID().slice(0, 8)}` },
      "",
    );
    ok(r, 201);
    const cookie = r.headers["set-cookie"].split(";")[0];
    if (role === "owner") owner = cookie;
    else other = cookie;
  }
});
after(async () => {
  await app?.close();
  await pool.end();
});
test("creator ownership, immutable versions, optimistic concurrency and idempotent retry", async () => {
  assert.equal((await req("GET", "/creations", undefined, "")).statusCode, 401);
  const d = draft(),
    first = ok(await req("POST", "/creations", d));
  assert.equal(first.version, 1);
  assert.deepEqual(ok(await req("POST", "/creations", d)), first);
  assert.equal(
    (
      await req("POST", "/creations", {
        ...d,
        blueprint: { ...d.blueprint, name: "changed" },
      })
    ).statusCode,
    409,
  );
  assert.equal(
    (
      await req(
        "POST",
        "/creations",
        { ...d, idempotencyKey: randomUUID(), expectedVersion: 1 },
        other,
      )
    ).statusCode,
    403,
  );
  assert.equal(
    ok(await req("GET", "/creations", undefined, other)).items.length,
    0,
  );
  const edits = ["A", "B"].map((name) => ({
    ...d,
    expectedVersion: 1,
    idempotencyKey: randomUUID(),
    blueprint: { ...d.blueprint, name },
  }));
  const responses = await Promise.all(
    edits.map((e) => req("POST", "/creations", e)),
  );
  assert.deepEqual(responses.map((r) => r.statusCode).sort(), [200, 409]);
  assert.equal(ok(await req("POST", "/creations", d)).version, 1);
  const stored = (
    await pool.query(
      "SELECT blueprint FROM creation_versions WHERE definition_id=$1 AND version=1",
      [d.id],
    )
  ).rows[0].blueprint;
  assert.deepEqual(stored, d.blueprint);
  const state = await req("GET", "/creations");
  assert.equal(state.headers["cache-control"], "no-store");
  assert.equal(ok(state).items.find((x) => x.id === d.id).version, 2);
  assert.equal(
    (
      await req("POST", "/creations", {
        ...draft(),
        blueprint: {
          ...d.blueprint,
          parts: [{ ...d.blueprint.parts[0], x: 3 }],
        },
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (
      await req("POST", "/creations", {
        ...draft(),
        blueprint: { ...d.blueprint, script: "alert(1)" },
      })
    ).statusCode,
    400,
  );
});
test("world placements verify owned versions and caches, survive revisions and protect old clients", async () => {
  const request = draft(),
    def = ok(await req("POST", "/creations", request));
  let w = ok(await req("POST", "/worlds", { name: "造物验证", seed: 14 }), 201);
  const deviceId = randomUUID();
  const lease = ok(
    await req("POST", `/worlds/${w.id}/lease`, { deviceId }),
    201,
  );
  let f = {
    id: randomUUID(),
    definitionId: def.id,
    definitionVersion: 1,
    blueprint: def.blueprint,
    x: 0,
    z: 0,
    rotation: 0,
  };
  let found = false;
  for (let x = -100; x < 100 && !found; x += 3)
    for (let z = -60; z < 90; z += 3) {
      const candidate = { ...f, x, z };
      if (!creationPlacementError(w.snapshot, candidate)) {
        f = candidate;
        found = true;
        break;
      }
    }
  assert.ok(found);
  const save = (
    operations,
    capabilities = ["creationsV1"],
    world = w,
    cookie = owner,
  ) =>
    req(
      "PUT",
      `/worlds/${world.id}`,
      {
        baseRevision: world.revision,
        deviceId,
        leaseToken: lease.token,
        idempotencyKey: randomUUID(),
        capabilities,
        operations,
      },
      cookie,
    );
  w = ok(await save([{ op: "creation.put", id: f.id, value: f }]));
  assert.deepEqual(w.snapshot.creations, [f]);
  const revision = ok(
    await req("POST", "/creations", {
      ...request,
      expectedVersion: 1,
      idempotencyKey: randomUUID(),
      blueprint: { ...def.blueprint, name: "新版" },
    }),
  );
  assert.equal(revision.version, 2);
  assert.equal(
    ok(await req("GET", `/worlds/${w.id}`)).snapshot.creations[0].blueprint
      .name,
    "小积木",
  );
  assert.equal(
    (await save([{ op: "creation.put", id: f.id, value: null }], []))
      .statusCode,
    409,
  );
  assert.equal(
    (
      await save([
        {
          op: "creation.put",
          id: f.id,
          value: { ...f, blueprint: { ...f.blueprint, name: "forged" } },
        },
      ])
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await save([
        {
          op: "replace",
          snapshot: {
            ...w.snapshot,
            creations: [{ ...f, definitionVersion: 99 }],
          },
        },
      ])
    ).statusCode,
    403,
  );
  const foreign = ok(await req("POST", "/creations", draft(), other));
  assert.equal(
    (
      await save([
        {
          op: "creation.put",
          id: f.id,
          value: {
            ...f,
            definitionId: foreign.id,
            blueprint: foreign.blueprint,
          },
        },
      ])
    ).statusCode,
    403,
  );
  w = ok(await save([{ op: "creation.put", id: f.id, value: null }]));
  assert.equal(w.snapshot.creations.length, 0);
  w = ok(await save([{ op: "creation.put", id: f.id, value: f }]));
  assert.equal(w.snapshot.creations[0].definitionVersion, 1);
});

test("interaction versions require capable clients and enforce seat and lighting budgets", async () => {
  const request = { ...draft(), capabilities: ["creationInteractionsV1"] };
  request.blueprint.physics = "parts";
  request.blueprint.parts[0].seat = true;
  request.blueprint.parts[0].light = {
    color: "#ffd49a",
    intensity: 4,
    distance: 6,
  };
  const oldRequest = { ...request };
  delete oldRequest.capabilities;
  assert.equal((await req("POST", "/creations", oldRequest)).statusCode, 409);
  const def = ok(await req("POST", "/creations", request));
  const stripped = { ...draft(), id: def.id, expectedVersion: 1 };
  assert.equal((await req("POST", "/creations", stripped)).statusCode, 409);
  assert.equal(
    (
      await req("POST", "/creations", {
        ...request,
        id: randomUUID(),
        idempotencyKey: randomUUID(),
        blueprint: {
          ...request.blueprint,
          parts: [{ ...request.blueprint.parts[0], shape: "sphere" }],
        },
      })
    ).statusCode,
    400,
  );
  let w = ok(await req("POST", "/worlds", { name: "交互造物", seed: 14 }), 201);
  const deviceId = randomUUID(),
    lease = ok(await req("POST", `/worlds/${w.id}/lease`, { deviceId }), 201);
  const save = (operations, caps = ["creationsV1", "creationInteractionsV1"]) =>
    req("PUT", `/worlds/${w.id}`, {
      baseRevision: w.revision,
      deviceId,
      idempotencyKey: randomUUID(),
      leaseToken: lease.token,
      capabilities: caps,
      operations,
    });
  function findSpot() {
    for (let x = -90; x < 90; x += 4)
      for (let z = -60; z < 90; z += 4) {
        const f = {
          id: randomUUID(),
          definitionId: def.id,
          definitionVersion: 1,
          blueprint: def.blueprint,
          x,
          z,
          rotation: 0,
        };
        if (
          !creationPlacementError(
            {
              ...w.snapshot,
              creations: (w.snapshot.creations ?? []).map((p) => ({
                ...p,
                blueprint: {
                  ...p.blueprint,
                  parts: p.blueprint.parts.map((part) => ({
                    ...part,
                    light: undefined,
                  })),
                },
              })),
            },
            {
              ...f,
              blueprint: {
                ...f.blueprint,
                parts: f.blueprint.parts.map((part) => ({
                  ...part,
                  light: undefined,
                })),
              },
            },
          )
        )
          return f;
      }
    throw Error("no spot");
  }
  const first = findSpot();
  assert.equal(
    (
      await save(
        [{ op: "creation.put", id: first.id, value: first }],
        ["creationsV1"],
      )
    ).statusCode,
    409,
  );
  w = ok(await save([{ op: "creation.put", id: first.id, value: first }]));
  for (let i = 0; i < 3; i++) {
    const f = findSpot();
    w = ok(await save([{ op: "creation.put", id: f.id, value: f }]));
  }
  const fifth = findSpot();
  assert.equal(
    (await save([{ op: "creation.put", id: fifth.id, value: fifth }]))
      .statusCode,
    422,
  );
  assert.equal(
    (await save([{ op: "rename", name: "erase capabilities" }], ["creationsV1"]))
      .statusCode,
    409,
  );
  w = ok(await save([{ op: "creation.put", id: first.id, value: null }]));
  w = ok(await save([{ op: "creation.put", id: fifth.id, value: fifth }]));
  assert.equal(w.snapshot.creations.length, 4);
  const changed = ok(
    await req("POST", "/creations", {
      ...stripped,
      capabilities: ["creationInteractionsV1"],
    }),
  );
  assert.equal(changed.version, 2);
  assert.equal(
    ok(await req("GET", `/worlds/${w.id}`)).snapshot.creations[0].blueprint
      .physics,
    "parts",
  );
});

test("a creation set up on the island is a deed the server records itself, once", async () => {
  // Somebody who has set nothing up yet: the test above already earned this
  // deed for `owner`, which is the point — it is earned once.
  const signed = await req(
    "POST",
    "/auth/development",
    { name: `creation_lamp_${randomUUID().slice(0, 8)}` },
    "",
  );
  ok(signed, 201);
  const mine = signed.headers["set-cookie"].split(";")[0];
  const put = (method, url, payload) => req(method, url, payload, mine);
  const def = ok(await put("POST", "/creations", draft()));
  let w = ok(await put("POST", "/worlds", { name: "第一盏灯", seed: 15 }), 201);
  const deviceId = randomUUID();
  const lease = ok(await put("POST", `/worlds/${w.id}/lease`, { deviceId }), 201);
  let f = {
    id: randomUUID(),
    definitionId: def.id,
    definitionVersion: 1,
    blueprint: def.blueprint,
    x: 0,
    z: 0,
    rotation: 0,
  };
  let found = false;
  for (let x = -100; x < 100 && !found; x += 3)
    for (let z = -60; z < 90; z += 3) {
      const candidate = { ...f, x, z };
      if (!creationPlacementError(w.snapshot, candidate)) {
        f = candidate;
        found = true;
        break;
      }
    }
  assert.ok(found);
  const body = (operations) => ({
    baseRevision: w.revision,
    deviceId,
    leaseToken: lease.token,
    idempotencyKey: randomUUID(),
    capabilities: ["creationsV1"],
    operations,
  });
  const journal = async () => ok(await put("GET", "/inventory"));
  const before = await journal();
  assert.equal(before.fresh, true);
  const saved = body([{ op: "creation.put", id: f.id, value: f }]);
  const first = ok(await put("PUT", `/worlds/${w.id}`, saved));
  assert.deepEqual(first.deeds, [
    { id: "first-lamp", title: "第一盏灯", stars: 2, badges: ["第一盏灯"] },
  ]);
  const after = await journal();
  assert.equal(after.done["first-lamp"], true);
  assert.equal(after.done["badge-first-lamp"], true);
  assert.equal(after.counts["creation.placed"], 1);
  assert.equal(after.stars, before.stars + 2);
  assert.deepEqual(
    after.deeds[0],
    { text: "完成「第一盏灯」 +2★ · 勋章「第一盏灯」", at: after.deeds[0].at, rewards: ["first-lamp", "badge-first-lamp"] },
  );
  // The same save sent again is the same save: it earns nothing more, and says nothing.
  const retried = ok(await put("PUT", `/worlds/${w.id}`, saved));
  assert.equal(retried.revision, first.revision);
  assert.equal(retried.deeds, undefined);
  // Nor does the next one, with the creation still standing there.
  w = first;
  const moved = ok(
    await put("PUT", `/worlds/${w.id}`, body([
      { op: "creation.put", id: f.id, value: { ...f, rotation: 1 } },
    ])),
  );
  assert.equal(moved.snapshot.creations[0].rotation, 1);
  assert.equal(moved.deeds, undefined);
  assert.equal((await journal()).counts["creation.placed"], 1);
  // And the browser may not say it for the server.
  const forged = await put("POST", "/inventory/act", {
    idempotencyKey: randomUUID(),
    action: { op: "event", type: "creation.placed" },
  });
  assert.equal(forged.statusCode, 403, forged.body);
  assert.equal(forged.json().error.code, "EVENT_NOT_YOURS");
  assert.equal((await journal()).counts["creation.placed"], 1);
});

