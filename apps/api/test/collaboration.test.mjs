import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import WebSocket from "ws";
import { createApplication } from "../dist/app.js";
import { CollaborationService } from "../dist/residents/agents/collaboration.js";
import { LlmService } from "../dist/core/llm.js";
import { migrateTestDatabase } from "../../../scripts/migrate-test-database.mjs";
import {
  ecologyState,
  ECOLOGY_TICK_MS,
} from "../../../open/packages/world-core/dist/index.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("Explicit _test database required");
const pool = new pg.Pool({ connectionString: databaseUrl });
const origin = "http://localhost:5178";
let app, http, service, owner, other, ownerId, address;
const req = (method, path, payload, cookie = owner) =>
  http.inject({
    method,
    url: "/api/collaboration" + path,
    headers: { origin, ...(cookie ? { cookie } : {}) },
    ...(payload ? { payload } : {}),
  });
const login = async (name) =>
  (
    await http.inject({
      method: "POST",
      url: "/api/auth/development",
      headers: { origin },
      payload: { name },
    })
  ).headers["set-cookie"].split(";")[0];
const room = async () => {
  const r = await req("POST", "/rooms", { title: "居民协同测试" });
  assert.equal(r.statusCode, 201, r.body);
  return r.json();
};
const device = async () => {
  const r = await req("POST", "/devices", { name: "测试设备" });
  assert.equal(r.statusCode, 201, r.body);
  return r.json();
};
const turn = (r, runnerId, extra = {}, cookie = owner) =>
  req(
    "POST",
    `/rooms/${r.id}/turns`,
    {
      requestId: randomUUID(),
      resident: { speakerId: "resident:水伊布" },
      instruction: "一起观察池塘",
      runnerId,
      ...extra,
    },
    cookie,
  );
const ready = async (r, runnerId, extra) => {
  const t = await turn(r, runnerId, extra);
  assert.equal(t.statusCode, 201, t.body);
  return t.json();
};
const review = (id, action) => req("POST", `/tasks/${id}/review`, { action });
before(async () => {
  process.env.SPEAKING_ENTITIES_ENABLED = "true";
  await migrateTestDatabase(pool);
  app = await createApplication({
    databaseUrl,
    origin,
    origins: [origin],
    adminOrigins: [],
    adminSubjects: [],
    production: false,
    devAuth: true,
    port: 0,
    host: "127.0.0.1",
    websiteId: "",
    websiteSecret: "",
    h5Id: "",
    h5Secret: "",
    platformId: "",
    llm: {
      baseUrl: "https://unused.invalid",
      apiKey: "test-only",
      model: "test-model",
    },
  });
  http = app.getHttpAdapter().getInstance();
  service = app.get(CollaborationService);
  const suffix = randomUUID().slice(0, 8);
  owner = await login("collab_owner_" + suffix);
  other = await login("collab_other_" + suffix);
  ownerId = (
    await http.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: owner },
    })
  ).json().id;
  await app.listen(0, "127.0.0.1");
  address = app.getHttpServer().address();
});
after(async () => {
  await app?.close();
  await pool.end();
});

test("auth, no-store, owner isolation and bearer-only WebSocket", async () => {
  assert.equal((await req("GET", "", null, "")).statusCode, 401);
  const r = await room();
  assert.equal(
    (await req("GET", `/rooms/${r.id}`, null, other)).statusCode,
    404,
  );
  assert.equal((await turn(r, null, {}, other)).statusCode, 404);
  assert.equal((await req("GET", "")).headers["cache-control"], "no-store");
  assert.equal(
    (
      await http.inject({
        method: "GET",
        url: "/api/collaboration/runner",
        headers: { cookie: owner },
      })
    ).statusCode,
    401,
  );
  await req("DELETE", `/rooms/${r.id}`);
});
test("cloud discussion is reviewed, shares only accepted turns, and uses multiple residents", async () => {
  const r = await room(),
    prompts = [];
  const llm = app.get(LlmService),
    original = llm.completion;
  llm.completion = async ({ messages }) => {
    prompts.push(messages[0].content);
    return "建议先观察水草。";
  };
  const waitReview = async (id) => {
    for (let i = 0; i < 50; i++) {
      const v = (await req("GET", `/rooms/${r.id}`))
        .json()
        .tasks.find((t) => t.id === id);
      if (v.status === "review") return v;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw Error("cloud timeout");
  };
  try {
    const t = await ready(r, null);
    await waitReview(t.id);
    assert.equal((await turn(r, null)).statusCode, 409);
    assert.equal((await review(t.id, "accept")).statusCode, 201);
    const t2 = await ready(r, null, {
      resident: { speakerId: "species:cat" },
      instruction: "请补充一个不同角度",
    });
    await waitReview(t2.id);
    assert.match(prompts[1], /建议先观察水草/);
    assert.match(prompts[1], /请补充一个不同角度/);
    assert.equal((await review(t2.id, "reject")).statusCode, 201);
    assert.notEqual(t.speakerKey, t2.speakerKey);
  } finally {
    llm.completion = original;
    await req("DELETE", `/rooms/${r.id}`);
  }
});
test("current ecology residents can use a local runner; a stale seasonal resident is rejected before queueing", async (t) => {
  const previousFlag = process.env.ECOLOGY_ENABLED;
  process.env.ECOLOGY_ENABLED = "true";
  t.mock.method(Date, "now", () => Date.parse("2026-11-08T00:21:44+08:00"));
  const created = await http.inject({
    method: "POST",
    url: "/api/worlds",
    headers: { origin, cookie: owner },
    payload: { name: "生态协同回归", seed: 20261017 },
  });
  assert.equal(created.statusCode, 201, created.body);
  const world = created.json();
  let r, d;
  try {
    await pool.query(
      "UPDATE worlds SET snapshot=jsonb_set(snapshot, '{environment,season}', '\"autumn\"') WHERE id=$1",
      [world.id],
    );
    const createdRoom = await req("POST", "/rooms", {
      title: "生态居民协同",
      world: world.id,
    });
    assert.equal(createdRoom.statusCode, 201, createdRoom.body);
    r = createdRoom.json();
    d = await device();
    const tick = Math.floor(Date.now() / ECOLOGY_TICK_MS);
    const old = ecologyState(20261017, tick, "winter");
    const stale = old.members.find((m) => m.name === "橘米");
    assert.ok(stale);
    const refused = await turn(r, d.id, {
      resident: { speakerId: `eco:${stale.id}` },
    });
    assert.equal(refused.statusCode, 404);
    assert.equal(refused.json().error.code, "NPC_NOT_FOUND");
    assert.equal((await req("GET", `/rooms/${r.id}`)).json().tasks.length, 0);
    const current = ecologyState(20261017, tick, "autumn", old).members.find(
      (m) => m.bornTick > 0,
    );
    assert.ok(current);
    const task = await ready(r, d.id, {
      resident: { speakerId: `eco:${current.id}` },
    });
    assert.equal(task.residentName, current.name);
    const conn = await service.connect(d.token);
    const claimed = await service.message(conn, { type: "claim" });
    assert.equal(claimed.type, "task");
    assert.equal(claimed.task.taskId, task.id);
    await service.message(conn, {
      type: "complete",
      taskId: task.id,
      leaseId: claimed.task.leaseId,
      output: "当前居民可以参加讨论。",
    });
    assert.equal((await review(task.id, "accept")).statusCode, 201);
    await service.disconnect(conn);
  } finally {
    if (r) await req("DELETE", `/rooms/${r.id}`);
    if (d) await req("DELETE", `/devices/${d.id}`);
    // Like the other world fixtures, this world and its revision ledger are
    // discarded with the isolated test database, not partially deleted here.
    if (previousFlag === undefined) delete process.env.ECOLOGY_ENABLED;
    else process.env.ECOLOGY_ENABLED = previousFlag;
  }
});
test("local task fencing, idempotency, review gating and revocation", async () => {
  const r = await room(),
    d = await device(),
    requestId = randomUUID();
  const t = await ready(r, d.id, { requestId });
  assert.equal((await turn(r, d.id, { requestId })).json().id, t.id);
  assert.equal(
    (await turn(r, d.id, { requestId, instruction: "changed" })).statusCode,
    409,
  );
  const otherRoom = await req("POST", "/rooms", { title: "other" }, other);
  assert.equal((await turn(otherRoom.json(), d.id, {}, other)).statusCode, 403);
  const conn = await service.connect(d.token),
    assignment = await service.message(conn, { type: "claim" });
  assert.equal(assignment.type, "task");
  assert.equal(assignment.task.taskId, t.id);
  assert.equal((await service.message(conn, { type: "claim" })).type, "idle");
  const lease = { taskId: t.id, leaseId: assignment.task.leaseId };
  await assert.rejects(
    service.message(conn, {
      type: "complete",
      ...lease,
      leaseId: randomUUID(),
      output: "forged",
    }),
  );
  await service.message(conn, { type: "heartbeat", ...lease });
  await service.message(conn, {
    type: "complete",
    ...lease,
    output: "本地建议",
  });
  await service.message(conn, {
    type: "complete",
    ...lease,
    output: "本地建议",
  });
  await assert.rejects(
    service.message(conn, { type: "complete", ...lease, output: "different" }),
  );
  assert.equal(
    (await req("POST", `/tasks/${t.id}/review`, { action: "accept" }, other))
      .statusCode,
    409,
  );
  await review(t.id, "accept");
  const next = await ready(r, d.id);
  const a2 = await service.message(conn, { type: "claim" });
  await req("DELETE", `/devices/${d.id}`);
  await assert.rejects(
    service.message(conn, {
      type: "complete",
      taskId: next.id,
      leaseId: a2.task.leaseId,
      output: "late",
    }),
  );
  assert.equal(
    (await req("GET", `/rooms/${r.id}`)).json().tasks.at(-1).status,
    "unknown",
  );
  await req("DELETE", `/rooms/${r.id}`);
});
test("expired lease, reconnect and deletion never requeue or accept stale output", async () => {
  const r = await room(),
    d = await device();
  await ready(r, d.id);
  const c = await service.connect(d.token),
    a = await service.message(c, { type: "claim" });
  await pool.query(
    "UPDATE collaboration_tasks SET lease_until=now()-interval '1 second' WHERE id=$1",
    [a.task.taskId],
  );
  await assert.rejects(
    service.message(c, {
      type: "complete",
      taskId: a.task.taskId,
      leaseId: a.task.leaseId,
      output: "late",
    }),
  );
  assert.equal((await service.message(c, { type: "claim" })).type, "idle");
  await ready(r, d.id);
  const a2 = await service.message(c, { type: "claim" });
  const c2 = await service.connect(d.token);
  await assert.rejects(
    service.message(c, {
      type: "heartbeat",
      taskId: a2.task.taskId,
      leaseId: a2.task.leaseId,
    }),
  );
  assert.equal((await service.message(c2, { type: "claim" })).type, "idle");
  await ready(r, d.id);
  const a3 = await service.message(c2, { type: "claim" });
  await req("DELETE", `/rooms/${r.id}`);
  await assert.rejects(
    service.message(c2, {
      type: "complete",
      taskId: a3.task.taskId,
      leaseId: a3.task.leaseId,
      output: "deleted",
    }),
  );
  await req("DELETE", `/devices/${d.id}`);
});
test(
  "real authenticated WebSocket assigns and receives a result",
  { timeout: 10000 },
  async () => {
    const r = await room(),
      d = await device();
    await ready(r, d.id);
    const socket = new WebSocket(
      `ws://127.0.0.1:${address.port}/api/collaboration/runner`,
      { headers: { authorization: `Bearer ${d.token}` } },
    );
    try {
      await new Promise((resolve, reject) => {
        socket.on("error", reject);
        socket.on("message", (raw) => {
          const m = JSON.parse(raw);
          if (m.type === "ready")
            socket.send(JSON.stringify({ type: "claim" }));
          if (m.type === "task")
            socket.send(
              JSON.stringify({
                type: "complete",
                taskId: m.task.taskId,
                leaseId: m.task.leaseId,
                output: "真实 WS 回执",
              }),
            );
          if (m.type === "ack") resolve();
        });
      });
      assert.equal(
        (await req("GET", `/rooms/${r.id}`)).json().tasks[0].output,
        "真实 WS 回执",
      );
    } finally {
      socket.terminate();
      await req("DELETE", `/rooms/${r.id}`);
      await req("DELETE", `/devices/${d.id}`);
    }
  },
);
