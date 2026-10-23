import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import pg from "pg";
import WebSocket from "ws";
import { createApplication } from "../dist/app.js";
import { PhysicsRooms } from "../dist/physics/rooms.js";
import { appReturnPath } from "../dist/joyhouse-auth.js";
import { migrateTestDatabase } from "../../../scripts/migrate-test-database.mjs";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("test database required");
const pool = new pg.Pool({ connectionString: databaseUrl }),
  origin = "http://localhost:5178";
const config = {
  databaseUrl,
  origin,
  origins: [origin],
  adminOrigins: [],
  adminSubjects: [],
  production: false,
  devAuth: true,
  physicsEnabled: true,
  physicsMaxRooms: 8,
  host: "127.0.0.1",
  port: 0,
  websiteId: "",
  websiteSecret: "",
  h5Id: "",
  h5Secret: "",
  platformId: "",
};
let app, http, port, owner, guest;
const sockets = new Set();
const req = (method, url, payload, cookie = owner) =>
  http.inject({
    method,
    url: "/api" + url,
    headers: { origin, ...(cookie ? { cookie } : {}) },
    ...(payload === undefined ? {} : { payload }),
  });
const ok = (response, status = 200) => {
  assert.equal(response.statusCode, status, response.body);
  return response.json();
};
async function login() {
  const response = await req(
    "POST",
    "/auth/development",
    { name: `phys_${randomUUID().slice(0, 12)}` },
    "",
  );
  ok(response, 201);
  return response.headers["set-cookie"].split(";")[0];
}
async function create() {
  return ok(
    await req("POST", "/physics/worlds", {
      id: randomUUID(),
      name: "物理验证",
    }),
    201,
  );
}
async function connect(
  scene,
  cookie = owner,
  token,
  atPort = port,
  extra = {},
) {
  const ws = new WebSocket(
    `ws://127.0.0.1:${atPort}/api/physics/scenes/${scene}/socket${token ? `?t=${token}` : ""}`,
    { headers: { origin, ...(cookie ? { cookie } : {}), ...extra } },
  );
  sockets.add(ws);
  const events = [],
    waiters = new Set();
  ws.on("message", (raw) => {
    events.push(JSON.parse(String(raw)));
    if (events.length > 300) events.shift();
    for (const check of [...waiters]) check();
  });
  const closed = new Promise((resolve) =>
    ws.once("close", (code, reason) => {
      sockets.delete(ws);
      resolve({ code, reason: String(reason) });
    }),
  );
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  return {
    ws,
    closed,
    send: (message) => ws.send(JSON.stringify(message)),
    next: (type, predicate = () => true) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(check);
          reject(
            Error(
              `Timed out waiting for ${type}: ${JSON.stringify(events.slice(-2))}`,
            ),
          );
        }, 4000);
        const check = () => {
          const index = events.findIndex(
            (e) => e.type === type && predicate(e),
          );
          if (index >= 0) {
            clearTimeout(timer);
            waiters.delete(check);
            resolve(events.splice(index, 1)[0]);
          }
        };
        waiters.add(check);
        check();
      }),
  };
}
const input = (sequence, x = 0, z = 0) => ({
  type: "command",
  command: {
    type: "input",
    layoutRevision: 1,
    sequence,
    x,
    z,
    yaw: 0,
    jump: false,
  },
});
const push = (objectId) => ({
  type: "command",
  command: {
    type: "push",
    layoutRevision: 1,
    sequence: 1,
    commandId: randomUUID(),
    objectId,
  },
});
before(async () => {
  await migrateTestDatabase(pool);
  app = await createApplication(config);
  http = app.getHttpAdapter().getInstance();
  await app.listen(0, "127.0.0.1");
  port = http.server.address().port;
  owner = await login();
  guest = await login();
});
after(async () => {
  for (const socket of sockets) socket.terminate();
  await app?.close();
  await pool.end();
});

test("release gates retire old writes, keep payments available in maintenance and enforce room admission", async () => {
  const account = await login();
  const settings = { ...config, legacyWorldWritesDisabled: true, physicsMaintenance: true, physicsMaxRooms: 1 };
  const isolated = await createApplication(settings);
  await isolated.listen(0, "127.0.0.1");
  const server = isolated.getHttpAdapter().getInstance();
  const call = (method, url, payload) => server.inject({method, url:"/api"+url, headers:{origin,cookie:account}, ...(payload === undefined ? {} : {payload})});
  let joined, rejected;
  try {
    assert.equal((await call("POST", "/worlds", {seed:42})).json().error.code,"WORLD_UPGRADE_REQUIRED");
    assert.equal((await call("PUT", `/worlds/${randomUUID()}`, {})).statusCode,409);
    assert.equal((await call("GET", "/physics/worlds")).json().error.code,"PHYSICS_MAINTENANCE");
    const info = (await call("GET", "/physics/config")).json();
    assert.equal(info.enabled,true);
    assert.equal(info.maintenance,true);
    assert.equal(info.maxRooms,1);
    assert.equal((await call("GET", "/health")).statusCode,200);
    assert.equal((await call("GET", "/shop")).statusCode,200);
    assert.equal((await call("GET", "/credits/options")).statusCode,200);
    settings.physicsMaintenance = false;
    const first = ok(await call("POST", "/physics/worlds", {id:randomUUID(),name:"容量一"}),201);
    const second = ok(await call("POST", "/physics/worlds", {id:randomUUID(),name:"容量二"}),201);
    joined = await connect(first.scenes[0].id,account,undefined,server.server.address().port);
    await joined.next("welcome");
    rejected = await connect(second.scenes[0].id,account,undefined,server.server.address().port);
    assert.equal((await rejected.next("error")).code,"ROOM_CAPACITY");
    assert.equal((await rejected.closed).code,4403);
  } finally {
    joined?.ws.terminate(); rejected?.ws.terminate();
    await isolated.close();
  }
});

test("new worlds are idempotent, owned and strictly separated from old snapshots", async () => {
  const returnPath = `/physics/online/${randomUUID()}?t=${"a".repeat(32)}`;
  assert.equal(appReturnPath(returnPath), returnPath);
  assert.equal(
    appReturnPath(`${returnPath}&creditRecharge=IC${"a".repeat(30)}`),
    `${returnPath}&creditRecharge=IC${"a".repeat(30)}`,
  );
  assert.equal(appReturnPath("/physics/online"), "/physics/online");
  assert.equal(
    appReturnPath(`${returnPath}&scene=building-yard`),
    `${returnPath}&scene=building-yard`,
  );
  assert.equal(appReturnPath(`${returnPath}&scene=unknown`), "/island");
  assert.equal(
    appReturnPath(`${returnPath}&scene=playground&scene=building-yard`),
    "/island",
  );
  for (const path of [
    "/physics/online?url=https://evil.test",
    "/physics/online\n",
    `${returnPath}&t=duplicate`,
    `${returnPath}#fragment`,
    "/physics/online/../admin",
    "//evil.test/physics/online",
    `${returnPath}&redirect=evil`,
  ])
    assert.equal(appReturnPath(path), "/island");
  assert.equal(
    (await req("GET", "/physics/worlds", undefined, "")).statusCode,
    401,
  );
  const data = { id: randomUUID(), name: "新世界" };
  const first = ok(await req("POST", "/physics/worlds", data), 201);
  assert.deepEqual(ok(await req("POST", "/physics/worlds", data), 201), first);
  assert.equal(
    (await req("POST", "/physics/worlds", data, guest)).statusCode,
    409,
  );
  assert.equal(
    (await req("GET", `/physics/worlds/${first.id}`, undefined, guest))
      .statusCode,
    403,
  );
  assert.equal(
    (await req("POST", "/physics/worlds", { ...data, snapshot: {} }))
      .statusCode,
    400,
  );
  const row = (
    await pool.query("SELECT layout FROM physics_scenes WHERE world_id=$1", [
      first.id,
    ])
  ).rows[0];
  assert.equal(row.layout.schemaVersion, 4);
  assert.equal(
    (await pool.query("SELECT 1 FROM worlds WHERE id=$1", [first.id])).rowCount,
    0,
  );
});

test("WebSocket rejects invalid origin, missing auth and read-only visitor actions", async () => {
  const world = await create(),
    scene = world.scenes[0].id;
  const badOrigin = await connect(scene, owner, undefined, port, {
    origin: "https://evil.example",
  });
  assert.equal((await badOrigin.closed).code, 4403);
  const anonymous = await connect(scene, "");
  assert.equal((await anonymous.closed).code, 4401);
  const share = ok(
    await req("PUT", `/physics/worlds/${world.id}/sharing`, {
      expectedRevision: 1,
      sharing: "link",
      interactive: false,
    }),
  );
  const host = await connect(scene),
    hostWelcome = await host.next("welcome");
  const visitor = await connect(scene, guest, share.shareToken),
    welcome = await visitor.next("welcome");
  assert.equal(welcome.canEdit, false);
  assert.equal(
    welcome.frame.players.find((p) => p.id === welcome.you).canInteract,
    false,
  );
  visitor.send(
    push(
      welcome.scene.objects.find(
        (object) => object.definitionId === "core:cylinder",
      ).id,
    ),
  );
  assert.equal((await visitor.next("error")).code, "FORBIDDEN");
  host.send(input(1, 1));
  const frame = (
    await visitor.next("frame", (e) =>
      e.frame.players.some(
        (p) => p.id === hostWelcome.you && p.position.x > 0.1,
      ),
    )
  ).frame;
  assert.equal(frame.epoch, hostWelcome.frame.epoch);
  assert.equal(frame.players.find((p) => p.id === hostWelcome.you).ackInput, 1);
  host.ws.close();
  visitor.ws.close();
  await Promise.all([host.closed, visitor.closed]);
});

test("sharing changes close existing visitors before response and reject stale links", async () => {
  const world = await create(),
    scene = world.scenes[0].id;
  const share = ok(
    await req("PUT", `/physics/worlds/${world.id}/sharing`, {
      expectedRevision: 1,
      sharing: "link",
      interactive: true,
    }),
  );
  const host = await connect(scene);
  await host.next("welcome");
  const visitor = await connect(scene, guest, share.shareToken);
  const joined = await visitor.next("welcome");
  assert.equal(
    joined.frame.players.find((p) => p.id === joined.you).canInteract,
    true,
  );
  ok(
    await req("PUT", `/physics/worlds/${world.id}/sharing`, {
      expectedRevision: 2,
      sharing: "private",
      interactive: false,
    }),
  );
  assert.equal((await visitor.closed).code, 4403);
  host.send({ type: "sync", layoutRevision: 1 });
  assert.equal(
    (await host.next("frame", (e) => e.frame.full)).frame.players.length,
    1,
  );
  const stale = await connect(scene, guest, share.shareToken);
  assert.equal((await stale.closed).code, 4403);
  assert.equal(
    (
      await req("PUT", `/physics/worlds/${world.id}/sharing`, {
        expectedRevision: 1,
        sharing: "link",
        interactive: true,
      })
    ).statusCode,
    409,
  );
  host.ws.close();
  await host.closed;
});

test("logout and session expiry close active simulation connections", async () => {
  const world = await create(),
    scene = world.scenes[0].id;
  const share = ok(
    await req("PUT", `/physics/worlds/${world.id}/sharing`, {
      expectedRevision: 1,
      sharing: "link",
      interactive: true,
    }),
  );
  const temporary = await login(),
    visitor = await connect(scene, temporary, share.shareToken);
  await visitor.next("welcome");
  ok(await req("POST", "/auth/logout", {}, temporary), 201);
  assert.equal((await visitor.closed).code, 4401);
  const expiring = await login(),
    token = expiring.slice(expiring.indexOf("=") + 1);
  await pool.query(
    "UPDATE sessions SET expires_at=now()+interval '600 milliseconds' WHERE token_hash=$1",
    [createHash("sha256").update(token).digest("hex")],
  );
  const expiringVisitor = await connect(scene, expiring, share.shareToken);
  await expiringVisitor.next("welcome");
  assert.equal((await expiringVisitor.closed).reason, "SESSION_EXPIRED");
});

test("checkpoints wait for database commit and worker crash restores the committed baseline", async () => {
  const world = await create(),
    scene = world.scenes[0].id;
  const host = await connect(scene),
    welcome = await host.next("welcome");
  await host.next("frame", (e) => e.frame.tick >= 16);
  const requestId = randomUUID();
  host.send({ type: "save", requestId });
  const saved = await host.next("saved", (e) => e.requestId === requestId);
  const row = (
    await pool.query(
      "SELECT checkpoint,checkpoint_revision FROM physics_scenes WHERE id=$1",
      [scene],
    )
  ).rows[0];
  assert.equal(saved.revision, row.checkpoint_revision);
  assert.equal(saved.tick, row.checkpoint.tick);
  // Kill the actual worker thread, not a fake simulation or network mock.
  await app.get(PhysicsRooms).worker.worker.terminate();
  assert.equal((await host.closed).code, 1012);
  const rejoined = await connect(scene),
    next = await rejoined.next("welcome");
  assert.notEqual(next.frame.epoch, welcome.frame.epoch);
  assert.equal(next.checkpointRevision, saved.revision);
  for (const state of next.frame.bodies) {
    const old = row.checkpoint.states.find((s) => s.id === state.id);
    assert.ok(
      Math.hypot(
        state.position.x - old.position.x,
        state.position.y - old.position.y,
        state.position.z - old.position.z,
      ) < 0.01,
    );
  }
  rejoined.ws.close();
  await rejoined.closed;
});

test("a second API process cannot simulate the same room concurrently", async () => {
  const world = await create(),
    scene = world.scenes[0].id;
  const host = await connect(scene);
  await host.next("welcome");
  const other = await createApplication(config);
  try {
    await other.listen(0, "127.0.0.1");
    const otherPort = other
      .getHttpAdapter()
      .getInstance()
      .server.address().port;
    const denied = await connect(scene, owner, undefined, otherPort);
    assert.equal((await denied.next("error")).code, "ROOM_BUSY");
    assert.equal((await denied.closed).code, 4403);
    host.send(input(1, 1));
    await host.next("frame", (e) => e.frame.players[0]?.ackInput === 1);
  } finally {
    await other.close();
    host.ws.close();
    await host.closed;
  }
});

test("cross-process logout is delivered through PostgreSQL to the room authority", async () => {
  const world = await create(),
    scene = world.scenes[0].id;
  const share = ok(
    await req("PUT", `/physics/worlds/${world.id}/sharing`, {
      expectedRevision: 1,
      sharing: "link",
      interactive: true,
    }),
  );
  const cookie = await login(),
    visitor = await connect(scene, cookie, share.shareToken);
  await visitor.next("welcome");
  const other = await createApplication(config);
  try {
    const response = await other.getHttpAdapter().getInstance().inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { origin, cookie },
      payload: {},
    });
    ok(response, 201);
    assert.equal((await visitor.closed).code, 4401);
  } finally {
    await other.close();
  }
});

test("a failed checkpoint never acknowledges saved, and a later retry commits", async () => {
  const world = await create(),
    scene = world.scenes[0].id;
  const host = await connect(scene);
  await host.next("welcome");
  const trigger = `physics_test_${scene.replaceAll("-", "")}`;
  // A per-scene trigger isolates the intentional failure from parallel suites.
  await pool.query(
    `CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id='${scene}'::uuid THEN RAISE EXCEPTION 'test checkpoint failure'; END IF; RETURN NEW; END $$`,
  );
  await pool.query(
    `CREATE TRIGGER ${trigger} BEFORE UPDATE OF checkpoint ON physics_scenes FOR EACH ROW EXECUTE FUNCTION ${trigger}()`,
  );
  try {
    const requestId = randomUUID();
    host.send({ type: "save", requestId });
    assert.equal(
      (await host.next("error", (e) => e.requestId === requestId)).code,
      "PHYSICS_UNAVAILABLE",
    );
    assert.equal(
      (
        await pool.query("SELECT checkpoint FROM physics_scenes WHERE id=$1", [
          scene,
        ])
      ).rows[0].checkpoint,
      null,
    );
  } finally {
    await pool.query(`DROP TRIGGER ${trigger} ON physics_scenes`);
    await pool.query(`DROP FUNCTION ${trigger}()`);
  }
  const requestId = randomUUID();
  host.send({ type: "save", requestId });
  await host.next("saved", (e) => e.requestId === requestId);
  assert.ok(
    (
      await pool.query("SELECT checkpoint FROM physics_scenes WHERE id=$1", [
        scene,
      ])
    ).rows[0].checkpoint,
  );
  host.ws.close();
  await host.closed;
});

test("sixty online joins and leaves release room locks and do not duplicate actors or objects", async () => {
  const world = await create(),
    scene = world.scenes[0].id,
    rooms = app.get(PhysicsRooms);
  for (let n = 0; n < 60; n++) {
    const client = await connect(scene),
      welcome = await client.next("welcome");
    assert.equal(welcome.frame.players.length, 1);
    assert.equal(
      new Set(welcome.frame.bodies.map((body) => body.id)).size,
      welcome.scene.objects.length,
    );
    client.ws.close();
    await client.closed;
    // Client close completes before the server's close event in some runs.
    // Wait for observed disposal, including its final committed checkpoint.
    for (let attempt = 0; attempt < 100 && rooms.rooms.has(scene); attempt++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(rooms.rooms.has(scene), false);
  }
  assert.equal(rooms.rooms.has(scene), false);
  const client = await pool.connect();
  try {
    assert.equal(
      (
        await client.query(
          "SELECT pg_try_advisory_lock(hashtextextended($1,105)) AS ok",
          [scene],
        )
      ).rows[0].ok,
      true,
    );
    await client.query("SELECT pg_advisory_unlock_all()");
  } finally {
    client.release();
  }
});

test("losing the database room lock terminates that authority and permits a clean rejoin", async () => {
  const world = await create(),
    scene = world.scenes[0].id;
  const host = await connect(scene);
  await host.next("welcome");
  const requestId = randomUUID();
  host.send({ type: "save", requestId });
  await host.next("saved", (e) => e.requestId === requestId);
  const active = app.get(PhysicsRooms).rooms.get(scene);
  await pool.query("SELECT pg_terminate_backend($1)", [active.lock.processID]);
  assert.equal((await host.closed).code, 1012);
  const restored = await connect(scene),
    welcome = await restored.next("welcome");
  assert.notEqual(welcome.frame.epoch, active.epoch);
  restored.ws.close();
  await restored.closed;
});

test("legacy Presence also stops a visitor after sharing closes and an owner after logout", async () => {
  const account = await login();
  const old = ok(
    await req("POST", "/worlds", { seed: 933, name: "旧连接撤权" }, account),
    201,
  );
  const share = ok(
    await req("PUT", `/worlds/${old.id}/sharing`, { sharing: "link" }, account),
  );
  async function legacy(cookie, token) {
    const ws = new WebSocket(
      `ws://127.0.0.1:${port}/api/presence?world=${old.id}&scene=island${token ? `&t=${token}` : ""}`,
      { headers: { origin, cookie } },
    );
    sockets.add(ws);
    const closed = new Promise((resolve) =>
      ws.once("close", (code) => {
        sockets.delete(ws);
        resolve(code);
      }),
    );
    const welcome = new Promise((resolve) =>
      ws.on("message", (raw) => {
        if (JSON.parse(String(raw)).type === "welcome") resolve();
      }),
    );
    ws.once("open", () =>
      ws.send(
        JSON.stringify({
          type: "hello",
          name: "旅人",
          avatar: { form: "islander", accent: "#5f9fe2", hat: "none" },
        }),
      ),
    );
    await welcome;
    return { ws, closed };
  }
  const host = await legacy(account),
    visitor = await legacy(guest, share.shareToken);
  ok(
    await req(
      "PUT",
      `/worlds/${old.id}/sharing`,
      { sharing: "private" },
      account,
    ),
  );
  assert.equal(await visitor.closed, 4403);
  ok(await req("POST", "/auth/logout", {}, account), 201);
  assert.equal(await host.closed, 4401);
});

const acquire = async (client, takeover = false) => {
  const requestId = randomUUID();
  client.send({ type: "editLease", requestId, action: "acquire", takeover });
  return client.next("editLease", (e) => e.requestId === requestId);
};
const placeBlock = (revision = 1) => ({
  commandId: randomUUID(),
  expectedRevision: revision,
  operation: {
    type: "place",
    object: {
      id: randomUUID(),
      definitionId: "core:block",
      definitionVersion: 1,
      position: { x: 8, y: 0.5, z: 7 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    },
  },
});

test("durable layout edits enforce leases, takeover, collision and immutable definitions across connections", async () => {
  owner = await login();
  const world = await create(),
    scene = world.scenes[0].id;
  const host = await connect(scene),
    welcome = await host.next("welcome");
  const second = await connect(scene);
  await second.next("welcome");
  const shared = ok(
    await req("PUT", `/physics/worlds/${world.id}/sharing`, {
      expectedRevision: 1,
      sharing: "link",
      interactive: true,
    }),
  );
  const visitor = await connect(scene, guest, shared.shareToken);
  await visitor.next("welcome");
  const edit = placeBlock();
  host.send({ type: "edit", edit });
  assert.equal(
    (await host.next("error", (e) => e.requestId === edit.commandId)).code,
    "EDIT_LEASE_LOST",
  );
  visitor.send({ type: "edit", edit });
  assert.equal(
    (await visitor.next("error", (e) => e.requestId === edit.commandId)).code,
    "FORBIDDEN",
  );
  assert.equal((await acquire(host)).lease.holder, welcome.you);
  const denied = randomUUID();
  second.send({ type: "editLease", requestId: denied, action: "acquire" });
  assert.equal(
    (await second.next("error", (e) => e.requestId === denied)).code,
    "EDIT_LEASE_HELD",
  );
  await acquire(second, true);
  host.send({ type: "edit", edit });
  assert.equal(
    (await host.next("error", (e) => e.requestId === edit.commandId)).code,
    "EDIT_LEASE_LOST",
  );
  second.send({ type: "edit", edit });
  const layout = await host.next("layout");
  assert.equal(layout.frame.layoutRevision, 2);
  assert.ok(
    layout.scene.objects.some((o) => o.id === edit.operation.object.id),
  );
  await second.next("edited", (e) => e.commandId === edit.commandId);
  // A client missing the layout message must receive geometry as well as poses.
  host.send({ type: "sync", layoutRevision: 1 });
  const baseline = await host.next(
    "layout",
    (e) => e.frame.layoutRevision === 2,
  );
  assert.ok(
    baseline.scene.objects.some((o) => o.id === edit.operation.object.id),
  );
  const stored = (
    await pool.query(
      "SELECT layout,layout_revision,checkpoint FROM physics_scenes WHERE id=$1",
      [scene],
    )
  ).rows[0];
  assert.equal(stored.layout_revision, 2);
  assert.equal(stored.checkpoint.layoutRevision, 2);
  assert.equal(stored.layout.objects.length, stored.checkpoint.states.length);
  const forged = placeBlock(2);
  forged.operation.object.definitionId = "shop:free-table";
  second.send({ type: "edit", edit: forged });
  assert.equal(
    (await second.next("error", (e) => e.requestId === forged.commandId)).code,
    "INVALID_DEFINITION",
  );
  const overlap = placeBlock(2);
  second.send({ type: "edit", edit: overlap });
  assert.match(
    (await second.next("error", (e) => e.requestId === overlap.commandId))
      .message,
    /重叠/,
  );
  await new Promise((r) => setTimeout(r, 1050));
  const stale = {
    ...placeBlock(),
    operation: { type: "remove", objectId: edit.operation.object.id },
  };
  second.send({ type: "edit", edit: stale });
  assert.equal(
    (await second.next("error", (e) => e.requestId === stale.commandId)).code,
    "STALE_LAYOUT",
  );
  const remove = { ...stale, commandId: randomUUID(), expectedRevision: 2 };
  second.send({ type: "edit", edit: remove });
  await second.next("edited", (e) => e.commandId === remove.commandId);
  const deleted = await visitor.next(
    "layout",
    (e) => e.frame.layoutRevision === 3,
  );
  assert.ok(
    !deleted.frame.bodies.some((b) => b.id === edit.operation.object.id),
  );
  for (const c of [host, second, visitor]) {
    c.ws.close();
    await c.closed;
  }
  const rejoined = await connect(scene),
    restored = await rejoined.next("welcome");
  assert.equal(restored.frame.layoutRevision, 3);
  assert.ok(
    !restored.scene.objects.some((o) => o.id === edit.operation.object.id),
  );
  // Replay the old successful add after its object was removed: receipt only, no resurrection.
  rejoined.send({ type: "edit", edit });
  assert.equal(
    (await rejoined.next("edited", (e) => e.commandId === edit.commandId))
      .revision,
    2,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT layout_revision FROM physics_scenes WHERE id=$1",
        [scene],
      )
    ).rows[0].layout_revision,
    3,
  );
  const changed = { ...edit, expectedRevision: 3 };
  rejoined.send({ type: "edit", edit: changed });
  assert.equal(
    (await rejoined.next("error", (e) => e.requestId === edit.commandId)).code,
    "EDIT_ID_CONFLICT",
  );
  rejoined.ws.close();
  await rejoined.closed;
});

test("a failed durable layout transaction leaves the live world unchanged and resumes simulation", async () => {
  owner = await login();
  const world = await create(),
    scene = world.scenes[0].id,
    host = await connect(scene);
  await host.next("welcome");
  await acquire(host);
  const edit = placeBlock();
  const trigger = `physics_edit_${scene.replaceAll("-", "")}`;
  await pool.query(
    `CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id='${scene}'::uuid THEN RAISE EXCEPTION 'intentional layout failure'; END IF; RETURN NEW; END $$`,
  );
  await pool.query(
    `CREATE TRIGGER ${trigger} BEFORE UPDATE OF layout ON physics_scenes FOR EACH ROW EXECUTE FUNCTION ${trigger}()`,
  );
  try {
    host.send({ type: "edit", edit });
    await host.next("error", (e) => e.requestId === edit.commandId);
    const row = (
      await pool.query(
        "SELECT layout_revision,layout FROM physics_scenes WHERE id=$1",
        [scene],
      )
    ).rows[0];
    assert.equal(row.layout_revision, 1);
    assert.ok(
      !row.layout.objects.some((o) => o.id === edit.operation.object.id),
    );
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM physics_layout_edits WHERE scene_id=$1",
          [scene],
        )
      ).rows[0].n,
      0,
    );
    const first = await host.next("frame");
    const next = await host.next(
      "frame",
      (e) => e.frame.tick > first.frame.tick,
    );
    assert.equal(next.frame.layoutRevision, 1);
  } finally {
    await pool.query(`DROP TRIGGER ${trigger} ON physics_scenes`);
    await pool.query(`DROP FUNCTION ${trigger}()`);
  }
  host.send({ type: "edit", edit });
  await host.next("edited", (e) => e.commandId === edit.commandId);
  host.ws.close();
  await host.closed;
});

test("lost database COMMIT acknowledgement reloads committed layout and idempotent receipt", async () => {
  owner = await login();
  const world = await create(),
    scene = world.scenes[0].id,
    host = await connect(scene);
  await host.next("welcome");
  await acquire(host);
  const room = app.get(PhysicsRooms).rooms.get(scene),
    query = room.lock.query.bind(room.lock);
  let injected = false;
  room.lock.query = async (...args) => {
    const result = await query(...args);
    if (args[0] === "COMMIT" && !injected) {
      injected = true;
      throw new Error("intentional lost commit acknowledgement");
    }
    return result;
  };
  const edit = placeBlock();
  host.send({ type: "edit", edit });
  assert.equal((await host.closed).code, 1012);
  const again = await connect(scene),
    welcome = await again.next("welcome");
  assert.equal(injected, true);
  assert.equal(welcome.frame.layoutRevision, 2);
  assert.equal(
    welcome.scene.objects.filter((o) => o.id === edit.operation.object.id)
      .length,
    1,
  );
  again.send({ type: "edit", edit });
  await again.next("edited", (e) => e.commandId === edit.commandId);
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS n FROM physics_layout_edits WHERE scene_id=$1",
        [scene],
      )
    ).rows[0].n,
    1,
  );
  again.ws.close();
  await again.closed;
});

async function fundTestWallet() {
  const user = ok(await req("GET", "/auth/me"));
  await pool.query(
    "INSERT INTO credit_wallets(user_id,credits) VALUES($1,1000) ON CONFLICT(user_id) DO UPDATE SET credits=1000",
    [user.id],
  );
  return user;
}
const placeAsset = (
  definition,
  id = randomUUID(),
  position = { x: 8, y: 0, z: 7 },
  revision = 1,
) => ({
  commandId: randomUUID(),
  expectedRevision: revision,
  operation: {
    type: "place",
    object: {
      id,
      definitionId: definition.id,
      definitionVersion: definition.version,
      position,
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    },
  },
});

test("purchased inventory has one atomic location, stays owned after collection, and never debits twice", async () => {
  owner = await login();
  const user = await fundTestWallet();
  const request = { itemId: "oak-table", idempotencyKey: randomUUID() };
  const purchase = ok(await req("POST", "/shop/purchase", request));
  const replay = ok(await req("POST", "/shop/purchase", request));
  assert.equal(replay.instanceId, purchase.instanceId);
  assert.equal(replay.state.credits, 900);
  const definition = ok(await req("GET", "/physics/catalog")).shop.find(
    (s) => s.itemId === "oak-table",
  ).definition;
  const a = await create(),
    b = ok(
      await req("POST", `/physics/worlds/${a.id}/scenes/building-yard`, {}),
    ),
    sa = a.scenes[0].id,
    sb = b.scenes.find((s) => s.key === "building-yard").id;
  const ca = await connect(sa),
    cb = await connect(sb);
  await ca.next("welcome");
  await cb.next("welcome");
  await acquire(ca);
  await acquire(cb);
  const ea = placeAsset(definition, purchase.instanceId),
    eb = placeAsset(definition, purchase.instanceId);
  ca.send({ type: "edit", edit: ea });
  cb.send({ type: "edit", edit: eb });
  const outcomes = await Promise.all([
    Promise.race([
      ca.next("edited", (e) => e.commandId === ea.commandId).then(() => true),
      ca
        .next("error", (e) => e.requestId === ea.commandId)
        .then((e) => {
          assert.equal(e.code, "FURNITURE_IN_USE");
          return false;
        }),
    ]),
    Promise.race([
      cb.next("edited", (e) => e.commandId === eb.commandId).then(() => true),
      cb
        .next("error", (e) => e.requestId === eb.commandId)
        .then((e) => {
          assert.equal(e.code, "FURNITURE_IN_USE");
          return false;
        }),
    ]),
  ]);
  assert.equal(outcomes.filter(Boolean).length, 1);
  const winner = outcomes[0] ? ca : cb,
    loser = outcomes[0] ? cb : ca,
    scene = outcomes[0] ? sa : sb;
  assert.equal(
    (
      await pool.query(
        "SELECT physics_scene_id FROM shop_furniture WHERE id=$1",
        [purchase.instanceId],
      )
    ).rows[0].physics_scene_id,
    scene,
  );
  // A copied definition with a fresh instance id is not a purchased object.
  const fake = placeAsset(definition);
  loser.send({ type: "edit", edit: fake });
  assert.equal(
    (await loser.next("error", (e) => e.requestId === fake.commandId)).code,
    "ITEM_NOT_OWNED",
  );
  const foreignWorld = ok(
    await req(
      "POST",
      "/physics/worlds",
      { id: randomUUID(), name: "其他账号" },
      guest,
    ),
    201,
  );
  const foreign = await connect(foreignWorld.scenes[0].id, guest);
  await foreign.next("welcome");
  await acquire(foreign);
  const steal = placeAsset(definition, purchase.instanceId);
  foreign.send({ type: "edit", edit: steal });
  assert.equal(
    (await foreign.next("error", (e) => e.requestId === steal.commandId)).code,
    "ITEM_NOT_OWNED",
  );
  const remove = {
    commandId: randomUUID(),
    expectedRevision: 2,
    operation: { type: "remove", objectId: purchase.instanceId },
  };
  winner.send({ type: "edit", edit: remove });
  await winner.next("edited", (e) => e.commandId === remove.commandId);
  const retry = placeAsset(definition, purchase.instanceId);
  loser.send({ type: "edit", edit: retry });
  await loser.next("edited", (e) => e.commandId === retry.commandId);
  const { syncShopFurniture } = await import("../dist/shop.js");
  const oldWorld = ok(await req("POST", "/worlds", { seed: 42 }), 201);
  const tx = await pool.connect();
  try {
    await tx.query("BEGIN");
    await assert.rejects(
      () =>
        syncShopFurniture(
          tx,
          user.id,
          oldWorld.id,
          {},
          { furniture: [{ id: purchase.instanceId, itemId: "oak-table" }] },
        ),
      (e) => e.getResponse().error.code === "FURNITURE_IN_USE",
    );
  } finally {
    await tx.query("ROLLBACK");
    tx.release();
  }
  const stock = ok(await req("GET", "/shop"));
  assert.equal(stock.credits, 900);
  assert.equal(stock.items.length, 1);
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS n FROM credit_purchases WHERE user_id=$1",
        [user.id],
      )
    ).rows[0].n,
    1,
  );
  for (const c of [ca, cb, foreign]) {
    c.ws.close();
    await c.closed;
  }
});

test("layout rollback also rolls back inventory occupancy", async () => {
  owner = await login();
  await fundTestWallet();
  const purchase = ok(
    await req("POST", "/shop/purchase", {
      itemId: "oak-table",
      idempotencyKey: randomUUID(),
    }),
  );
  const definition = ok(await req("GET", "/physics/catalog")).shop.find(
    (s) => s.itemId === "oak-table",
  ).definition;
  const world = await create(),
    scene = world.scenes[0].id,
    host = await connect(scene);
  await host.next("welcome");
  await acquire(host);
  const trigger = `physics_stock_${scene.replaceAll("-", "")}`;
  await pool.query(
    `CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id='${scene}'::uuid THEN RAISE EXCEPTION 'intentional inventory rollback'; END IF; RETURN NEW; END $$`,
  );
  await pool.query(
    `CREATE TRIGGER ${trigger} BEFORE UPDATE OF layout ON physics_scenes FOR EACH ROW EXECUTE FUNCTION ${trigger}()`,
  );
  const edit = placeAsset(definition, purchase.instanceId);
  try {
    host.send({ type: "edit", edit });
    await host.next("error", (e) => e.requestId === edit.commandId);
    assert.equal(
      (
        await pool.query(
          "SELECT physics_scene_id FROM shop_furniture WHERE id=$1",
          [purchase.instanceId],
        )
      ).rows[0].physics_scene_id,
      null,
    );
  } finally {
    await pool.query(`DROP TRIGGER ${trigger} ON physics_scenes`);
    await pool.query(`DROP FUNCTION ${trigger}()`);
  }
  host.send({ type: "edit", edit });
  await host.next("edited", (e) => e.commandId === edit.commandId);
  host.ws.close();
  await host.closed;
});

test("creator versions are immutable, author-only, idempotent and resolve to the pinned placed geometry", async () => {
  const { physicsTableTemplate } = await import("@island/contracts");
  owner = await login();
  const request = {
    id: randomUUID(),
    expectedVersion: 0,
    idempotencyKey: randomUUID(),
    blueprint: physicsTableTemplate(),
  };
  const first = ok(await req("POST", "/physics/creations", request));
  assert.equal(ok(await req("POST", "/physics/creations", request)).version, 1);
  const world = await create(),
    scene = world.scenes[0].id,
    host = await connect(scene);
  await host.next("welcome");
  await acquire(host);
  const edit = placeAsset(first.definition);
  host.send({ type: "edit", edit });
  await host.next("edited", (e) => e.commandId === edit.commandId);
  const changed = structuredClone(request);
  changed.expectedVersion = 1;
  changed.idempotencyKey = randomUUID();
  changed.blueprint.parts[0].color = "#ff0000";
  const second = ok(await req("POST", "/physics/creations", changed));
  assert.equal(second.version, 2);
  assert.equal(
    (
      await req("POST", "/physics/creations", {
        ...changed,
        idempotencyKey: randomUUID(),
      })
    ).statusCode,
    409,
  );
  assert.equal(
    (
      await req(
        "POST",
        "/physics/creations",
        { ...changed, idempotencyKey: randomUUID(), expectedVersion: 2 },
        guest,
      )
    ).statusCode,
    403,
  );
  const foreign = await create(); // same owner can reuse a saved version in another scene
  const copy = await connect(foreign.scenes[0].id);
  await copy.next("welcome");
  await acquire(copy);
  const newer = placeAsset(second.definition);
  copy.send({ type: "edit", edit: newer });
  await copy.next("edited", (e) => e.commandId === newer.commandId);
  host.ws.close();
  await host.closed;
  const again = await connect(scene),
    snapshot = await again.next("welcome");
  const object = snapshot.scene.objects.find(
    (o) => o.id === edit.operation.object.id,
  );
  assert.equal(object.definitionVersion, 1);
  assert.equal(
    snapshot.scene.definitions.find((d) => d.id === first.definition.id)
      .parts[0].color,
    request.blueprint.parts[0].color,
  );
  const malicious = {
    ...request,
    id: randomUUID(),
    idempotencyKey: randomUUID(),
    blueprint: { ...request.blueprint, source: "official" },
  };
  assert.equal(
    (await req("POST", "/physics/creations", malicious)).statusCode,
    400,
  );
  const otherWorld = ok(
    await req(
      "POST",
      "/physics/worlds",
      { id: randomUUID(), name: "作者隔离" },
      guest,
    ),
    201,
  );
  const other = await connect(otherWorld.scenes[0].id, guest);
  await other.next("welcome");
  await acquire(other);
  const stolen = placeAsset(first.definition);
  other.send({ type: "edit", edit: stolen });
  assert.equal(
    (await other.next("error", (e) => e.requestId === stolen.commandId)).code,
    "CREATION_NOT_OWNED",
  );
  other.ws.close();
  await other.closed;
  for (const c of [copy, again]) {
    c.ws.close();
    await c.closed;
  }
});

test("content references preserve immutable text, authorize displayed reads and revoke after collect/unshare", async () => {
  owner = await login();
  const world = await create(),
    scene = world.scenes[0].id;
  const host = await connect(scene);
  await host.next("welcome");
  await acquire(host);
  const request = {
    id: randomUUID(),
    expectedVersion: 0,
    idempotencyKey: randomUUID(),
    document: {
      title: "岛上的故事",
      text: "第一版 <script>alert(1)</script>\n保留换行",
    },
  };
  const first = ok(await req("POST", "/physics/texts", request));
  assert.deepEqual(ok(await req("POST", "/physics/texts", request)), first);
  assert.equal(
    (
      await req("POST", "/physics/texts", {
        ...request,
        document: { title: "不同", text: "" },
      })
    ).statusCode,
    409,
  );
  const second = ok(
    await req("POST", "/physics/texts", {
      ...request,
      expectedVersion: 1,
      idempotencyKey: randomUUID(),
      document: { title: "第二版", text: "不覆盖展出版本" },
    }),
  );
  assert.equal(second.version, 2);
  assert.equal(
    (
      await req("POST", "/physics/texts", {
        ...request,
        idempotencyKey: randomUUID(),
      })
    ).statusCode,
    409,
  );
  assert.equal(
    (
      await req(
        "GET",
        `/physics/texts/${first.id}/versions/1`,
        undefined,
        guest,
      )
    ).statusCode,
    404,
  );
  assert.equal(
    (
      await req(
        "POST",
        "/physics/texts",
        { ...request, expectedVersion: 2, idempotencyKey: randomUUID() },
        guest,
      )
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await req("POST", "/physics/texts", {
        ...request,
        id: randomUUID(),
        idempotencyKey: randomUUID(),
        document: { title: "", text: "x" },
      })
    ).statusCode,
    400,
  );
  const edit = placeBlock();
  edit.operation.object.definitionId = "core:sign";
  edit.operation.object.position.y = 0;
  edit.operation.object.contentRef = { id: first.id, version: 1 };
  host.send({ type: "edit", edit });
  await host.next("edited", (e) => e.commandId === edit.commandId);
  const read = `/physics/scenes/${scene}/objects/${edit.operation.object.id}/content`;
  assert.equal(ok(await req("GET", read)).text, first.text);
  const shared = ok(
    await req("PUT", `/physics/worlds/${world.id}/sharing`, {
      expectedRevision: 1,
      sharing: "link",
      interactive: false,
    }),
  );
  assert.equal((await req("GET", read, undefined, guest)).statusCode, 403);
  assert.deepEqual(
    ok(await req("GET", `${read}?t=${shared.shareToken}`, undefined, guest)),
    first,
  );
  const changed = {
    commandId: randomUUID(),
    expectedRevision: 2,
    operation: {
      type: "content",
      objectId: edit.operation.object.id,
      contentRef: { id: first.id, version: 2 },
    },
  };
  host.send({ type: "edit", edit: changed });
  await host.next("edited", (e) => e.commandId === changed.commandId);
  assert.equal(
    ok(await req("GET", `${read}?t=${shared.shareToken}`, undefined, guest))
      .text,
    second.text,
  );
  // Replaying a successful older reference update cannot restore it after removal.
  const remove = {
    commandId: randomUUID(),
    expectedRevision: 3,
    operation: { type: "remove", objectId: edit.operation.object.id },
  };
  host.send({ type: "edit", edit: remove });
  await host.next("edited", (e) => e.commandId === remove.commandId);
  host.send({ type: "edit", edit: changed });
  await host.next("edited", (e) => e.commandId === changed.commandId);
  assert.equal(
    (await req("GET", `${read}?t=${shared.shareToken}`, undefined, guest))
      .statusCode,
    404,
  );
  assert.deepEqual(
    ok(await req("GET", `/physics/texts/${first.id}/versions/1`)),
    first,
  );
  const restored = structuredClone(edit);
  restored.commandId = randomUUID();
  restored.expectedRevision = 4;
  host.send({ type: "edit", edit: restored });
  await host.next("edited", (e) => e.commandId === restored.commandId);
  assert.equal(
    ok(await req("GET", `${read}?t=${shared.shareToken}`, undefined, guest))
      .version,
    1,
  );
  await req("PUT", `/physics/worlds/${world.id}/sharing`, {
    expectedRevision: 2,
    sharing: "private",
    interactive: false,
  });
  assert.equal(
    (await req("GET", `${read}?t=${shared.shareToken}`, undefined, guest))
      .statusCode,
    403,
  );
  host.ws.close();
  await host.closed;
  const resumed = await connect(scene);
  const welcome = await resumed.next("welcome");
  assert.deepEqual(
    welcome.scene.objects.find((o) => o.id === edit.operation.object.id)
      .contentRef,
    { id: first.id, version: 1 },
  );
  resumed.ws.close();
  await resumed.closed;
});

test("content layout transactions reject foreign or absent references without changing geometry or revision", async () => {
  owner = await login();
  const world = await create(),
    scene = world.scenes[0].id,
    host = await connect(scene);
  await host.next("welcome");
  await acquire(host);
  const foreign = ok(
    await req(
      "POST",
      "/physics/texts",
      {
        id: randomUUID(),
        expectedVersion: 0,
        idempotencyKey: randomUUID(),
        document: { title: "私密", text: "不能泄露" },
      },
      guest,
    ),
  );
  const edit = placeBlock();
  edit.operation.object.definitionId = "core:bookshelf";
  edit.operation.object.position.y = 0;
  edit.operation.object.contentRef = { id: foreign.id, version: 1 };
  for (const ref of [
    { id: foreign.id, version: 1 },
    { id: randomUUID(), version: 1 },
  ]) {
    edit.commandId = randomUUID();
    edit.operation.object.contentRef = ref;
    host.send({ type: "edit", edit });
    assert.equal(
      (await host.next("error", (e) => e.requestId === edit.commandId)).code,
      "CONTENT_NOT_OWNED",
    );
  }
  const row = (
    await pool.query(
      "SELECT layout_revision,layout FROM physics_scenes WHERE id=$1",
      [scene],
    )
  ).rows[0];
  assert.equal(row.layout_revision, 1);
  assert.ok(!row.layout.objects.some((o) => o.id === edit.operation.object.id));
  delete edit.operation.object.contentRef;
  edit.commandId = randomUUID();
  host.send({ type: "edit", edit });
  await host.next("edited", (e) => e.commandId === edit.commandId);
  const bad = {
    commandId: randomUUID(),
    expectedRevision: 2,
    operation: {
      type: "content",
      objectId: edit.operation.object.id,
      contentRef: { id: foreign.id, version: 1 },
    },
  };
  host.send({ type: "edit", edit: bad });
  assert.equal(
    (await host.next("error", (e) => e.requestId === bad.commandId)).code,
    "CONTENT_NOT_OWNED",
  );
  const latest = (
    await pool.query(
      "SELECT layout_revision,layout FROM physics_scenes WHERE id=$1",
      [scene],
    )
  ).rows[0];
  assert.equal(latest.layout_revision, 2);
  assert.equal(
    latest.layout.objects.find((o) => o.id === edit.operation.object.id)
      .contentRef,
    undefined,
  );
  host.ws.close();
  await host.closed;
});

test("physics bundle replacement remaps instances, stores pre-import backup and replays safely", async () => {
  owner = await login();
  const world = await create(),
    scene = world.scenes[0].id,
    host = await connect(scene),
    welcome = await host.next("welcome");
  await acquire(host);
  const block = placeBlock();
  host.send({ type: "edit", edit: block });
  await host.next("edited", (e) => e.commandId === block.commandId);
  const pack = ok(
    await req(
      "GET",
      `/physics/scenes/${scene}/export?connectionId=${welcome.you}`,
    ),
  );
  assert.equal(pack.format, "island-physics");
  const otherConnection = await connect(scene),
    otherWelcome = await otherConnection.next("welcome");
  assert.equal(
    (
      await req("POST", `/physics/scenes/${scene}/import`, {
        connectionId: otherWelcome.you,
        commandId: randomUUID(),
        expectedRevision: 2,
        bundle: pack,
      })
    ).json().error.code,
    "EDIT_LEASE_LOST",
  );
  otherConnection.ws.close();
  await otherConnection.closed;

  const remove = {
    commandId: randomUUID(),
    expectedRevision: 2,
    operation: { type: "remove", objectId: block.operation.object.id },
  };
  host.send({ type: "edit", edit: remove });
  await host.next("edited", (e) => e.commandId === remove.commandId);
  const request = {
    connectionId: welcome.you,
    commandId: randomUUID(),
    expectedRevision: 3,
    bundle: pack,
  };
  const imported = ok(
    await req("POST", `/physics/scenes/${scene}/import`, request),
  );
  assert.equal(imported.revision, 4);
  const mapped = imported.mapping.instances[block.operation.object.id];
  assert.notEqual(mapped, block.operation.object.id);
  const layout = await host.next("layout", (e) => e.frame.layoutRevision === 4);
  assert.ok(layout.scene.objects.some((o) => o.id === mapped));
  assert.equal(
    (
      await req("POST", `/physics/scenes/${scene}/import`, {
        ...request,
        bundle: { schemaVersion: 3 },
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (await req("GET", `/physics/scenes/${scene}/export`, undefined, guest))
      .statusCode,
    403,
  );
  assert.equal(
    (await req("POST", `/physics/scenes/${scene}/import`, request, guest))
      .statusCode,
    403,
  );
  const backup = ok(
    await req(
      "GET",
      `/physics/scenes/${scene}/import-backups/${request.commandId}`,
    ),
  );
  assert.ok(!backup.scene.objects.some((o) => o.definitionId === "core:block"));
  assert.deepEqual(
    ok(
      await req("POST", `/physics/scenes/${scene}/import`, {
        ...request,
        connectionId: randomUUID(),
      }),
    ),
    imported,
  );
  assert.equal(
    (
      await req("POST", `/physics/scenes/${scene}/import`, {
        ...request,
        expectedRevision: 4,
      })
    ).statusCode,
    409,
  );
  const removeAgain = {
    commandId: randomUUID(),
    expectedRevision: 4,
    operation: { type: "remove", objectId: mapped },
  };
  host.send({ type: "edit", edit: removeAgain });
  await host.next("edited", (e) => e.commandId === removeAgain.commandId);
  ok(await req("POST", `/physics/scenes/${scene}/import`, request));
  const current = (
    await pool.query(
      "SELECT layout,layout_revision FROM physics_scenes WHERE id=$1",
      [scene],
    )
  ).rows[0];
  assert.equal(current.layout_revision, 5);
  assert.ok(!current.layout.objects.some((o) => o.id === mapped));
  // More imports preserve only three backups while old command receipts remain replayable.
  for (let n = 0; n < 3; n++)
    ok(
      await req("POST", `/physics/scenes/${scene}/import`, {
        ...request,
        commandId: randomUUID(),
        expectedRevision: 5 + n,
        bundle: backup,
      }),
    );
  assert.equal(
    ok(await req("GET", `/physics/scenes/${scene}/import-backups`)).items
      .length,
    3,
  );
  assert.equal(
    (
      await req(
        "GET",
        `/physics/scenes/${scene}/import-backups/${request.commandId}`,
      )
    ).statusCode,
    404,
  );
  assert.deepEqual(
    ok(await req("POST", `/physics/scenes/${scene}/import`, request)),
    imported,
  );
  host.ws.close();
  await host.closed;
});

test("portable bundles copy authored definitions and text atomically but cannot copy purchased entitlement", async () => {
  owner = await login();
  const sourceOwner = owner;
  await fundTestWallet();
  const { physicsChairTemplate } = await import("@island/contracts");
  const creation = ok(
    await req("POST", "/physics/creations", {
      id: randomUUID(),
      expectedVersion: 0,
      idempotencyKey: randomUUID(),
      blueprint: {
        ...physicsChairTemplate(),
        light: { partId: "back", color: "#ffe4a3", intensity: 10, distance: 6 },
      },
    }),
  );
  const text = ok(
    await req("POST", "/physics/texts", {
      id: randomUUID(),
      expectedVersion: 0,
      idempotencyKey: randomUUID(),
      document: { title: "可携带的故事", text: "包内正文" },
    }),
  );
  const purchase = ok(
    await req("POST", "/shop/purchase", {
      itemId: "oak-table",
      idempotencyKey: randomUUID(),
    }),
  );
  const catalog = ok(await req("GET", "/physics/catalog")),
    source = await create(),
    scene = source.scenes[0].id,
    host = await connect(scene),
    hello = await host.next("welcome");
  await acquire(host);
  const custom = placeAsset(creation.definition, randomUUID(), {
    x: -8,
    y: 0,
    z: 7,
  });
  const sign = placeAsset(
    catalog.items.find((d) => d.id === "core:sign"),
    randomUUID(),
    { x: 8, y: 0, z: 7 },
    2,
  );
  sign.operation.object.contentRef = { id: text.id, version: 1 };
  for (const edit of [custom, sign]) {
    host.send({ type: "edit", edit });
    await host.next("edited", (e) => e.commandId === edit.commandId);
  }
  const portable = ok(
    await req(
      "GET",
      `/physics/scenes/${scene}/export?connectionId=${hello.you}`,
    ),
  );
  const paid = placeAsset(
    catalog.shop.find((s) => s.itemId === "oak-table").definition,
    purchase.instanceId,
    { x: 8, y: 0, z: -7 },
    3,
  );
  host.send({ type: "edit", edit: paid });
  await host.next("edited", (e) => e.commandId === paid.commandId);
  const paidPack = ok(
    await req(
      "GET",
      `/physics/scenes/${scene}/export?connectionId=${hello.you}`,
    ),
  );
  // Same owner cannot import stock already used in the original scene.
  const other = await create(),
    otherId = other.scenes[0].id,
    peer = await connect(otherId),
    peerHello = await peer.next("welcome");
  await acquire(peer);
  assert.equal(
    (
      await req("POST", `/physics/scenes/${otherId}/import`, {
        connectionId: peerHello.you,
        commandId: randomUUID(),
        expectedRevision: 1,
        bundle: paidPack,
      })
    ).json().error.code,
    "FURNITURE_IN_USE",
  );
  peer.ws.close();
  await peer.closed;
  owner = await login();
  const target = await create(),
    targetId = target.scenes[0].id,
    client = await connect(targetId),
    targetHello = await client.next("welcome");
  await acquire(client);
  const imported = ok(
    await req("POST", `/physics/scenes/${targetId}/import`, {
      connectionId: targetHello.you,
      commandId: randomUUID(),
      expectedRevision: 1,
      bundle: portable,
    }),
  );
  assert.notEqual(
    imported.mapping.definitions[creation.definition.id],
    creation.definition.id,
  );
  assert.notEqual(imported.mapping.documents[text.id], text.id);
  const newSign = imported.mapping.instances[sign.operation.object.id];
  assert.equal(
    ok(
      await req(
        "GET",
        `/physics/scenes/${targetId}/objects/${newSign}/content`,
      ),
    ).text,
    "包内正文",
  );
  assert.equal(ok(await req("GET", "/physics/creations")).items.length, 1);
  assert.deepEqual(
    ok(await req("GET", "/physics/creations")).items[0].definition.light,
    creation.definition.light,
  );
  assert.deepEqual(
    ok(await req("GET", "/physics/creations")).items[0].definition.seat,
    creation.definition.seat,
  );
  assert.equal(ok(await req("GET", "/physics/texts")).items.length, 1);
  const denied = await req("POST", `/physics/scenes/${targetId}/import`, {
    connectionId: targetHello.you,
    commandId: randomUUID(),
    expectedRevision: 2,
    bundle: paidPack,
  });
  assert.equal(denied.json().error.code, "ITEM_NOT_OWNED");
  assert.equal(ok(await req("GET", "/physics/creations")).items.length, 1);
  assert.equal(ok(await req("GET", "/physics/texts")).items.length, 1);
  const stock = (
    await pool.query(
      "SELECT physics_scene_id FROM shop_furniture WHERE id=$1",
      [purchase.instanceId],
    )
  ).rows[0];
  assert.equal(stock.physics_scene_id, scene);
  assert.equal(
    ok(await req("GET", "/shop", undefined, sourceOwner)).credits,
    900,
  );
  const bad = structuredClone(portable);
  bad.scene.definitions.find(
    (d) => d.id === "core:floor",
  ).parts[0].shape.halfExtents.y = 100;
  assert.equal(
    (
      await req("POST", `/physics/scenes/${targetId}/import`, {
        connectionId: targetHello.you,
        commandId: randomUUID(),
        expectedRevision: 2,
        bundle: bad,
      })
    ).statusCode,
    422,
  );
  client.ws.close();
  host.ws.close();
  await Promise.all([client.closed, host.closed]);
});

test("bundle database rollback and uncertain COMMIT retain one whole recoverable result", async () => {
  owner = await login();
  const world = await create(),
    scene = world.scenes[0].id,
    host = await connect(scene),
    hello = await host.next("welcome");
  await acquire(host);
  const pack = ok(
    await req(
      "GET",
      `/physics/scenes/${scene}/export?connectionId=${hello.you}`,
    ),
  );
  const request = {
    connectionId: hello.you,
    commandId: randomUUID(),
    expectedRevision: 1,
    bundle: pack,
  };
  const room = app.get(PhysicsRooms).rooms.get(scene),
    query = room.lock.query.bind(room.lock);
  let failed = false;
  room.lock.query = async (...args) => {
    if (
      String(args[0]).startsWith("UPDATE physics_scenes SET layout=") &&
      !failed
    ) {
      failed = true;
      throw Error("intentional layout failure");
    }
    return query(...args);
  };
  assert.equal(
    (
      await http.inject({
        method: "POST",
        url: `/api/physics/scenes/${scene}/import`,
        headers: { origin, cookie: owner, "content-type": "application/json" },
        payload: " ".repeat(2 * 1024 * 1024) + JSON.stringify(request),
      })
    ).statusCode,
    500,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT layout_revision FROM physics_scenes WHERE id=$1",
        [scene],
      )
    ).rows[0].layout_revision,
    1,
  );
  assert.equal(
    (
      await pool.query("SELECT 1 FROM physics_imports WHERE scene_id=$1", [
        scene,
      ])
    ).rowCount,
    0,
  );
  let lost = false;
  room.lock.query = async (...args) => {
    const result = await query(...args);
    if (args[0] === "COMMIT" && !lost) {
      lost = true;
      throw Error("intentional lost COMMIT");
    }
    return result;
  };
  const uncertain = await req(
    "POST",
    `/physics/scenes/${scene}/import`,
    request,
  );
  assert.equal(uncertain.statusCode, 503);
  assert.equal(uncertain.json().error.code, "IMPORT_RESULT_UNKNOWN");
  await host.closed;
  const again = await connect(scene),
    welcome = await again.next("welcome");
  assert.equal(welcome.frame.layoutRevision, 2);
  const result = ok(
    await req("POST", `/physics/scenes/${scene}/import`, {
      ...request,
      connectionId: welcome.you,
    }),
  );
  assert.equal(result.revision, 2);
  assert.equal(
    (
      await pool.query("SELECT 1 FROM physics_imports WHERE scene_id=$1", [
        scene,
      ])
    ).rowCount,
    1,
  );
  again.ws.close();
  await again.closed;
});

test("light configuration is immutable and shared room budget survives reload and removal", async () => {
  const { physicsLampTemplate } = await import("@island/contracts");
  owner = await login();
  const request = {
    id: randomUUID(),
    expectedVersion: 0,
    idempotencyKey: randomUUID(),
    blueprint: physicsLampTemplate(),
  };
  for (const patch of [
    { partId: "missing" },
    { intensity: 31 },
    { distance: 13 },
  ]) {
    const bad = structuredClone(request);
    Object.assign(bad.blueprint.light, patch);
    assert.equal(
      (await req("POST", "/physics/creations", bad)).statusCode,
      400,
    );
  }
  const first = ok(await req("POST", "/physics/creations", request));
  assert.deepEqual(first.definition.abilities, ["light"]);
  assert.deepEqual(ok(await req("POST", "/physics/creations", request)), first);
  await fundTestWallet();
  const purchase = ok(
    await req("POST", "/shop/purchase", {
      itemId: "garden-lamp",
      idempotencyKey: randomUUID(),
    }),
  );
  const purchased = ok(await req("GET", "/physics/catalog")).shop.find(
    (s) => s.itemId === "garden-lamp",
  ).definition;
  assert.deepEqual(purchased.abilities, ["light"]);
  const world = await create(),
    scene = world.scenes[0].id,
    host = await connect(scene);
  await host.next("welcome");
  await acquire(host);
  const positions = [
    { x: 8, y: 0, z: 7 },
    { x: -8, y: 0, z: 7 },
    { x: 8, y: 0, z: -7 },
    { x: -8, y: 0, z: -7 },
  ];
  const edits = [];
  for (let i = 0; i < 4; i++) {
    const edit = placeAsset(
      i === 3 ? purchased : first.definition,
      i === 3 ? purchase.instanceId : randomUUID(),
      positions[i],
      i + 1,
    );
    edits.push(edit);
    host.send({ type: "edit", edit });
    await host.next("edited", (e) => e.commandId === edit.commandId);
  }
  const fifth = placeAsset(
    first.definition,
    randomUUID(),
    { x: 11, y: 0, z: 0 },
    5,
  );
  host.send({ type: "edit", edit: fifth });
  const rejected = await host.next(
    "error",
    (e) => e.requestId === fifth.commandId,
  );
  assert.match(rejected.message, /光源/);
  const next = structuredClone(request);
  next.expectedVersion = 1;
  next.idempotencyKey = randomUUID();
  next.blueprint.light.color = "#7acbff";
  const second = ok(await req("POST", "/physics/creations", next));
  assert.equal(second.version, 2);
  host.ws.close();
  await host.closed;
  const peer = await connect(scene),
    hello = await peer.next("welcome");
  assert.deepEqual(
    hello.scene.definitions.find((d) => d.id === first.definition.id).light,
    first.definition.light,
  );
  assert.equal(
    hello.scene.objects.filter((o) => o.definitionId === first.definition.id)
      .length,
    3,
  );
  assert.ok(hello.scene.objects.some((o) => o.id === purchase.instanceId));
  await acquire(peer);
  const remove = {
    commandId: randomUUID(),
    expectedRevision: 5,
    operation: { type: "remove", objectId: edits[0].operation.object.id },
  };
  peer.send({ type: "edit", edit: remove });
  await peer.next("edited", (e) => e.commandId === remove.commandId);
  const replacement = placeAsset(
    second.definition,
    randomUUID(),
    positions[0],
    6,
  );
  peer.send({ type: "edit", edit: replacement });
  await peer.next("edited", (e) => e.commandId === replacement.commandId);
  const bundle = ok(
    await req(
      "GET",
      `/physics/scenes/${scene}/export?connectionId=${hello.you}`,
    ),
  );
  assert.deepEqual(
    bundle.scene.definitions.find(
      (d) => d.id === second.definition.id && d.version === 2,
    ).light,
    second.definition.light,
  );
  assert.deepEqual(
    bundle.scene.definitions.find(
      (d) => d.id === first.definition.id && d.version === 1,
    ).light,
    first.definition.light,
  );
  peer.ws.close();
  await peer.closed;
});

test("seats arbitrate visitors, reject occupied edits and replacement, and release on leave and revocation", async () => {
  const { physicsChairTemplate } = await import("@island/contracts");
  owner = await login();
  const creation = ok(
    await req("POST", "/physics/creations", {
      id: randomUUID(),
      expectedVersion: 0,
      idempotencyKey: randomUUID(),
      blueprint: physicsChairTemplate(),
    }),
  );
  const world = await create(),
    scene = world.scenes[0].id;
  const sharing = ok(
    await req("PUT", `/physics/worlds/${world.id}/sharing`, {
      expectedRevision: world.accessRevision,
      sharing: "link",
      interactive: true,
    }),
  );
  const host = await connect(scene),
    hello = await host.next("welcome"),
    visitor = await connect(scene, guest, sharing.shareToken);
  const visitorHello = await visitor.next("welcome");
  await acquire(host);
  const edit = placeAsset(creation.definition, randomUUID(), {
    x: 0,
    y: 0,
    z: 5.4,
  });
  host.send({ type: "edit", edit });
  await host.next("edited", (e) => e.commandId === edit.commandId);
  await visitor.next("layout", (e) => e.frame.layoutRevision === 2);
  const command = (sequence, type = "sit") => ({
    type,
    sequence,
    layoutRevision: 2,
    commandId: randomUUID(),
    ...(type === "sit" ? { objectId: edit.operation.object.id } : {}),
  });
  const first = command(1);
  host.send({ type: "command", command: first });
  assert.equal(
    (await host.next("receipt", (e) => e.commandId === first.commandId)).ok,
    true,
  );
  host.send({ type: "command", command: first });
  assert.equal(
    (await host.next("receipt", (e) => e.commandId === first.commandId)).ok,
    true,
  );
  const denied = command(1);
  visitor.send({ type: "command", command: denied });
  assert.match(
    (await visitor.next("receipt", (e) => e.commandId === denied.commandId))
      .message,
    /已经有人/,
  );
  await visitor.next("frame", (e) =>
    e.frame.players.some(
      (p) => p.id === hello.you && p.seatId === edit.operation.object.id,
    ),
  );
  const remove = {
    commandId: randomUUID(),
    expectedRevision: 2,
    operation: { type: "remove", objectId: edit.operation.object.id },
  };
  host.send({ type: "edit", edit: remove });
  assert.match(
    (await host.next("error", (e) => e.requestId === remove.commandId)).message,
    /起身/,
  );
  const bundle = ok(
    await req(
      "GET",
      `/physics/scenes/${scene}/export?connectionId=${hello.you}`,
    ),
  );
  const replacement = await req("POST", `/physics/scenes/${scene}/import`, {
    connectionId: hello.you,
    commandId: randomUUID(),
    expectedRevision: 2,
    bundle,
  });
  assert.equal(replacement.statusCode, 422);
  assert.match(replacement.json().error.message, /起身/);
  host.ws.close();
  await host.closed;
  await visitor.next(
    "frame",
    (e) => !e.frame.players.some((p) => p.id === hello.you),
  );
  const sit = command(2);
  visitor.send({ type: "command", command: sit });
  assert.equal(
    (await visitor.next("receipt", (e) => e.commandId === sit.commandId)).ok,
    true,
  );
  const stand = command(3, "stand");
  visitor.send({ type: "command", command: stand });
  assert.equal(
    (await visitor.next("receipt", (e) => e.commandId === stand.commandId)).ok,
    true,
  );
  await visitor.next("frame", (e) =>
    e.frame.players.some(
      (p) => p.id === visitorHello.you && p.seatId === null && !p.seated,
    ),
  );
  const again = command(4);
  visitor.send({ type: "command", command: again });
  assert.equal(
    (await visitor.next("receipt", (e) => e.commandId === again.commandId)).ok,
    true,
  );
  ok(
    await req("PUT", `/physics/worlds/${world.id}/sharing`, {
      expectedRevision: sharing.accessRevision,
      sharing: "private",
      interactive: false,
    }),
  );
  await visitor.closed;
  const rejoined = await connect(scene),
    restored = await rejoined.next("welcome");
  assert.equal(restored.frame.players[0].seatId, null);
  assert.deepEqual(
    restored.scene.definitions.find((d) => d.id === creation.definition.id)
      .seat,
    creation.definition.seat,
  );
  const after = command(1);
  rejoined.send({ type: "command", command: after });
  assert.equal(
    (await rejoined.next("receipt", (e) => e.commandId === after.commandId)).ok,
    true,
  );
  rejoined.ws.close();
  await rejoined.closed;
});

test("rate-limited layout writes identify the rejected command so editors can retry", async () => {
  owner = await login();
  const world = await create(),
    host = await connect(world.scenes[0].id);
  await host.next("welcome");
  for (let i = 0; i < 6; i++)
    host.send({
      type: "editLease",
      action: "acquire",
      requestId: randomUUID(),
    });
  const edit = {
    commandId: randomUUID(),
    expectedRevision: 1,
    operation: { type: "remove", objectId: randomUUID() },
  };
  host.send({ type: "edit", edit });
  const rejected = await host.next(
    "error",
    (e) => e.requestId === edit.commandId,
  );
  assert.equal(rejected.code, "RATE_LIMIT");
  host.ws.close();
  await host.closed;
});

test("registered scenes open idempotently and isolate leases, layouts, checkpoints and shared access", async () => {
  owner = await login();
  const world = await create(),
    playground = world.scenes[0].id;
  assert.equal(world.scenes[0].key, "playground");
  const path = `/physics/worlds/${world.id}/scenes/building-yard`;
  assert.equal((await req("POST", path, {}, guest)).statusCode, 404);
  assert.equal((await req("POST", path, {}, "")).statusCode, 401);
  assert.equal(
    (await req("POST", `/physics/worlds/${world.id}/scenes/not-registered`, {}))
      .statusCode,
    404,
  );
  const results = await Promise.all([
    req("POST", path, {}),
    req("POST", path, {}),
  ]);
  const a = ok(results[0]),
    b = ok(results[1]);
  assert.equal(a.scenes.length, 2);
  assert.deepEqual(
    a.scenes.map((s) => s.id),
    b.scenes.map((s) => s.id),
  );
  const yard = a.scenes.find((s) => s.key === "building-yard").id;
  const host = await connect(playground),
    builder = await connect(yard);
  const ph = await host.next("welcome"),
    yh = await builder.next("welcome");
  assert.equal(yh.scene.template.id, "core:building-yard");
  assert.equal(yh.scene.objects.length, 0);
  assert.equal(yh.scene.terrain.length, 1);
  assert.equal(yh.scene.template.version, 2);
  await acquire(host);
  await acquire(builder);
  const edit = placeBlock();
  edit.operation.object.position.x = 18;
  builder.send({ type: "edit", edit });
  await builder.next("edited", (e) => e.commandId === edit.commandId);
  const rows = (
    await pool.query(
      "SELECT id,layout_revision,checkpoint_revision,layout FROM physics_scenes WHERE world_id=$1 ORDER BY scene_key",
      [world.id],
    )
  ).rows;
  assert.equal(rows.find((r) => r.id === playground).layout_revision, 1);
  assert.equal(rows.find((r) => r.id === yard).layout_revision, 2);
  assert.equal(rows.find((r) => r.id === playground).checkpoint_revision, 0);
  assert.equal(rows.find((r) => r.id === yard).checkpoint_revision, 1);
  const pack = ok(
    await req("GET", `/physics/scenes/${yard}/export?connectionId=${yh.you}`),
  );
  const rejected = await req("POST", `/physics/scenes/${playground}/import`, {
    connectionId: ph.you,
    commandId: randomUUID(),
    expectedRevision: 1,
    bundle: pack,
  });
  assert.equal(rejected.json().error.code, "INVALID_BUNDLE", rejected.body);
  const targetWorld = await create();
  const targetMeta = ok(
    await req(
      "POST",
      `/physics/worlds/${targetWorld.id}/scenes/building-yard`,
      {},
    ),
  );
  const targetId = targetMeta.scenes.find((s) => s.key === "building-yard").id;
  const target = await connect(targetId),
    th = await target.next("welcome");
  await acquire(target);
  const bad = structuredClone(pack);
  bad.scene.terrain[0].heights[0] = 1;
  assert.equal(
    (
      await req("POST", `/physics/scenes/${targetId}/import`, {
        connectionId: th.you,
        commandId: randomUUID(),
        expectedRevision: 1,
        bundle: bad,
      })
    ).json().error.code,
    "INVALID_BUNDLE",
  );
  ok(
    await req("POST", `/physics/scenes/${targetId}/import`, {
      connectionId: th.you,
      commandId: randomUUID(),
      expectedRevision: 1,
      bundle: pack,
    }),
  );
  const imported = (
    await pool.query("SELECT layout FROM physics_scenes WHERE id=$1", [
      targetId,
    ])
  ).rows[0].layout;
  assert.deepEqual(imported.terrain, th.scene.terrain);
  assert.equal(imported.objects.length, 1);
  assert.notEqual(
    imported.objects.find((o) => !o.infrastructureKey).id,
    edit.operation.object.id,
  );
  const shared = ok(
    await req("PUT", `/physics/worlds/${world.id}/sharing`, {
      expectedRevision: 1,
      sharing: "link",
      interactive: false,
    }),
  );
  const visitorMeta = ok(
    await req(
      "GET",
      `/physics/worlds/${world.id}?t=${shared.shareToken}`,
      undefined,
      guest,
    ),
  );
  assert.equal(visitorMeta.scenes.length, 2);
  const visitor = await connect(yard, guest, shared.shareToken);
  const vh = await visitor.next("welcome");
  assert.equal(vh.scene.objects.length, 1);
  assert.equal(vh.scene.id, yard);
  ok(
    await req("PUT", `/physics/worlds/${world.id}/sharing`, {
      expectedRevision: 2,
      sharing: "private",
      interactive: false,
    }),
  );
  assert.equal((await visitor.closed).code, 4403);
  for (const socket of [host, builder, target]) {
    socket.ws.close();
    await socket.closed;
  }
  const rejoin = await connect(yard),
    rh = await rejoin.next("welcome");
  assert.equal(
    rh.scene.objects.find((o) => o.id === edit.operation.object.id).position.x,
    18,
  );
  rejoin.ws.close();
  await rejoin.closed;
});

test("pre-release scene reset returns paid inventory while retaining accounts, balances and authored assets", async () => {
  owner = await login();
  const user = await fundTestWallet();
  const purchase = ok(
    await req("POST", "/shop/purchase", {
      itemId: "oak-table",
      idempotencyKey: randomUUID(),
    }),
  );
  const current = await create(),
    oldId = randomUUID(),
    sceneId = randomUUID();
  const document = ok(
    await req("POST", "/physics/texts", {
      id: randomUUID(),
      expectedVersion: 0,
      idempotencyKey: randomUUID(),
      document: { title: "保留正文", text: "不属于世界重置范围" },
    }),
  );
  const { readFile } = await import("node:fs/promises");
  const migration = await readFile(
    new URL(
      "../../../packages/database/migrations/0029_physics_scene_templates.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(
      "ALTER TABLE physics_scenes DROP CONSTRAINT physics_scene_template_identity",
    );
    await c.query(
      "INSERT INTO physics_worlds(id,owner_id,name) VALUES($1,$2,'旧试验场')",
      [oldId, user.id],
    );
    await c.query(
      "INSERT INTO physics_scenes(id,world_id,scene_key,layout) SELECT $1,$2,'island',layout-'template' FROM physics_scenes WHERE id=$3",
      [sceneId, oldId, current.scenes[0].id],
    );
    await c.query("UPDATE shop_furniture SET physics_scene_id=$1 WHERE id=$2", [
      sceneId,
      purchase.instanceId,
    ]);
    await c.query(migration);
    assert.equal(
      (await c.query("SELECT 1 FROM physics_worlds WHERE id=$1", [oldId]))
        .rowCount,
      0,
    );
    assert.equal(
      (await c.query("SELECT 1 FROM physics_scenes WHERE id=$1", [sceneId]))
        .rowCount,
      0,
    );
    assert.equal(
      (await c.query("SELECT 1 FROM physics_worlds WHERE id=$1", [current.id]))
        .rowCount,
      1,
    );
    assert.equal(
      (
        await c.query(
          "SELECT physics_scene_id FROM shop_furniture WHERE id=$1",
          [purchase.instanceId],
        )
      ).rows[0].physics_scene_id,
      null,
    );
    assert.equal(
      (
        await c.query("SELECT credits FROM credit_wallets WHERE user_id=$1", [
          user.id,
        ])
      ).rows[0].credits,
      900,
    );
    assert.equal(
      (
        await c.query(
          "SELECT 1 FROM physics_text_versions WHERE document_id=$1",
          [document.id],
        )
      ).rowCount,
      1,
    );
    assert.equal(
      (await c.query("SELECT 1 FROM users WHERE id=$1", [user.id])).rowCount,
      1,
    );
  } finally {
    await c.query("ROLLBACK");
    c.release();
  }
});

test("mechanism links commit atomically, share authoritative switch state and survive portable scene replacement", async () => {
  owner = await login();
  const world = await create();
  const meta = ok(
    await req("POST", `/physics/worlds/${world.id}/scenes/building-yard`, {}),
  );
  const sceneId = meta.scenes.find((s) => s.key === "building-yard").id;
  const host = await connect(sceneId),
    hello = await host.next("welcome");
  await acquire(host);
  const catalog = ok(await req("GET", "/physics/catalog"));
  let revision = 1;
  async function edit(operation) {
    const request = {
      commandId: randomUUID(),
      expectedRevision: revision,
      operation,
    };
    host.send({ type: "edit", edit: request });
    await host.next("edited", (e) => e.commandId === request.commandId);
    revision++;
    await new Promise((r) => setTimeout(r, 250));
    return request;
  }
  const sw = randomUUID(),
    door = randomUUID();
  for (const [id, definitionId, position] of [
    [sw, "core:switch", { x: 0, y: 0, z: 5 }],
    [door, "core:door", { x: 4, y: 0, z: 4 }],
  ])
    await edit(
      placeAsset(
        catalog.items.find((d) => d.id === definitionId),
        id,
        position,
      ).operation,
    );
  const link = {
    id: randomUUID(),
    from: { objectId: sw, port: "signal" },
    to: { objectId: door, port: "open" },
  };
  const added = await edit({ type: "link", link });
  host.send({ type: "edit", edit: added });
  await host.next("edited", (e) => e.commandId === added.commandId);
  assert.equal(
    (
      await pool.query(
        "SELECT layout->'links' AS links FROM physics_scenes WHERE id=$1",
        [sceneId],
      )
    ).rows[0].links.length,
    1,
  );
  const sharing = ok(
    await req("PUT", `/physics/worlds/${world.id}/sharing`, {
      expectedRevision: 1,
      sharing: "link",
      interactive: false,
    }),
  );
  const viewer = await connect(sceneId, guest, sharing.shareToken);
  await viewer.next("welcome");
  const toggle = {
    type: "toggle",
    objectId: sw,
    commandId: randomUUID(),
    layoutRevision: revision,
    sequence: 0,
  };
  viewer.send({ type: "command", command: toggle });
  assert.equal(
    (await viewer.next("error", (e) => e.requestId === toggle.commandId)).code,
    "FORBIDDEN",
  );
  host.send({ type: "command", command: toggle });
  assert.equal(
    (await host.next("receipt", (r) => r.commandId === toggle.commandId)).ok,
    true,
  );
  await viewer.next("frame", (e) =>
    e.frame.behaviors?.some((b) => b.id === sw && b.active),
  );
  await host.next("frame", (e) =>
    e.frame.bodies.some((b) => b.id === door && b.position.y > 1),
  );
  const pack = ok(
    await req(
      "GET",
      `/physics/scenes/${sceneId}/export?connectionId=${hello.you}`,
    ),
  );
  assert.deepEqual(pack.checkpoint.switches, [{ id: sw, on: true }]);
  assert.equal(pack.scene.links.length, 1);
  const other = await create(),
    otherMeta = ok(
      await req("POST", `/physics/worlds/${other.id}/scenes/building-yard`, {}),
    );
  const otherId = otherMeta.scenes.find((s) => s.key === "building-yard").id;
  const target = await connect(otherId),
    th = await target.next("welcome");
  await acquire(target);
  const imported = ok(
    await req("POST", `/physics/scenes/${otherId}/import`, {
      connectionId: th.you,
      commandId: randomUUID(),
      expectedRevision: 1,
      bundle: pack,
    }),
  );
  const stored = (
    await pool.query(
      "SELECT layout,checkpoint FROM physics_scenes WHERE id=$1",
      [otherId],
    )
  ).rows[0];
  const mapped = imported.mapping.instances;
  assert.notEqual(stored.layout.links[0].id, link.id);
  assert.equal(stored.layout.links[0].from.objectId, mapped[sw]);
  assert.equal(stored.layout.links[0].to.objectId, mapped[door]);
  assert.deepEqual(stored.checkpoint.switches, [{ id: mapped[sw], on: true }]);
  await edit({ type: "remove", objectId: sw });
  assert.deepEqual(
    (
      await pool.query(
        "SELECT layout->'links' AS links, checkpoint->'switches' AS switches FROM physics_scenes WHERE id=$1",
        [sceneId],
      )
    ).rows[0],
    { links: [], switches: [] },
  );
  for (const c of [host, viewer, target]) {
    c.ws.close();
    await c.closed;
  }
  const again = await connect(otherId),
    welcome = await again.next("welcome");
  assert.equal(
    welcome.frame.behaviors.find((s) => s.id === mapped[sw]).active,
    true,
  );
  again.ws.close();
  await again.closed;
});

test("terrain template reset removes only obsolete yards and returns paid inventory", async () => {
  owner = await login();
  const user = await fundTestWallet();
  const purchase = ok(
    await req("POST", "/shop/purchase", {
      itemId: "oak-table",
      idempotencyKey: randomUUID(),
    }),
  );
  const world = await create();
  const meta = ok(
    await req("POST", `/physics/worlds/${world.id}/scenes/building-yard`, {}),
  );
  const yard = meta.scenes.find((s) => s.key === "building-yard").id;
  const another = await create();
  const current = ok(
    await req("POST", `/physics/worlds/${another.id}/scenes/building-yard`, {}),
  ).scenes.find((s) => s.key === "building-yard").id;
  const { readFile } = await import("node:fs/promises");
  const sql = await readFile(
    new URL(
      "../../../packages/database/migrations/0030_physics_terrain.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(
      "UPDATE physics_scenes SET layout=jsonb_set(layout,'{template,version}','1') WHERE id=$1",
      [yard],
    );
    await c.query("UPDATE shop_furniture SET physics_scene_id=$1 WHERE id=$2", [
      yard,
      purchase.instanceId,
    ]);
    await c.query(sql);
    assert.equal(
      (await c.query("SELECT 1 FROM physics_scenes WHERE id=$1", [yard]))
        .rowCount,
      0,
    );
    for (const id of [world.scenes[0].id, current])
      assert.equal(
        (await c.query("SELECT 1 FROM physics_scenes WHERE id=$1", [id]))
          .rowCount,
        1,
      );
    assert.equal(
      (await c.query("SELECT 1 FROM physics_worlds WHERE id=$1", [world.id]))
        .rowCount,
      1,
    );
    assert.equal(
      (
        await c.query(
          "SELECT physics_scene_id FROM shop_furniture WHERE id=$1",
          [purchase.instanceId],
        )
      ).rows[0].physics_scene_id,
      null,
    );
    assert.equal(
      (
        await c.query("SELECT credits FROM credit_wallets WHERE user_id=$1", [
          user.id,
        ])
      ).rows[0].credits,
      900,
    );
    assert.equal(
      (await c.query("SELECT 1 FROM users WHERE id=$1", [user.id])).rowCount,
      1,
    );
  } finally {
    await c.query("ROLLBACK");
    c.release();
  }
});

test("main island template runs in the authority, saves construction and restores through a same-template bundle", async () => {
  owner = await login();
  const world = await create();
  const opened = ok(
    await req("POST", `/physics/worlds/${world.id}/scenes/island`, {}),
  );
  const sceneId = opened.scenes.find((s) => s.key === "island").id;
  const host = await connect(sceneId),
    hello = await host.next("welcome");
  assert.equal(hello.scene.template.id, "core:island");
  assert.equal(hello.scene.template.version, 1);
  assert.equal(hello.scene.terrain.length, 16);
  assert.equal(
    hello.scene.objects.filter((o) => o.infrastructureKey?.startsWith("house-"))
      .length,
    5,
  );
  await host.next("frame", (e) =>
    e.frame.players.some((p) => p.id === hello.you && p.grounded),
  );
  await acquire(host);
  const edit = placeBlock();
  edit.operation.object.position = { x: -20, y: 6.3, z: 34 };
  host.send({ type: "edit", edit });
  await host.next("edited", (e) => e.commandId === edit.commandId);
  const requestId = randomUUID();
  host.send({ type: "save", requestId });
  await host.next("saved", (e) => e.requestId === requestId);
  const pack = ok(
    await req(
      "GET",
      `/physics/scenes/${sceneId}/export?connectionId=${hello.you}`,
    ),
  );
  assert.equal(
    pack.scene.objects.some((o) => o.id === edit.operation.object.id),
    true,
  );
  const targetWorld = await create();
  const targetMeta = ok(
    await req("POST", `/physics/worlds/${targetWorld.id}/scenes/island`, {}),
  );
  const targetId = targetMeta.scenes.find((s) => s.key === "island").id;
  const target = await connect(targetId),
    targetHello = await target.next("welcome");
  await acquire(target);
  const invalid = structuredClone(pack);
  invalid.scene.definitions[0].parts[0].position.x++;
  assert.equal(
    (
      await req("POST", `/physics/scenes/${targetId}/import`, {
        connectionId: targetHello.you,
        commandId: randomUUID(),
        expectedRevision: 1,
        bundle: invalid,
      })
    ).json().error.code,
    "INVALID_BUNDLE",
  );
  ok(
    await req("POST", `/physics/scenes/${targetId}/import`, {
      connectionId: targetHello.you,
      commandId: randomUUID(),
      expectedRevision: 1,
      bundle: pack,
    }),
  );
  target.ws.close();
  await target.closed;
  const restored = await connect(targetId),
    saved = await restored.next("welcome");
  assert.deepEqual(saved.scene.terrain, hello.scene.terrain);
  assert.equal(
    saved.scene.objects.filter((o) => !o.infrastructureKey).length,
    1,
  );
  assert.equal(
    saved.scene.objects.filter((o) => o.infrastructureKey).length,
    hello.scene.objects.length,
  );
  assert.equal(
    (await pool.query("SELECT 1 FROM worlds WHERE id=$1", [world.id])).rowCount,
    0,
  );
  restored.ws.close();
  host.ws.close();
  await Promise.all([restored.closed, host.closed]);
});

for (const key of ["garden", "nursery"])
  test(`${key} growth is owned, replay-safe, broadcast and preserved in portable scenes`, async () => {
    owner = await login();
    const world = await create();
    const meta = ok(
      await req("POST", `/physics/worlds/${world.id}/scenes/${key}`, {}),
    );
    const sceneId = meta.scenes.find((s) => s.key === key).id;
    const host = await connect(sceneId),
      hello = await host.next("welcome");
    const plant = hello.scene.objects.find(
      (o) => o.definitionId === "core:plant-daisy-1",
    );
    const edit = {
      commandId: randomUUID(),
      expectedRevision: 1,
      operation: { type: "grow", objectId: plant.id },
    };
    host.send({ type: "edit", edit });
    assert.equal(
      (await host.next("error", (e) => e.requestId === edit.commandId)).code,
      "EDIT_LEASE_LOST",
    );
    await acquire(host);
    const sharing = ok(
      await req("PUT", `/physics/worlds/${world.id}/sharing`, {
        expectedRevision: 1,
        sharing: "link",
        interactive: true,
      }),
    );
    const visitor = await connect(sceneId, guest, sharing.shareToken);
    await visitor.next("welcome");
    visitor.send({ type: "edit", edit });
    assert.equal(
      (await visitor.next("error", (e) => e.requestId === edit.commandId)).code,
      "FORBIDDEN",
    );
    host.send({ type: "edit", edit });
    await host.next("edited", (e) => e.commandId === edit.commandId);
    const changed = await visitor.next(
      "layout",
      (e) => e.frame.layoutRevision === 2,
    );
    const grown = changed.scene.objects.find((o) => o.id === plant.id);
    assert.equal(grown.definitionId, "core:plant-daisy-2");
    assert.deepEqual(grown.position, plant.position);
    host.send({ type: "edit", edit });
    await host.next("edited", (e) => e.commandId === edit.commandId);
    const row = (
      await pool.query(
        "SELECT layout,layout_revision FROM physics_scenes WHERE id=$1",
        [sceneId],
      )
    ).rows[0];
    assert.equal(row.layout_revision, 2);
    assert.equal(
      row.layout.objects.find((o) => o.id === plant.id).definitionId,
      "core:plant-daisy-2",
    );
    const pack = ok(
      await req(
        "GET",
        `/physics/scenes/${sceneId}/export?connectionId=${hello.you}`,
      ),
    );
    const copy = await create(),
      copyMeta = ok(
        await req("POST", `/physics/worlds/${copy.id}/scenes/${key}`, {}),
      );
    const copyId = copyMeta.scenes.find((s) => s.key === key).id,
      target = await connect(copyId),
      targetHello = await target.next("welcome");
    await acquire(target);
    const input = {
      connectionId: targetHello.you,
      commandId: randomUUID(),
      expectedRevision: 1,
      bundle: pack,
    };
    const forged = structuredClone(input);
    forged.bundle.scene.definitions.find(
      (d) => d.id === "core:plant-daisy-2",
    ).plant.next.id = "core:block";
    assert.equal(
      (await req("POST", `/physics/scenes/${copyId}/import`, forged)).json()
        .error.code,
      "INVALID_BUNDLE",
    );
    ok(await req("POST", `/physics/scenes/${copyId}/import`, input));
    target.ws.close();
    await target.closed;
    const restored = await connect(copyId),
      restoredHello = await restored.next("welcome");
    assert.equal(
      restoredHello.scene.objects.filter(
        (o) => o.definitionId === "core:plant-daisy-2",
      ).length,
      1,
    );
    assert.equal(
      restoredHello.scene.objects.filter((o) => o.infrastructureKey).length,
      hello.scene.objects.filter((o) => o.infrastructureKey).length,
    );
    assert.equal(
      (await pool.query("SELECT 1 FROM worlds WHERE id=$1", [world.id]))
        .rowCount,
      0,
    );
    for (const socket of [host, visitor, restored]) socket.ws.close();
    await Promise.all([host.closed, visitor.closed, restored.closed]);
  });

for (const key of [
  "home",
  "meadow",
  "forest",
  "pond",
  "lab",
  "beach",
  "starlight",
  "mountain",
  "dinosaur",
])
  test(`${key} template opens an authoritative room and survives same-template world transfer`, async () => {
    owner = await login();
    const world = await create();
    const meta = ok(
      await req("POST", `/physics/worlds/${world.id}/scenes/${key}`, {}),
    );
    const sceneId = meta.scenes.find((s) => s.key === key).id;
    const host = await connect(sceneId),
      hello = await host.next("welcome");
    assert.equal(hello.scene.template.id, `core:${key}`);
    await host.next("frame", (e) =>
      e.frame.players.some((p) => p.id === hello.you && p.grounded),
    );
    await acquire(host);
    const pack = ok(
      await req(
        "GET",
        `/physics/scenes/${sceneId}/export?connectionId=${hello.you}`,
      ),
    );
    const copy = await create(),
      copyMeta = ok(
        await req("POST", `/physics/worlds/${copy.id}/scenes/${key}`, {}),
      );
    const copyId = copyMeta.scenes.find((s) => s.key === key).id;
    const target = await connect(copyId),
      targetHello = await target.next("welcome");
    await acquire(target);
    const input = {
      connectionId: targetHello.you,
      commandId: randomUUID(),
      expectedRevision: 1,
      bundle: pack,
    };
    const bad = structuredClone(input);
    bad.bundle.scene.objects.find((o) => o.infrastructureKey).position.x++;
    assert.equal(
      (await req("POST", `/physics/scenes/${copyId}/import`, bad)).json().error
        .code,
      "INVALID_BUNDLE",
    );
    if (key === "beach") {
      const changed = structuredClone(input);
      changed.bundle.scene.definitions.find((d) =>
        d.id.includes("palm"),
      ).parts[0].color = "#123456";
      assert.equal(
        (await req("POST", `/physics/scenes/${copyId}/import`, changed)).json()
          .error.code,
        "INVALID_BUNDLE",
      );
    }
    ok(await req("POST", `/physics/scenes/${copyId}/import`, input));
    target.ws.close();
    await target.closed;
    const restored = await connect(copyId),
      saved = await restored.next("welcome");
    assert.equal(saved.scene.objects.length, hello.scene.objects.length);
    assert.deepEqual(saved.scene.terrain, hello.scene.terrain);
    assert.equal(saved.scene.template.id, `core:${key}`);
    assert.equal(
      (await pool.query("SELECT 1 FROM worlds WHERE id=$1", [world.id]))
        .rowCount,
      0,
    );
    host.ws.close();
    restored.ws.close();
    await Promise.all([host.closed, restored.closed]);
  });

test("account avatar updates reach multiple rooms across API instances and survive rejoin", async () => {
  owner = await login();
  const account = ok(await req("GET", "/auth/me"));
  const initial = ok(await req("GET", "/physics/avatar"));
  assert.equal(initial.revision, 0);
  const world = await create(),
    otherWorld = await create();
  const first = await connect(world.scenes[0].id),
    second = await connect(otherWorld.scenes[0].id);
  const h1 = await first.next("welcome"),
    h2 = await second.next("welcome");
  assert.equal(h1.frame.players[0].appearance.name, account.name);
  const share = ok(
    await req("PUT", `/physics/worlds/${world.id}/sharing`, {
      expectedRevision: 1,
      sharing: "link",
      interactive: false,
    }),
  );
  const guestCookie = await login(),
    visitor = await connect(world.scenes[0].id, guestCookie, share.shareToken);
  const vh = await visitor.next("welcome");
  const other = await createApplication(config);
  const avatar = { form: "catbot", accent: "#6F9FC4", hat: "beret" };
  try {
    const response = await other
      .getHttpAdapter()
      .getInstance()
      .inject({
        method: "PUT",
        url: "/api/physics/avatar",
        headers: { origin, cookie: owner },
        payload: { avatar, expectedRevision: 0 },
      });
    const saved = ok(response);
    assert.equal(saved.revision, 1);
    for (const [socket, id] of [
      [first, h1.you],
      [second, h2.you],
      [visitor, h1.you],
    ]) {
      const frame = await socket.next("frame", (e) =>
        e.frame.players.some((p) => p.id === id && p.appearance.revision === 1),
      );
      assert.equal(
        frame.frame.players.find((p) => p.id === id).appearance.avatar.form,
        "catbot",
      );
    }
    const ownVisitor = (
      await visitor.next("frame", (e) =>
        e.frame.players.some((p) => p.id === vh.you),
      )
    ).frame.players.find((p) => p.id === vh.you);
    assert.equal(ownVisitor.appearance.revision, 0);
    assert.equal(
      ok(await req("GET", "/physics/avatar", undefined, guestCookie)).avatar
        .form,
      "foxbot",
    );
    assert.equal(
      (await req("PUT", "/physics/avatar", { avatar, expectedRevision: 0 }))
        .statusCode,
      409,
    );
    assert.equal(
      (
        await req("PUT", "/physics/avatar", {
          avatar: { ...avatar, hat: "copter" },
          expectedRevision: 1,
        })
      ).statusCode,
      403,
    );
    assert.equal(
      (
        await req("PUT", "/physics/avatar", {
          avatar: { ...avatar, scale: 0 },
          expectedRevision: 1,
        })
      ).statusCode,
      400,
    );
    assert.equal(
      (
        await req(
          "PUT",
          "/physics/avatar",
          { avatar, expectedRevision: 1, userId: account.id },
          guestCookie,
        )
      ).statusCode,
      400,
    );
    assert.equal(
      (await req("GET", "/physics/avatar", undefined, "")).statusCode,
      401,
    );
    first.ws.close();
    await first.closed;
    const reconnect = await connect(world.scenes[0].id),
      hello = await reconnect.next("welcome");
    assert.deepEqual(
      hello.frame.players.find((p) => p.id === hello.you).appearance.avatar,
      saved.avatar,
    );
    reconnect.ws.close();
    await reconnect.closed;
  } finally {
    await other.close();
    for (const socket of [first, second, visitor]) socket.ws.close();
    await Promise.all([first.closed, second.closed, visitor.closed]);
  }
});

test("avatar hats require account inventory and simultaneous saves cannot overwrite one another", async () => {
  owner = await login();
  const account = ok(await req("GET", "/auth/me"));
  await pool.query(
    "INSERT INTO growth_journals(user_id,stars,counts,done,deeds) VALUES($1,5,'{}','{}','[]')",
    [account.id],
  );
  const outfit = { form: "pandabot", accent: "#c989b4", hat: "starcrown" };
  assert.equal(
    (
      await req("PUT", "/physics/avatar", {
        avatar: outfit,
        expectedRevision: 0,
      })
    ).statusCode,
    403,
  );
  const key = randomUUID();
  const bought = ok(
    await req("POST", "/inventory/act", {
      idempotencyKey: key,
      action: { op: "buy", itemId: "hat-starcrown" },
    }),
  );
  assert.equal(bought.stars, 2);
  const responses = await Promise.all([
    req("PUT", "/physics/avatar", { avatar: outfit, expectedRevision: 0 }),
    req("PUT", "/physics/avatar", {
      avatar: { ...outfit, form: "catbot" },
      expectedRevision: 0,
    }),
  ]);
  assert.deepEqual(responses.map((r) => r.statusCode).sort(), [200, 409]);
  assert.equal(ok(await req("GET", "/physics/avatar")).revision, 1);
  const replay = ok(
    await req("POST", "/inventory/act", {
      idempotencyKey: key,
      action: { op: "buy", itemId: "hat-starcrown" },
    }),
  );
  assert.equal(replay.stars, 2);
  assert.equal(
    (
      await pool.query(
        "SELECT count(*) AS n FROM inventory_items WHERE user_id=$1 AND item_id='hat-starcrown'",
        [account.id],
      )
    ).rows[0].n,
    "1",
  );
});

test("concurrent first home entry creates one new-format island and home selection stays account-owned", async () => {
  const cookie = await login(),
    user = ok(await req("GET", "/auth/me", undefined, cookie));
  const homes = await Promise.all(
    Array.from({ length: 4 }, () =>
      req("POST", "/physics/home", {}, cookie).then(ok),
    ),
  );
  assert.equal(new Set(homes.map((h) => h.id)).size, 1);
  const home = homes[0];
  assert.deepEqual(
    home.scenes.map((s) => s.key),
    ["island"],
  );
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS count FROM physics_worlds WHERE owner_id=$1",
        [user.id],
      )
    ).rows[0].count,
    1,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS count FROM worlds WHERE owner_id=$1",
        [user.id],
      )
    ).rows[0].count,
    0,
  );
  const socket = await connect(home.scenes[0].id, cookie);
  assert.equal((await socket.next("welcome")).scene.template.id, "core:island");
  socket.ws.close();
  const another = ok(
    await req(
      "POST",
      "/physics/worlds",
      { id: randomUUID(), name: "第二座家园" },
      cookie,
    ),
    201,
  );
  assert.equal(ok(await req("POST", "/physics/home", {}, cookie)).id, home.id);
  assert.equal(
    ok(await req("POST", "/physics/home", { worldId: another.id }, cookie)).id,
    another.id,
  );
  assert.equal(
    ok(await req("POST", "/physics/home", {}, cookie)).id,
    another.id,
  );
  assert.ok(
    ok(
      await req("GET", `/physics/worlds/${another.id}`, undefined, cookie),
    ).scenes.some((s) => s.key === "island"),
  );
  const racing = ok(
    await req(
      "POST",
      "/physics/worlds",
      { id: randomUUID(), name: "并发开辟" },
      cookie,
    ),
    201,
  );
  const opened = await Promise.all([
    req("POST", "/physics/home", { worldId: racing.id }, cookie),
    req("POST", `/physics/worlds/${racing.id}/scenes/island`, {}, cookie),
  ]);
  for (const response of opened) ok(response);
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS count FROM physics_scenes WHERE world_id=$1 AND scene_key='island'",
        [racing.id],
      )
    ).rows[0].count,
    1,
  );
  const stranger = await login();
  assert.equal(
    (await req("POST", "/physics/home", { worldId: home.id }, stranger))
      .statusCode,
    404,
  );
  assert.equal(
    (
      await req(
        "POST",
        "/physics/home",
        { worldId: home.id, userId: user.id },
        cookie,
      )
    ).statusCode,
    400,
  );
  assert.equal((await req("POST", "/physics/home", {}, "")).statusCode, 401);
});

test("official home and visit OAuth return paths preserve only validated scene and account context", () => {
  const id = randomUUID(),
    token = "a".repeat(32);
  for (const path of [
    `/island?world=${id}`,
    `/garden?world=${id}`,
    `/library?world=${id}`,
    `/visit/${id}?t=${token}`,
    `/visit/${id}/dinosaur?t=${token}`,
    "/worlds",
    "/building-yard",
  ])
    assert.equal(appReturnPath(path), path);
  for (const path of [
    `//evil.test/island?world=${id}`,
    `/island?world=${id}&world=${id}`,
    `/island?world=${id}&t=${token}`,
    `/visit/${id}/unknown?t=${token}`,
    `/visit/${id}/library?t=${token}&next=https://evil.test`,
    `/island?world=nope`,
    `/garden#redirect`,
    `/visit/${id}/island?t=short`,
  ])
    assert.equal(appReturnPath(path), "/island");
});

test("new-world exploration journals keep a stable seed, ownership, replay safety and independent revisions", async () => {
  const cookie = await login(),
    stranger = await login();
  const home = ok(await req("POST", "/physics/home", {}, cookie));
  const path = `/physics/worlds/${home.id}/exploration`;
  const initial = ok(await req("GET", path, undefined, cookie));
  assert.equal(initial.revision, 0);
  assert.equal(initial.state, null);
  assert.equal(
    ok(
      await req(
        "GET",
        `/physics/worlds/${home.id.toUpperCase()}/exploration`,
        undefined,
        cookie,
      ),
    ).seed,
    initial.seed,
  );
  const state = {
    generatorVersion: 2,
    seed: initial.seed,
    position: { chunk: { x: 0, z: 0 }, x: 48, z: 40 },
    explored: [
      { x: 0, z: 0 },
      { x: 0, z: 0 },
    ],
    discoveries: ["wild2:0:0:0:raptor"],
  };
  const save = { revision: 0, mutationId: randomUUID(), state };
  const first = ok(await req("PUT", path, save, cookie));
  assert.equal(first.revision, 1);
  assert.equal(first.state.explored.length, 1);
  assert.deepEqual(ok(await req("PUT", path, save, cookie)), first);
  assert.equal(
    (
      await req(
        "PUT",
        path,
        {
          ...save,
          state: { ...state, position: { ...state.position, x: 49 } },
        },
        cookie,
      )
    ).statusCode,
    409,
  );
  const race = await Promise.all(
    [50, 51].map((x) =>
      req(
        "PUT",
        path,
        {
          revision: 1,
          mutationId: randomUUID(),
          state: { ...state, position: { ...state.position, x } },
        },
        cookie,
      ),
    ),
  );
  assert.deepEqual(race.map((r) => r.statusCode).sort(), [200, 409]);
  assert.equal(ok(await req("GET", path, undefined, cookie)).revision, 2);
  assert.equal(
    (
      await req(
        "PUT",
        path,
        {
          revision: 2,
          mutationId: randomUUID(),
          state: { ...state, seed: state.seed + 1 },
        },
        cookie,
      )
    ).statusCode,
    400,
  );
  assert.equal((await req("GET", path, undefined, stranger)).statusCode, 404);
  assert.equal((await req("PUT", path, save, stranger)).statusCode, 404);
  assert.equal((await req("GET", path, undefined, "")).statusCode, 401);
  assert.equal(
    (await req("GET", `/worlds/${home.id}/exploration`, undefined, cookie))
      .statusCode,
    404,
  );
  assert.deepEqual(
    ok(await req("GET", `/physics/worlds/${home.id}`, undefined, cookie))
      .scenes,
    home.scenes,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS count FROM world_explorations WHERE world_id=$1",
        [home.id],
      )
    ).rows[0].count,
    0,
  );
  const second = ok(
    await req(
      "POST",
      "/physics/worlds",
      { id: randomUUID(), name: "另一座岛" },
      cookie,
    ),
    201,
  );
  assert.notEqual(
    ok(
      await req(
        "GET",
        `/physics/worlds/${second.id}/exploration`,
        undefined,
        cookie,
      ),
    ).seed,
    initial.seed,
  );
  assert.equal(
    appReturnPath(`/dinosaur/explore?world=${home.id}`),
    `/dinosaur/explore?world=${home.id}`,
  );
});

test("standalone activities preserve safe OAuth return paths and reject queued events under a different account", async () => {
  const cookie = await login(),
    other = await login();
  const account = ok(await req("GET", "/auth/me", undefined, cookie));
  const action = {
    accountId: account.id,
    idempotencyKey: randomUUID(),
    action: { op: "event", type: "book.opened", detail: "qianziwen" },
  };
  assert.equal(
    (await req("POST", "/inventory/act", action, other)).statusCode,
    409,
  );
  const result = ok(await req("POST", "/inventory/act", action, cookie), 200);
  assert.deepEqual(
    ok(await req("POST", "/inventory/act", action, cookie), 200),
    result,
  );
  const world = randomUUID();
  for (const path of [
    "/books",
    "/books/qianziwen",
    "/studio",
    `/books/qianziwen?world=${world}&scene=library`,
    `/studio?world=${world}&scene=garden`,
  ])
    assert.equal(appReturnPath(path), path);
  for (const path of [
    "/books?scene=library",
    `/studio?world=${world}&scene=nope`,
    `/books?world=${world}&world=${world}`,
    "/studio?next=https://evil.test",
    "/books/%2f%2fevil.test",
  ])
    assert.equal(appReturnPath(path), "/island");
});

test("studio tasks persist ownership, resume from the account list and cache completed results", async () => {
  const { createServer } = await import("node:http");
  const taskId = `task_${randomUUID()}`;
  let calls = 0;
  const upstream = createServer((request, response) => {
    calls++;
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify(
        request.method === "POST"
          ? { task_id: taskId, status: "pending" }
          : {
              status: "completed",
              image_url: "https://example.com/generated.png",
            },
      ),
    );
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  let studio;
  try {
    studio = await createApplication({
      ...config,
      aiai: {
        baseUrl: `http://127.0.0.1:${upstream.address().port}`,
        apiKey: "test-only",
        imageModel: "test-image",
        videoModel: "test-video",
      },
    });
    await studio.init();
    const server = studio.getHttpAdapter().getInstance();
    await server.ready();
    const call = (method, url, payload, cookie = owner) =>
      server.inject({
        method,
        url: `/api${url}`,
        headers: { origin, cookie },
        ...(payload === undefined ? {} : { payload }),
      });
    const started = ok(
      await call("POST", "/studio/tasks", {
        kind: "image",
        prompt: "新家园中的狐狸",
      }),
      201,
    );
    assert.equal(started.taskId, taskId);
    const list = ok(await call("GET", "/studio/tasks"));
    assert.equal(
      list.tasks.find((t) => t.task.taskId === taskId).prompt,
      "新家园中的狐狸",
    );
    assert.equal(
      ok(await call("GET", "/studio/tasks", undefined, guest)).tasks.some(
        (t) => t.task.taskId === taskId,
      ),
      false,
    );
    assert.equal(
      (await call("GET", `/studio/tasks/image/${taskId}`, undefined, guest))
        .statusCode,
      404,
    );
    assert.equal(
      (await call("GET", `/studio/tasks/video/${taskId}`)).statusCode,
      404,
    );
    assert.equal(calls, 1);
    const done = ok(await call("GET", `/studio/tasks/image/${taskId}`));
    assert.equal(done.status, "succeeded");
    assert.equal(done.taskId, taskId);
    assert.deepEqual(
      ok(await call("GET", `/studio/tasks/image/${taskId}`)),
      done,
    );
    assert.equal(calls, 2);
    assert.equal(
      ok(await call("GET", "/studio/tasks")).tasks.find(
        (t) => t.task.taskId === taskId,
      ).task.status,
      "succeeded",
    );
  } finally {
    await studio?.close();
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test("published places follow account installation and withdrawal without creating a legacy world", async () => {
  const cookie = await login(),
    other = await login();
  const me = ok(await req("GET", "/auth/me", undefined, cookie));
  const id = `place-${randomUUID().slice(0, 8)}`;
  const definition = {
    id,
    name: "实体花园",
    tagline: "测试",
    accent: "#778855",
    ground: { shape: "disc", size: 60, color: "#aabb88" },
    sky: { day: "#aabbcc", night: "#123456", stars: 100 },
  };
  await pool.query(
    "INSERT INTO content_items(id,kind,status,latest_version,definition) VALUES($1,'place','published',1,$2)",
    [id, definition],
  );
  await pool.query(
    "INSERT INTO content_versions(item_id,version,definition) VALUES($1,1,$2)",
    [id, definition],
  );
  try {
    assert.equal(
      (await req("GET", "/content/places", undefined, "")).statusCode,
      401,
    );
    assert.equal(
      ok(await req("GET", "/content/places", undefined, cookie)).places.some(
        (p) => p.id === id,
      ),
      false,
    );
    await pool.query(
      "INSERT INTO island_installs(user_id,item_id,version) VALUES($1,$2,1)",
      [me.id, id],
    );
    assert.equal(
      ok(await req("GET", "/content/places", undefined, cookie)).places.some(
        (p) => p.id === id,
      ),
      true,
    );
    assert.equal(
      ok(await req("GET", "/content/places", undefined, other)).places.some(
        (p) => p.id === id,
      ),
      false,
    );
    const visitPath = `/physics/activities/places/${id}`;
    ok(await req("POST", visitPath, { accountId: me.id }, cookie));
    ok(await req("POST", visitPath, { accountId: me.id }, cookie));
    assert.equal(
      ok(await req("GET", "/inventory", undefined, cookie)).counts[
        `scene.visited:${id}`
      ],
      1,
    );
    assert.equal(
      (await req("POST", visitPath, { accountId: randomUUID() }, cookie))
        .statusCode,
      409,
    );
    await pool.query(
      "DELETE FROM island_installs WHERE user_id=$1 AND item_id=$2",
      [me.id, id],
    );
    assert.equal(
      ok(await req("GET", "/content/places", undefined, cookie)).places.some(
        (p) => p.id === id,
      ),
      false,
    );
    assert.equal(
      (
        await pool.query("SELECT count(*) FROM worlds WHERE owner_id=$1", [
          me.id,
        ])
      ).rows[0].count,
      "0",
    );
    const path = `/place/${id}?world=${randomUUID()}&scene=garden`;
    assert.equal(appReturnPath(path), path);
    for (const invalid of [
      `${path}&t=secret`,
      `${path}&scene=island`,
      "/place/a",
      "/place/%2f%2fevil.test",
      "/place/quiet?scene=garden",
    ])
      assert.equal(appReturnPath(invalid), "/island");
  } finally {
    await pool.query("DELETE FROM island_installs WHERE item_id=$1", [id]);
    await pool.query("DELETE FROM content_versions WHERE item_id=$1", [id]);
    await pool.query("DELETE FROM content_items WHERE id=$1", [id]);
  }
});

test("published place forage uses the server spot catalog with cooldowns, receipts and installed cards", async () => {
  owner = await login();
  const me = ok(await req("GET", "/auth/me")),
    outsider = await login();
  const id = `field-${randomUUID().slice(0, 8)}`,
    cardId = `card-${randomUUID().slice(0, 8)}`,
    previousCards = process.env.KNOWLEDGE_CARDS_ENABLED;
  const definition = {
    id,
    name: "拾取小天地",
    tagline: "走到树下捡点小物件",
    eyebrow: "A FIELD DAY",
    accent: "#778855",
    ground: { shape: "disc", size: 40, color: "#aabb88" },
    sky: { day: "#aabbcc", night: "#123456", stars: 100 },
    props: [
      { kind: "tree", x: -7, z: -6, scale: 1 },
      { kind: "pond", x: 1, z: -10, scale: 1 },
    ],
  };
  const path = `/physics/activities/places/${id}/forage`;
  try {
    assert.equal(
      (await req("GET", `${path}?accountId=${me.id}`)).statusCode,
      404,
    );
    for (const [sql, args] of [
      [
        "INSERT INTO content_items(id,kind,status,latest_version,definition) VALUES($1,'place','published',1,$2)",
        [id, definition],
      ],
      [
        "INSERT INTO content_versions(item_id,version,definition) VALUES($1,1,$2)",
        [id, definition],
      ],
      ["INSERT INTO island_installs(user_id,item_id,version) VALUES($1,$2,1)", [me.id, id]],
    ])
      await pool.query(sql, args);
    const offers = ok(await req("GET", `${path}?accountId=${me.id}`));
    assert.ok(offers.spots.length > 0);
    assert.ok(
      offers.spots.every(
        (s) => s.readyAt === 0 && s.claimId && /^place-\d+$/.test(s.id),
      ),
    );
    for (const kind of offers.spots.map((s) => s.kind))
      assert.ok(["petal", "pebble", "pinecone", "shell"].includes(kind));
    assert.deepEqual(
      ok(await req("GET", `${path}?accountId=${me.id}`)).spots,
      offers.spots,
    );
    assert.equal(
      (await req("GET", `${path}?accountId=${randomUUID()}`)).statusCode,
      409,
    );
    const target = offers.spots[0],
      claim = { accountId: me.id, spotId: target.id, claimId: target.claimId };
    // A spot outside the catalog breaks the claim chain first; only a fully
    // self-derived receipt would reach the catalog check.
    assert.equal(
      (await req("POST", path, { ...claim, spotId: "forged" })).json().error
        .code,
      "FORAGE_CHANGED",
    );
    assert.equal(
      (await req("POST", path, { ...claim, claimId: randomUUID() })).json()
        .error.code,
      "FORAGE_CHANGED",
    );
    assert.equal(
      (await req("POST", path, claim, outsider)).statusCode,
      409,
    );
    const receipt = ok(await req("POST", path, claim));
    assert.equal(receipt.itemId, target.kind);
    assert.ok(receipt.readyAt > Date.now() + 170000);
    const count = () =>
      req("GET", "/inventory").then((r) => ok(r).collected[target.kind]);
    assert.equal(await count(), 1);
    assert.deepEqual(ok(await req("POST", path, claim)), receipt);
    assert.equal(await count(), 1);
    const next = ok(await req("GET", `${path}?accountId=${me.id}`)).spots.find(
      (s) => s.id === target.id,
    );
    assert.notEqual(next.claimId, target.claimId);
    assert.ok(next.readyAt > Date.now() + 150000);
    assert.equal(
      (await req("POST", path, { ...claim, claimId: next.claimId })).json()
        .error.code,
      "FORAGE_COOLDOWN",
    );
    await pool.query(
      "UPDATE physics_place_forage_claims SET ready_at=now()-interval '1 second' WHERE user_id=$1 AND place_id=$2",
      [me.id, id],
    );
    const second = ok(
      await req("POST", path, { ...claim, claimId: next.claimId }),
    );
    assert.equal(second.itemId, receipt.itemId);
    assert.equal(await count(), 2);
    const sceneClaims = await pool.query(
      "SELECT count(*) FROM physics_forage_claims WHERE user_id=$1",
      [me.id],
    );
    assert.equal(sceneClaims.rows[0].count, "0");
    process.env.KNOWLEDGE_CARDS_ENABLED = "true";
    const card = {
      id: cardId,
      subject: "forage:petal",
      title: "岛主的田野图鉴",
      subtitle: "自定义图鉴",
      taxa: { phylum: "", class: "", order: "", family: "" },
      facts: [],
      look: "看看花瓣的纹路。",
    };
    await pool.query(
      "INSERT INTO content_items(id,kind,status,latest_version,definition) VALUES($1,'card','published',1,$2)",
      [cardId, card],
    );
    await pool.query(
      "INSERT INTO content_versions(item_id,version,definition) VALUES($1,1,$2)",
      [cardId, card],
    );
    await pool.query(
      "INSERT INTO island_installs(user_id,item_id,version) VALUES($1,$2,1)",
      [me.id, cardId],
    );
    const cards = ok(
      await req("GET", `/physics/activities/places/${id}/cards?accountId=${me.id}`),
    );
    assert.equal(cards.cards.find((c) => c.id === cardId).title, card.title);
    assert.equal(
      (
        await req(
          "GET",
          `/physics/activities/places/${id}/cards?accountId=${randomUUID()}`,
        )
      ).statusCode,
      409,
    );
    const stranger = ok(await req("GET", "/auth/me", undefined, outsider));
    assert.equal(
      (
        await req(
          "GET",
          `/physics/activities/places/${id}/cards?accountId=${stranger.id}`,
          undefined,
          outsider,
        )
      ).statusCode,
      404,
    );
    process.env.KNOWLEDGE_CARDS_ENABLED = "false";
    assert.equal(
      (
        await req(
          "GET",
          `/physics/activities/places/${id}/cards?accountId=${me.id}`,
        )
      ).statusCode,
      403,
    );
    await pool.query(
      "DELETE FROM island_installs WHERE user_id=$1 AND item_id=$2",
      [me.id, id],
    );
    assert.equal(
      (await req("GET", `${path}?accountId=${me.id}`)).statusCode,
      404,
    );
    assert.equal(
      (await req("POST", path, { ...claim, claimId: next.claimId })).statusCode,
      404,
    );
  } finally {
    process.env.KNOWLEDGE_CARDS_ENABLED = previousCards;
    for (const item of [id, cardId]) {
      await pool.query("DELETE FROM island_installs WHERE item_id=$1", [item]);
      await pool.query("DELETE FROM content_versions WHERE item_id=$1", [item]);
      await pool.query("DELETE FROM content_items WHERE id=$1", [item]);
    }
  }
});

test("exploration forage regenerates the same chunks per world with scoped receipts and cooldowns", async () => {
  owner = await login();
  const me = ok(await req("GET", "/auth/me")),
    stranger = await login();
  const home = ok(await req("POST", "/physics/home", {})),
    path = `/physics/worlds/${home.id}/exploration/forage`;
  try {
    assert.equal(
      (
        await req(
          "GET",
          `${path}?accountId=${me.id}&chunk=not-a-chunk`,
        )
      ).statusCode,
      400,
    );
    assert.equal(
      (await req("GET", `${path}?accountId=${randomUUID()}&chunk=0,0`))
        .statusCode,
      409,
    );
    const strangerId = ok(
      await req("GET", "/auth/me", undefined, stranger),
    ).id;
    assert.equal(
      (
        await req(
          "GET",
          `${path}?accountId=${strangerId}&chunk=0,0`,
          undefined,
          stranger,
        )
      ).statusCode,
      404,
    );
    // Find a settled ring with spots; the world has plenty more.
    let chunk = "",
      available = null;
    for (const candidate of ["0,0", "2,2", "3,1", "-2,3", "4,4"]) {
      const offers = ok(
        await req("GET", `${path}?accountId=${me.id}&chunk=${candidate}`),
      );
      if (offers.spots.length > 0) {
        chunk = candidate;
        available = offers;
        break;
      }
    }
    assert.ok(available, "no forage spots found in candidate chunks");
    assert.ok(available.spots.length <= 24);
    assert.ok(
      available.spots.every(
        (s) =>
          /^wfind:-?\d+:-?\d+:[01]$/.test(s.id) &&
          s.readyAt === 0 &&
          s.claimId &&
          ["petal", "pinecone", "mushroom", "pebble"].includes(s.kind),
      ),
    );
    assert.deepEqual(
      ok(await req("GET", `${path}?accountId=${me.id}&chunk=${chunk}`)).spots,
      available.spots,
    );
    const target = available.spots[0],
      claim = { accountId: me.id, spotId: target.id, claimId: target.claimId };
    assert.equal(
      (await req("POST", path, { ...claim, spotId: "wfind:9:9:9" })).json()
        .error.code,
      "FORAGE_CHANGED",
    );
    const receipt = ok(await req("POST", path, claim));
    assert.equal(receipt.itemId, target.kind);
    assert.ok(receipt.readyAt > Date.now() + 170000);
    const count = () =>
      req("GET", "/inventory").then((r) => ok(r).collected[target.kind]);
    assert.equal(await count(), 1);
    assert.deepEqual(ok(await req("POST", path, claim)), receipt);
    assert.equal(await count(), 1);
    const next = ok(
      await req("GET", `${path}?accountId=${me.id}&chunk=${chunk}`),
    ).spots.find((s) => s.id === target.id);
    assert.notEqual(next.claimId, target.claimId);
    assert.ok(next.readyAt > Date.now() + 150000);
    assert.equal(
      (await req("POST", path, { ...claim, claimId: next.claimId })).json()
        .error.code,
      "FORAGE_COOLDOWN",
    );
    await pool.query(
      "UPDATE physics_exploration_forage_claims SET ready_at=now()-interval '1 second' WHERE user_id=$1 AND world_id=$2",
      [me.id, home.id],
    );
    const second = ok(
      await req("POST", path, { ...claim, claimId: next.claimId }),
    );
    assert.equal(second.itemId, receipt.itemId);
    assert.equal(await count(), 2);
    for (const table of [
      "physics_forage_claims",
      "physics_place_forage_claims",
    ])
      assert.equal(
        (
          await pool.query(`SELECT count(*) FROM ${table} WHERE user_id=$1`, [
            me.id,
          ])
        ).rows[0].count,
        "0",
      );
  } finally {
    await pool.query(
      "DELETE FROM physics_exploration_forage_claims WHERE user_id=$1",
      [me.id],
    );
  }
});

test("resident deep chat streams through the speaking-entities flag and keeps account memory", async () => {
  const { createServer } = await import("node:http");
  owner = await login();
  // The shared app has no LLM configured, so resident chat stops there first.
  assert.equal(
    (
      await req("POST", "/npc/chat", {
        speakerId: "resident:团团",
        message: "你好",
      })
    ).json().error.code,
    "INTELLIGENCE_NOT_CONFIGURED",
  );
  const upstream = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const { messages } = JSON.parse(body);
      assert.match(messages[0].content, /团团/);
      assert.match(messages[0].content, /熊猫/);
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write('data: {"choices":[{"delta":{"content":"团"}}]}\n\n');
      response.write('data: {"choices":[{"delta":{"content":"团"}}]}\n\n');
      response.write('data: {"choices":[{"finish_reason":"stop"}]}\n\n');
      response.write("data: [DONE]\n\n");
      response.end();
    });
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const previous = process.env.SPEAKING_ENTITIES_ENABLED;
  process.env.SPEAKING_ENTITIES_ENABLED = "true";
  let app;
  try {
    app = await createApplication({
      ...config,
      llm: {
        baseUrl: `http://127.0.0.1:${upstream.address().port}`,
        apiKey: "test-key",
        model: "test-model",
        ttsModel: "test-tts",
        ttsVoice: null,
      },
    });
    // A listening server keeps cookie parsing and sessions working.
    await app.listen(0, "127.0.0.1");
    const server = app.getHttpAdapter().getInstance();
    const call = (method, url, payload, cookie) =>
      server.inject({
        method,
        url: `/api${url}`,
        headers: { origin, ...(cookie ? { cookie } : {}) },
        ...(payload === undefined ? {} : { payload }),
      });
    assert.equal(
      (
        await call("POST", "/npc/chat", {
          speakerId: "resident:团团",
          message: "你好",
        })
      ).statusCode,
      401,
    );
    const login = await call(
      "POST",
      "/auth/development",
      { name: `npc_${randomUUID().slice(0, 10)}` },
      "",
    );
    // light-my-request folds a single Set-Cookie into a plain string.
    const setCookie = login.headers["set-cookie"],
      cookie = (Array.isArray(setCookie) ? setCookie[0] : setCookie).split(
        ";",
      )[0],
      me = (await call("GET", "/auth/me", undefined, cookie)).json();
    // The same app with the flag switched dark refuses resident speakers.
    process.env.SPEAKING_ENTITIES_ENABLED = "false";
    assert.equal(
      (
        await call("POST", "/npc/chat", {
          speakerId: "resident:团团",
          message: "你好",
        }, cookie)
      ).json().error.code,
      "FEATURE_DISABLED",
    );
    process.env.SPEAKING_ENTITIES_ENABLED = "true";
    assert.equal(
      (
        await call(
          "POST",
          "/npc/chat",
          { speakerId: "resident:陌生人", message: "你好" },
          cookie,
        )
      ).json().error.code,
      "NPC_NOT_FOUND",
    );
    assert.equal(
      (
        await call(
          "POST",
          "/npc/chat",
          { speakerId: "resident:团团", message: "" },
          cookie,
        )
      ).statusCode,
      400,
    );
    const chat = await call(
      "POST",
      "/npc/chat",
      { speakerId: "resident:团团", message: "你好呀" },
      cookie,
    );
    assert.equal(chat.statusCode, 200);
    assert.match(chat.headers["content-type"], /text\/event-stream/);
    assert.match(chat.body, /event: delta\ndata: \{"text":"团"\}/);
    assert.match(chat.body, /event: done/);
    // Memory persistence rides along after the stream ends; wait for it.
    let turns = [];
    for (let i = 0; i < 20; i++) {
      turns = (
        await pool.query(
          "SELECT role,content FROM npc_messages WHERE user_id=$1 AND speaker_id='resident:团团' ORDER BY created_at",
          [me.id],
        )
      ).rows;
      if (turns.length === 2) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.deepEqual(
      turns.map((t) => [t.role, t.content]),
      [
        ["user", "你好呀"],
        ["assistant", "团团"],
      ],
    );
    const memory = await pool.query(
      "SELECT count(*) FROM npc_memories WHERE user_id=$1 AND speaker_id='resident:团团'",
      [me.id],
    );
    assert.equal(memory.rows[0].count, "1");
  } finally {
    process.env.SPEAKING_ENTITIES_ENABLED = previous;
    await app?.close();
    upstream.close();
  }
});

test("room quick phrases broadcast to everyone with a per-connection cooldown", async () => {
  const world = await create(),
    scene = world.scenes[0].id;
  const share = ok(
    await req("PUT", `/physics/worlds/${world.id}/sharing`, {
      expectedRevision: 1,
      sharing: "link",
      interactive: true,
    }),
  );
  const host = await connect(scene),
    hello = await host.next("welcome");
  const visitor = await login(),
    guest = await connect(scene, visitor, share.shareToken),
    welcome = await guest.next("welcome");
  try {
    host.send({ type: "bubble", phrase: "hi" });
    const seen = await Promise.all([
      host.next("bubble", (e) => e.playerId === hello.you),
      guest.next("bubble", (e) => e.playerId === hello.you),
    ]);
    for (const bubble of seen) {
      assert.equal(bubble.phrase, "hi");
      assert.equal(bubble.emote, undefined);
      assert.ok(bubble.at > 0);
    }
    host.send({ type: "bubble" });
    const empty = await host.next("error", (e) => e.code === "INVALID_MESSAGE");
    assert.match(empty.message, /想说什么再点一次/);
    host.send({ type: "bubble", emote: "heart" });
    const cooled = await host.next("error", (e) => e.code === "BUBBLE_COOLDOWN");
    assert.match(cooled.message, /慢慢说/);
    // The cooldown is per connection: the guest can still speak.
    guest.send({ type: "bubble", emote: "sparkle" });
    const echo = await host.next("bubble", (e) => e.playerId === welcome.you);
    assert.equal(echo.emote, "sparkle");
  } finally {
    host.ws.close();
    guest.ws.close();
    await host.closed;
    await guest.closed;
  }
});

test("star redemptions stay whitelisted and the wolf unlock persists on the account", async () => {
  owner = await login();
  const me = ok(await req("GET", "/auth/me"));
  await pool.query(
    "INSERT INTO growth_journals(user_id, stars) VALUES($1, 20) ON CONFLICT (user_id) DO UPDATE SET stars=20",
    [me.id],
  );
  const buy = (itemId) =>
    req("POST", "/inventory/act", {
      accountId: me.id,
      idempotencyKey: randomUUID(),
      action: { op: "buy", itemId },
    });
  assert.equal(
    (await buy("decor-lantern")).json().error.code,
    "REWARD_UNAVAILABLE",
  );
  ok(await buy("hat-starcrown"));
  const wolf = ok(await buy("resident-wolf"));
  assert.equal(wolf.owned["resident-wolf"], true);
  assert.equal(wolf.stars, 9);
  const state = ok(await req("GET", "/inventory"));
  assert.equal(state.owned["resident-wolf"], true);
  await pool.query(
    "UPDATE growth_journals SET stars=0 WHERE user_id=$1",
    [me.id],
  );
});

test("account inventory retains receipts beyond 20 actions, binds keys and rejects unsupported client rewards", async () => {
  const cookie = await login(),
    user = ok(await req("GET", "/auth/me", undefined, cookie));
  const request = {
    accountId: user.id,
    idempotencyKey: randomUUID(),
    action: { op: "event", type: "book.page_read", detail: "qianziwen" },
  };
  const first = ok(await req("POST", "/inventory/act", request, cookie));
  for (let i = 0; i < 25; i++)
    ok(
      await req(
        "POST",
        "/inventory/act",
        {
          ...request,
          idempotencyKey: randomUUID(),
          action: { op: "event", type: "book.opened", detail: "qianziwen" },
        },
        cookie,
      ),
    );
  assert.deepEqual(
    ok(await req("POST", "/inventory/act", request, cookie)),
    first,
  );
  const current = ok(
    await req("GET", `/inventory?accountId=${user.id}`, undefined, cookie),
  );
  assert.equal(current.counts["book.page_read:qianziwen"], 1);
  assert.equal(current.counts["book.opened:qianziwen"], 25);
  assert.equal(
    (
      await req(
        "POST",
        "/inventory/act",
        { ...request, action: { op: "event", type: "note.written" } },
        cookie,
      )
    ).json().error.code,
    "IDEMPOTENCY_KEY_REUSED",
  );
  assert.equal(
    (
      await req(
        "GET",
        `/inventory?accountId=${randomUUID()}`,
        undefined,
        cookie,
      )
    ).statusCode,
    409,
  );
  assert.equal(
    (
      await req(
        "POST",
        "/inventory/import",
        { ...current, stars: 9999 },
        cookie,
      )
    ).statusCode,
    410,
  );
  assert.equal(
    (
      await req(
        "GET",
        `/physics/avatar?accountId=${randomUUID()}`,
        undefined,
        cookie,
      )
    ).statusCode,
    409,
  );
  const profile = ok(await req("GET", "/physics/avatar", undefined, cookie));
  assert.equal(
    (
      await req(
        "PUT",
        "/physics/avatar",
        {
          avatar: profile.avatar,
          expectedRevision: profile.revision,
          accountId: randomUUID(),
        },
        cookie,
      )
    ).statusCode,
    409,
  );
  for (const action of [
    { op: "event", type: "avatar.walked" },
    { op: "event", type: "tree.planted" },
    { op: "event", type: "scene.visited", detail: "garden" },
    { op: "collect", itemId: "shell" },
  ])
    assert.equal(
      (
        await req(
          "POST",
          "/inventory/act",
          { ...request, idempotencyKey: randomUUID(), action },
          cookie,
        )
      ).statusCode,
      403,
    );
  assert.equal(
    (
      await req(
        "POST",
        "/inventory/act",
        {
          ...request,
          idempotencyKey: randomUUID(),
          action: { op: "buy", itemId: "decor-lantern" },
        },
        cookie,
      )
    ).statusCode,
    422,
  );
  assert.deepEqual(
    ok(await req("GET", "/inventory", undefined, cookie)),
    current,
  );
});

test("concurrent star purchases cannot overspend and uncertain retries remain idempotent", async () => {
  const cookie = await login(),
    user = ok(await req("GET", "/auth/me", undefined, cookie));
  await pool.query("INSERT INTO growth_journals(user_id,stars) VALUES($1,5)", [
    user.id,
  ]);
  const requests = ["hat-starcrown", "hat-copter"].map((itemId) => ({
    accountId: user.id,
    idempotencyKey: randomUUID(),
    action: { op: "buy", itemId },
  }));
  const responses = await Promise.all(
    requests.map((r) => req("POST", "/inventory/act", r, cookie)),
  );
  assert.deepEqual(responses.map((r) => r.statusCode).sort(), [200, 422]);
  const index = responses.findIndex((r) => r.statusCode === 200);
  assert.deepEqual(
    ok(await req("POST", "/inventory/act", requests[index], cookie)),
    responses[index].json(),
  );
  const state = ok(await req("GET", "/inventory", undefined, cookie));
  assert.equal(Object.keys(state.owned).length, 1);
  assert.equal(state.stars, index === 0 ? 2 : 0);
});

test("rooms award actual movement and distinct visits once, with planting committed atomically", async () => {
  owner = await login();
  const world = await create(),
    scene = world.scenes[0].id;
  const host = await connect(scene),
    hello = await host.next("welcome");
  assert.equal(
    ok(await req("GET", "/inventory")).counts["scene.visited:playground"],
    1,
  );
  const again = await connect(scene);
  await again.next("welcome");
  assert.equal(
    ok(await req("GET", "/inventory")).counts["scene.visited:playground"],
    1,
  );
  let sequence = 0;
  const timer = setInterval(() => host.send(input(++sequence, -1, 0)), 35);
  try {
    await host.next("frame", (f) =>
      f.frame.players.some(
        (p) =>
          p.id === hello.you &&
          p.position.x <
            hello.frame.players.find((p) => p.id === hello.you).position.x -
              1.2,
      ),
    );
  } finally {
    clearInterval(timer);
    host.send(input(++sequence));
  }
  for (
    let i = 0;
    i < 30 && !ok(await req("GET", "/inventory")).done["first-steps"];
    i++
  )
    await new Promise((r) => setTimeout(r, 30));
  assert.equal(ok(await req("GET", "/inventory")).counts["avatar.walked"], 1);
  await acquire(host);
  const object = {
    id: randomUUID(),
    definitionId: "core:plant-oak-1",
    definitionVersion: 1,
    position: { x: 6, y: 0, z: 6 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
  };
  const edit = {
    commandId: randomUUID(),
    expectedRevision: 1,
    operation: { type: "place", object },
  };
  host.send({ type: "edit", edit });
  await host.next("edited", (e) => e.commandId === edit.commandId);
  assert.equal(ok(await req("GET", "/inventory")).counts["tree.planted"], 1);
  host.send({ type: "edit", edit });
  await host.next("edited", (e) => e.commandId === edit.commandId);
  assert.equal(ok(await req("GET", "/inventory")).counts["tree.planted"], 1);
  const invalid = {
    commandId: randomUUID(),
    expectedRevision: 2,
    operation: {
      type: "place",
      object: {
        ...object,
        id: randomUUID(),
        position: { x: 9999, y: 0, z: 0 },
      },
    },
  };
  host.send({ type: "edit", edit: invalid });
  await host.next("error", (e) => e.requestId === invalid.commandId);
  assert.equal(ok(await req("GET", "/inventory")).counts["tree.planted"], 1);
  host.ws.close();
  again.ws.close();
  await Promise.all([host.closed, again.closed]);
  for (const key of ["library", "garden"]) {
    const meta = ok(
      await req("POST", `/physics/worlds/${world.id}/scenes/${key}`, {}),
    );
    const c = await connect(meta.scenes.find((s) => s.key === key).id);
    await c.next("welcome");
    c.ws.close();
    await c.closed;
  }
  assert.equal(ok(await req("GET", "/inventory")).done.wanderer, true);
});

test(
  "physical forage verifies position and account, persists cooldown and deduplicates concurrent claims",
  { timeout: 45000 },
  async () => {
    owner = await login();
    const user = ok(await req("GET", "/auth/me")),
      world = await create();
    const meta = ok(
      await req("POST", `/physics/worlds/${world.id}/scenes/meadow`, {}),
    );
    const scene = meta.scenes.find((s) => s.key === "meadow").id;
    const host = await connect(scene),
      hello = await host.next("welcome");
    const context = { accountId: user.id, connectionId: hello.you },
      path = `/physics/scenes/${scene}/forage`;
    const available = () =>
      req("GET", `${path}?${new URLSearchParams(context)}`);
    const offers = ok(await available()).spots;
    assert.ok(offers.length > 0);
    const spawn = hello.scene.spawn;
    const target = offers.sort(
      (a, b) =>
        Math.hypot(a.position.x - spawn.x, a.position.z - spawn.z) -
        Math.hypot(b.position.x - spawn.x, b.position.z - spawn.z),
    )[0];
    const claim = { ...context, spotId: target.id, claimId: target.claimId };
    assert.equal(
      (await req("POST", path, claim)).json().error.code,
      "FORAGE_OUT_OF_REACH",
    );
    assert.equal(
      (
        await req(
          "GET",
          `${path}?${new URLSearchParams({ ...context, accountId: randomUUID() })}`,
        )
      ).statusCode,
      409,
    );
    assert.equal(
      (await req("POST", path, { ...claim, connectionId: randomUUID() }))
        .statusCode,
      409,
    );
    const outsider = await login();
    assert.equal((await req("POST", path, claim, outsider)).statusCode, 409);
    let position = spawn,
      sequence = 0;
    const observer = (raw) => {
      const message = JSON.parse(String(raw));
      if (message.type === "frame")
        position =
          message.frame.players.find((p) => p.id === hello.you)?.position ??
          position;
    };
    host.ws.on("message", observer);
    const started = Date.now();
    try {
      while (
        Math.hypot(
          position.x - target.position.x,
          position.z - target.position.z,
        ) > 0.65 &&
        Date.now() - started < 22000
      ) {
        const dx = target.position.x - position.x,
          dz = target.position.z - position.z,
          length = Math.hypot(dx, dz);
        host.send(input(++sequence, dx / length, dz / length));
        await new Promise((r) => setTimeout(r, 40));
      }
      host.send(input(++sequence));
      assert.ok(
        Math.hypot(
          position.x - target.position.x,
          position.z - target.position.z,
        ) < 1,
        JSON.stringify({ position, target }),
      );
      await new Promise((r) => setTimeout(r, 180));
      const [a, b] = await Promise.all([
        req("POST", path, claim),
        req("POST", path, claim),
      ]);
      const receipt = ok(a);
      assert.deepEqual(ok(b), receipt);
      assert.equal(receipt.itemId, target.kind);
      const count = () =>
        req("GET", "/inventory").then((r) => ok(r).collected[target.kind]);
      assert.equal(await count(), 1);
      const next = ok(await available()).spots.find((s) => s.id === target.id);
      assert.notEqual(next.claimId, target.claimId);
      assert.ok(next.readyAt > Date.now() + 170000);
      assert.equal(
        (await req("POST", path, { ...claim, claimId: next.claimId })).json()
          .error.code,
        "FORAGE_COOLDOWN",
      );
      assert.equal(
        (await req("POST", path, { ...claim, spotId: "different" })).json()
          .error.code,
        "IDEMPOTENCY_KEY_REUSED",
      );
      // Only this isolated account's cooldown is advanced; full inventory must roll back the claim.
      await pool.query(
        "UPDATE physics_forage_claims SET ready_at=now()-interval '1 second' WHERE user_id=$1 AND scene_id=$2",
        [user.id, scene],
      );
      const expiredReceipt = ok(await req("POST", path, claim));
      await pool.query(
        "UPDATE inventory_items SET quantity=99 WHERE user_id=$1 AND item_id=$2",
        [user.id, target.kind],
      );
      assert.equal(
        (await req("POST", path, { ...claim, claimId: next.claimId })).json()
          .error.code,
        "STACK_FULL",
      );
      assert.equal(
        ok(await available()).spots.find((s) => s.id === target.id).claimId,
        next.claimId,
      );
      assert.equal(await count(), 99);
      await pool.query(
        "UPDATE inventory_items SET quantity=1 WHERE user_id=$1 AND item_id=$2",
        [user.id, target.kind],
      );
      const second = ok(
        await req("POST", path, { ...claim, claimId: next.claimId }),
      );
      assert.equal(await count(), 2);
      host.ws.close();
      await host.closed;
      const reconnect = await connect(scene),
        welcome = await reconnect.next("welcome");
      context.connectionId = welcome.you;
      assert.equal(
        ok(await available()).spots.find((s) => s.id === target.id).readyAt,
        second.readyAt,
      );
      assert.deepEqual(
        ok(await req("POST", path, { ...claim, connectionId: welcome.you })),
        expiredReceipt,
      );
      assert.equal(await count(), 2);
      // After reconnect the player is back at spawn, so even an expired offer requires walking over again.
      await pool.query(
        "UPDATE physics_forage_claims SET ready_at=now()-interval '1 second' WHERE user_id=$1 AND scene_id=$2",
        [user.id, scene],
      );
      const renewed = ok(await available()).spots.find(
        (s) => s.id === target.id,
      );
      assert.notEqual(renewed.claimId, next.claimId);
      assert.equal(
        (
          await req("POST", path, {
            ...claim,
            connectionId: welcome.you,
            claimId: renewed.claimId,
          })
        ).json().error.code,
        "FORAGE_OUT_OF_REACH",
      );
      reconnect.ws.close();
      await reconnect.closed;
    } finally {
      host.ws.off("message", observer);
      if (host.ws.readyState === WebSocket.OPEN) {
        host.ws.close();
        await host.closed;
      }
    }
  },
);

test("physical scene cards use the owner's installed catalog and revoke visitor access", async () => {
  const previous = process.env.KNOWLEDGE_CARDS_ENABLED;
  process.env.KNOWLEDGE_CARDS_ENABLED = "true";
  owner = await login();
  const me = ok(await req("GET", "/auth/me")),
    visitor = await login(),
    other = ok(await req("GET", "/auth/me", undefined, visitor));
  const world = await create(),
    scene = world.scenes[0].id,
    id = `field-${randomUUID().slice(0, 8)}`;
  const card = {
    id,
    subject: "forage:shell",
    title: "岛主的贝壳观察",
    subtitle: "自定义图鉴",
    taxa: { phylum: "", class: "", order: "", family: "" },
    facts: [],
    look: "看看贝壳上的纹路。",
  };
  await pool.query(
    "INSERT INTO content_items(id,kind,status,latest_version,definition) VALUES($1,'card','published',1,$2)",
    [id, card],
  );
  await pool.query(
    "INSERT INTO content_versions(item_id,version,definition) VALUES($1,1,$2)",
    [id, card],
  );
  await pool.query(
    "INSERT INTO island_installs(user_id,item_id,version) VALUES($1,$2,1)",
    [me.id, id],
  );
  try {
    const path = `/physics/scenes/${scene}/cards`;
    const own = ok(await req("GET", `${path}?accountId=${me.id}`));
    assert.equal(own.cards.find((c) => c.id === id).title, card.title);
    assert.equal(
      (await req("GET", `${path}?accountId=${other.id}`, undefined, visitor))
        .statusCode,
      403,
    );
    assert.equal(
      (await req("GET", `${path}?accountId=${other.id}`)).statusCode,
      409,
    );
    const sharing = ok(
      await req("PUT", `/physics/worlds/${world.id}/sharing`, {
        expectedRevision: 1,
        sharing: "link",
        interactive: false,
      }),
    );
    const visitPath = `${path}?accountId=${other.id}&t=${sharing.shareToken}`;
    assert.deepEqual(
      ok(await req("GET", visitPath, undefined, visitor)).cards,
      own.cards,
    );
    ok(
      await req("PUT", `/physics/worlds/${world.id}/sharing`, {
        expectedRevision: sharing.accessRevision,
        sharing: "private",
        interactive: false,
      }),
    );
    assert.equal(
      (await req("GET", visitPath, undefined, visitor)).statusCode,
      403,
    );
    process.env.KNOWLEDGE_CARDS_ENABLED = "false";
    assert.equal(
      (await req("GET", `${path}?accountId=${me.id}`)).json().error.code,
      "FEATURE_DISABLED",
    );
  } finally {
    if (previous === undefined) delete process.env.KNOWLEDGE_CARDS_ENABLED;
    else process.env.KNOWLEDGE_CARDS_ENABLED = previous;
    await pool.query("DELETE FROM island_installs WHERE item_id=$1", [id]);
    await pool.query("DELETE FROM content_versions WHERE item_id=$1", [id]);
    await pool.query("DELETE FROM content_items WHERE id=$1", [id]);
  }
});
