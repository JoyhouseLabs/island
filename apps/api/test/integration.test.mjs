import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { migrateTestDatabase } from "../../../scripts/migrate-test-database.mjs";
import { readFile, rm } from "node:fs/promises";
import { promisify } from "node:util";
import pg from "pg";
import WebSocket from "ws";
import { createApplication } from "../dist/app.js";
import { loadConfig } from "../dist/core/config.js";
import { placementError, dinosaurPlacementError } from "../../../open/packages/world-core/dist/index.js";

// Never run destructive setup against the development world database.
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw new Error(
    "TEST_DATABASE_URL must explicitly name a database ending in _test",
  );
const pool = new pg.Pool({ connectionString: databaseUrl });
const origin = "http://localhost:5178";
const config = {
  databaseUrl,
  origin,
  origins: [origin, "http://localhost:5179"],
  adminOrigins: ["http://localhost:5179"],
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
};
let app,
  http,
  owner,
  other,
  world,
  device = randomUUID(),
  lease;
const request = (method, url, payload, cookie = owner) =>
  http.inject({
    method,
    url: `/api${url}`,
    headers: { origin, ...(cookie ? { cookie } : {}) },
    ...(payload ? { payload } : {}),
  });
async function login(name) {
  const r = await request("POST", "/auth/development", { name }, "");
  assert.equal(r.statusCode, 201);
  return r.headers["set-cookie"].split(";")[0];
}
before(async () => {
  await migrateTestDatabase(pool);
  app = await createApplication(config);
  http = app.getHttpAdapter().getInstance();
  const suffix = randomUUID().slice(0, 8);
  owner = await login(`test_${suffix}`);
  other = await login(`other_${suffix}`);
});
after(async () => {
  await app?.close();
  await pool.end();
});
test("health checks real PostgreSQL; anonymous and cross-origin writes are denied", async () => {
  assert.equal((await request("GET", "/health")).json().storage, "postgresql");
  assert.equal((await request("GET", "/worlds", null, "")).statusCode, 401);
  assert.equal(
    (
      await http.inject({
        method: "POST",
        url: "/api/worlds",
        payload: {},
        headers: { cookie: owner, origin: "https://other.example" },
      })
    ).statusCode,
    403,
  );
});
test("create, lease, save, replay, reject conflicts and isolate ownership", async () => {
  const created = await request("POST", "/worlds", {
    seed: 120,
    name: "测试家园",
  });
  assert.equal(created.statusCode, 201);
  world = created.json();
  assert.equal(world.revision, 1);
  assert.equal(
    (await request("GET", `/worlds/${world.id}`, null, other)).statusCode,
    404,
  );
  assert.equal(
    (
      await request(
        "POST",
        `/worlds/${world.id}/lease`,
        { deviceId: device },
        other,
      )
    ).statusCode,
    404,
  );
  lease = (
    await request("POST", `/worlds/${world.id}/lease`, { deviceId: device })
  ).json();
  assert.equal(lease.token, 1);
  const payload = {
    baseRevision: 1,
    leaseToken: lease.token,
    deviceId: device,
    idempotencyKey: randomUUID(),
    operations: [{ op: "environment", hour: 22, season: "winter" }],
  };
  const saved = await request("PUT", `/worlds/${world.id}`, payload);
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json().revision, 2);
  const replay = await request("PUT", `/worlds/${world.id}`, payload);
  assert.deepEqual(replay.json(), saved.json());
  const mismatch = await request("PUT", `/worlds/${world.id}`, {
    ...payload,
    operations: [{ op: "environment", hour: 8, season: "spring" }],
  });
  assert.equal(mismatch.json().error.code, "IDEMPOTENCY_MISMATCH");
  const stale = await request("PUT", `/worlds/${world.id}`, {
    ...payload,
    idempotencyKey: randomUUID(),
  });
  assert.equal(stale.json().error.code, "REVISION_CONFLICT");
  const persisted = (await request("GET", `/worlds/${world.id}`)).json();
  assert.equal(persisted.snapshot.environment.season, "winter");
  const rows = await pool.query(
    "SELECT count(*) FROM world_revisions WHERE world_id=$1",
    [world.id],
  );
  assert.equal(Number(rows.rows[0].count), 2);
});
test("takeover fences an old device, invalid placement and expired lease cannot save", async () => {
  const nextDevice = randomUUID();
  assert.equal(
    (
      await request("POST", `/worlds/${world.id}/lease`, {
        deviceId: nextDevice,
      })
    ).json().error.code,
    "LEASE_HELD",
  );
  const taken = (
    await request("POST", `/worlds/${world.id}/lease`, {
      deviceId: nextDevice,
      takeover: true,
    })
  ).json();
  assert.equal(taken.token, 2);
  const p = {
    baseRevision: 2,
    leaseToken: lease.token,
    deviceId: device,
    idempotencyKey: randomUUID(),
    operations: [{ op: "replace", snapshot: world.snapshot }],
  };
  assert.equal(
    (await request("PUT", `/worlds/${world.id}`, p)).json().error.code,
    "LEASE_LOST",
  );
  p.leaseToken = taken.token;
  p.deviceId = nextDevice;
  p.operations = [
    {
      op: "replace",
      snapshot: {
        ...world.snapshot,
        entities: [
          ...world.snapshot.entities,
          { id: "illegal", kind: "tree", x: 0, z: 10, seed: 1, growth: 1 },
        ],
      },
    },
  ];
  assert.equal(
    (await request("PUT", `/worlds/${world.id}`, p)).json().error.code,
    "INVALID_PLACEMENT",
  );
  p.operations = [{ op: "replace", snapshot: { ...world.snapshot, seed: 42 } }];
  assert.equal(
    (await request("PUT", `/worlds/${world.id}`, p)).json().error.code,
    "IMMUTABLE_SEED",
  );
  p.operations = [{ op: "replace", snapshot: world.snapshot }];
  await pool.query(
    "UPDATE world_leases SET expires_at=now()-interval '1 second' WHERE world_id=$1",
    [world.id],
  );
  assert.equal(
    (await request("PUT", `/worlds/${world.id}`, p)).json().error.code,
    "LEASE_LOST",
  );
});
test("concurrent writes from the same revision produce one winner", async () => {
  const l = (
    await request("POST", `/worlds/${world.id}/lease`, { deviceId: device })
  ).json();
  const p = {
    baseRevision: 2,
    leaseToken: l.token,
    deviceId: device,
    operations: [{ op: "environment", hour: 9, season: "spring" }],
  };
  const results = await Promise.all([
    request("PUT", `/worlds/${world.id}`, {
      ...p,
      idempotencyKey: randomUUID(),
    }),
    request("PUT", `/worlds/${world.id}`, {
      ...p,
      idempotencyKey: randomUUID(),
    }),
  ]);
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 409]);
});
test("two small plantings from the same revision both land without a lease", async () => {
  const created = await request("POST", "/worlds", { name: "一起种", seed: 3 });
  assert.equal(created.statusCode, 201);
  const id = created.json().id;
  const spots = [];
  const occupied = [...created.json().snapshot.entities];
  for (let x = -100; x <= 100 && spots.length < 2; x += 4) {
    for (let z = -80; z <= 80 && spots.length < 2; z += 4) {
      const entity = {
        id: `co-${spots.length}`,
        kind: "flower",
        x,
        z,
        seed: 1,
        growth: 1,
      };
      if (!placementError({ x, z }, occupied, undefined, "flower")) {
        spots.push(entity);
        occupied.push(entity);
      }
    }
  }
  assert.equal(spots.length, 2);
  const results = await Promise.all(
    spots.map((entity) =>
      request("PUT", `/worlds/${id}`, {
        baseRevision: 1,
        deviceId: randomUUID(),
        idempotencyKey: randomUUID(),
        operations: [{ op: "place", entity }],
      }),
    ),
  );
  assert.deepEqual(
    results.map((r) => r.statusCode).sort(),
    [200, 200],
    JSON.stringify(results.map((r) => r.json().error?.code ?? r.statusCode)),
  );
  const saved = (await request("GET", `/worlds/${id}`)).json();
  assert.equal(saved.revision, 3);
  assert.equal(
    saved.snapshot.entities.some((e) => e.id === "co-0"),
    true,
  );
  assert.equal(
    saved.snapshot.entities.some((e) => e.id === "co-1"),
    true,
  );
  const ops = await pool.query(
    "SELECT operations FROM world_revisions WHERE world_id=$1 AND revision>1 ORDER BY revision",
    [id],
  );
  assert.equal(ops.rows.length, 2);
  assert.equal(ops.rows[0].operations[0].op, "place");
  assert.equal(ops.rows[1].operations[0].op, "place");
});
test("server rejects meadow occupation and legacy world formats", async () => {
  const current = (await request("GET", `/worlds/${world.id}`)).json();
  const l = (
    await request("POST", `/worlds/${world.id}/lease`, { deviceId: device })
  ).json();
  const payload = {
    baseRevision: current.revision,
    deviceId: device,
    leaseToken: l.token,
    idempotencyKey: randomUUID(),
  };
  for (const kind of ["tree", "flower", "bench"]) {
    const result = await request("PUT", `/worlds/${world.id}`, {
      ...payload,
      operations: [
        {
          op: "place",
          entity: { id: "blocked-meadow", kind, x: 20, z: 69, seed: 1, growth: 1 },
        },
      ],
    });
    assert.equal(result.statusCode, 422);
    assert.equal(result.json().error.code, "INVALID_PLACEMENT");
  }
  const legacy = await request("PUT", `/worlds/${world.id}`, {
    ...payload,
    operations: [
      {
        op: "replace",
        snapshot: {
          ...current.snapshot,
          schemaVersion: 1,
          generatorVersion: "1.0.0",
        },
      },
    ],
  });
  assert.equal(legacy.statusCode, 400);
  assert.equal(
    (await request("GET", `/worlds/${world.id}`)).json().revision,
    current.revision,
  );
});
test("content manifest hashes match the served GLB and sound", async () => {
  const manifest = (await request("GET", "/content/core")).json();
  assert.equal(manifest.version, "1.1.0");
  for (const asset of manifest.assets) {
    const r = await http.inject({ method: "GET", url: asset.url });
    assert.equal(r.statusCode, 200);
    assert.equal(r.rawPayload.length, asset.bytes);
    assert.equal(
      createHash("sha256").update(r.rawPayload).digest("hex"),
      asset.sha256,
    );
  }
  assert.equal((await request("GET", "/content/core/unknown")).statusCode, 404);
});
test("unconfigured WeChat is explicit, forged callbacks fail, development login is disabled in production", async () => {
  assert.equal((await request("GET", "/auth/config")).json().website, false);
  assert.equal(
    (await request("GET", "/auth/wechat/website/start")).statusCode,
    503,
  );
  assert.equal(
    (await request("GET", "/auth/wechat/website/callback?state=fake&code=fake"))
      .statusCode,
    400,
  );
  const oldNode = process.env.NODE_ENV,
    oldDev = process.env.DEV_AUTH_ENABLED;
  try {
    process.env.NODE_ENV = "production";
    process.env.DEV_AUTH_ENABLED = "true";
    assert.throws(loadConfig, /cannot be enabled/);
  } finally {
    if (oldNode === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = oldNode;
    if (oldDev === undefined) delete process.env.DEV_AUTH_ENABLED;
    else process.env.DEV_AUTH_ENABLED = oldDev;
  }
  const prod = await createApplication({
    ...config,
    production: true,
    devAuth: false,
    origin: "https://island.example",
    origins: ["https://island.example"],
  });
  try {
    const r = await prod
      .getHttpAdapter()
      .getInstance()
      .inject({
        method: "POST",
        url: "/api/auth/development",
        headers: { origin: "https://island.example" },
        payload: { name: "demo" },
      });
    assert.equal(r.statusCode, 404);
  } finally {
    await prod.close();
  }
});

test("scene entry is idempotent and owned; child save persists independently from island", async () => {
  const parent = (
    await request("POST", "/worlds", { seed: 987, name: "场景测试" })
  ).json();
  const parentBefore = (await request("GET", `/worlds/${parent.id}`)).json();
  assert.equal(
    (await request("POST", `/worlds/${parent.id}/scenes/garden`, {}, other))
      .statusCode,
    404,
  );
  assert.equal(
    (await request("POST", `/worlds/${parent.id}/scenes/volcano`, {}))
      .statusCode,
    404,
  );
  const entries = await Promise.all([
    request("POST", `/worlds/${parent.id}/scenes/garden`, {}),
    request("POST", `/worlds/${parent.id}/scenes/garden`, {}),
  ]);
  const garden = entries[0].json();
  assert.equal(entries[0].statusCode, 201);
  assert.equal(garden.id, entries[1].json().id);
  assert.notEqual(garden.id, parent.id);
  assert.equal(garden.snapshot.scene, "garden");
  assert.equal(
    (await request("POST", `/worlds/${garden.id}/scenes/garden`, {}))
      .statusCode,
    422,
  );
  assert.equal(
    (await request("GET", `/worlds/${garden.id}`, null, other)).statusCode,
    404,
  );
  assert.equal(
    (await request("GET", "/worlds")).json().some((w) => w.id === garden.id),
    false,
  );
  const gardenDevice = randomUUID();
  const gardenLease = (
    await request("POST", `/worlds/${garden.id}/lease`, {
      deviceId: gardenDevice,
    })
  ).json();
  const payload = {
    baseRevision: 1,
    leaseToken: gardenLease.token,
    deviceId: gardenDevice,
    idempotencyKey: randomUUID(),
    operations: [
      {
        op: "place",
        entity: { id: "my-flower", kind: "flower", x: 18, z: 21, seed: 41, growth: 1 },
      },
    ],
  };
  const saved = await request("PUT", `/worlds/${garden.id}`, payload);
  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal(saved.json().revision, 2);
  assert.deepEqual(
    (await request("PUT", `/worlds/${garden.id}`, payload)).json(),
    saved.json(),
  );
  assert.equal(
    (
      await request("PUT", `/worlds/${garden.id}`, {
        ...payload,
        idempotencyKey: randomUUID(),
      })
    ).statusCode,
    409,
  );
  const reentered = (
    await request("POST", `/worlds/${parent.id}/scenes/garden`, {})
  ).json();
  assert.deepEqual(reentered, saved.json());
  assert.deepEqual(
    (await request("GET", `/worlds/${parent.id}`)).json(),
    parentBefore,
  );
  assert.equal(
    (
      await request("PUT", `/worlds/${garden.id}`, {
        ...payload,
        baseRevision: 2,
        idempotencyKey: randomUUID(),
        operations: [
          {
            op: "replace",
            snapshot: { ...garden.snapshot, scene: "island", entities: [] },
          },
        ],
      })
    ).json().error.code,
    "IMMUTABLE_SCENE",
  );
  const blocked = {
    ...payload,
    baseRevision: 2,
    idempotencyKey: randomUUID(),
    operations: [
      {
        op: "place",
        entity: { id: "blocked", kind: "tree", x: 0, z: 30, seed: 1, growth: 1 },
      },
    ],
  };
  assert.equal(
    (await request("PUT", `/worlds/${garden.id}`, blocked)).json().error.code,
    "INVALID_PLACEMENT",
  );
  assert.equal(
    (await request("GET", `/worlds/${garden.id}`)).json().revision,
    2,
  );
});

test("tutor reports not-configured and validates requests when no LLM key is set", async () => {
  assert.deepEqual((await request("GET", "/tutor/status", null, "")).json(), {
    chat: false,
    speech: false,
    asr: false,
    model: null,
  });
  const chat = await request("POST", "/tutor/chat", {
    bookId: "qianziwen",
    chapterId: "qian-p1",
    question: "天地玄黄是什么意思？",
  });
  assert.equal(chat.statusCode, 503);
  assert.equal(chat.json().error.code, "TUTOR_NOT_CONFIGURED");
  assert.equal((await request("POST", "/tutor/speech", { text: "学而时习之" })).json().error.code, "TUTOR_NOT_CONFIGURED");
  assert.equal(
    (await request("POST", "/tutor/chat", { bookId: "", chapterId: "x", question: "？" })).json()
      .error.code,
    "INVALID_TUTOR_REQUEST",
  );
  assert.equal(
    (
      await request("POST", "/tutor/chat", {
        bookId: "nope",
        chapterId: "nope",
        question: "？",
      })
    ).json().error.code,
    "LESSON_NOT_FOUND",
  );
});

test("tutor chat proxies an OpenAI-compatible upstream as SSE", async () => {
  // Minimal SSE upstream standing in for the LLM provider.
  const upstream = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const { messages } = JSON.parse(body);
      assert.match(messages[0].content, /小墨老师/);
      assert.match(messages[0].content, /天地玄黄/);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"content":"天"}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"地"}}]}\n\n');
      res.write('data: {"choices":[{"finish_reason":"stop"}]}\n\n');
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const port = upstream.address().port;
  const llmApp = await createApplication({
    ...config,
    llm: {
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: "test-key",
      model: "test-model",
      ttsModel: "test-tts",
      ttsVoice: null,
    },
  });
  const llmHttp = llmApp.getHttpAdapter().getInstance();
  try {
    assert.deepEqual(
      (await llmHttp.inject({ method: "GET", url: "/api/tutor/status" })).json(),
      { chat: true, speech: true, asr: false, model: "test-model" },
    );
    const r = await llmHttp.inject({
      method: "POST",
      url: "/api/tutor/chat",
      headers: { origin },
      payload: {
        bookId: "qianziwen",
        chapterId: "qian-p1",
        lineIndex: 0,
        question: "这一句是什么意思？",
      },
    });
    assert.equal(r.statusCode, 200);
    assert.match(r.headers["content-type"], /text\/event-stream/);
    assert.match(r.body, /event: delta\ndata: \{"text":"天"\}/);
    assert.match(r.body, /event: delta\ndata: \{"text":"地"\}/);
    assert.match(r.body, /event: done\ndata: \{"finish":"stop"\}/);
    assert.ok(!r.body.includes("[DONE]"));
  } finally {
    await llmApp.close();
    upstream.close();
  }
});

test("tutor asr relays a browser recording to the ASR upstream as text", async () => {
  // Without an ASR block the endpoint stays a friendly 503.
  assert.equal(
    (await request("POST", "/tutor/asr", undefined, owner)).json().error.code,
    "ASR_NOT_CONFIGURED",
  );
  // A local stand-in for DashScope's OpenAI-compatible chat endpoint.
  let saw;
  const upstream = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      saw = JSON.parse(body);
      assert.equal(req.headers.authorization, "Bearer asr-test-key");
      assert.equal(saw.model, "test-asr");
      assert.equal(saw.stream, false);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: "你好呀" } }] }));
    });
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const port = upstream.address().port;
  const asrApp = await createApplication({
    ...config,
    asr: {
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: "asr-test-key",
      model: "test-asr",
    },
  });
  const asrHttp = asrApp.getHttpAdapter().getInstance();
  const multipart = (type, bytes) => {
    const boundary = "----islandtest";
    return Buffer.concat([
      Buffer.from(
        `--${boundary}\r\ncontent-disposition: form-data; name="file"; filename="speech"\r\ncontent-type: ${type}\r\n\r\n`,
      ),
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
  };
  const post = (type, bytes) =>
    asrHttp.inject({
      method: "POST",
      url: "/api/tutor/asr",
      headers: {
        origin,
        "content-type": "multipart/form-data; boundary=----islandtest",
      },
      payload: multipart(type, bytes),
    });
  try {
    const bytes = Buffer.from(" Recorded speech bytes ");
    const heard = await post("audio/webm", bytes);
    assert.equal(heard.statusCode, 200);
    assert.deepEqual(heard.json(), { text: "你好呀" });
    // The audio rides along as a base64 data URL.
    assert.equal(
      saw.messages[0].content[0].input_audio.data,
      `data:audio/webm;base64,${bytes.toString("base64")}`,
    );
    // iOS labels (x-m4a) normalize to the mp4 DashScope accepts.
    await post("audio/x-m4a", Buffer.from("m4a"));
    assert.match(saw.messages[0].content[0].input_audio.data, /^data:audio\/mp4;base64,/);
    // Unknown audio containers and oversized uploads are rejected in
    // the handler, before any upstream call.
    assert.equal((await post("audio/flac", Buffer.from("x"))).json().error.code, "UNSUPPORTED_AUDIO");
    assert.equal(
      (
        await post("audio/webm", Buffer.alloc(2 * 1024 * 1024 + 1, 1))
      ).json().error.code,
      "AUDIO_TOO_LONG",
    );
  } finally {
    await asrApp.close();
    upstream.close();
  }
});

test("tutor speech speaks through DashScope's native synthesizer", async () => {
  const tone = Buffer.from(" tiny wav bytes ");
  let saw;
  const upstream = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/tone.wav") {
      res.writeHead(200, {
        "content-type": "audio/wav",
        "content-length": tone.length,
      });
      res.end(tone);
      return;
    }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      assert.equal(req.headers.authorization, "Bearer test-key");
      saw = JSON.parse(body);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          output: { audio: { url: `http://127.0.0.1:${upstream.address().port}/tone.wav` } },
        }),
      );
    });
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const port = upstream.address().port;
  const dsApp = await createApplication({
    ...config,
    llm: {
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: "test-key",
      model: "test-model",
      ttsModel: "cosyvoice-test",
      ttsVoice: null,
      ttsProvider: "dashscope",
      ttsBaseUrl: `http://127.0.0.1:${port}`,
    },
  });
  const dsHttp = dsApp.getHttpAdapter().getInstance();
  try {
    assert.equal(
      (await dsHttp.inject({ method: "GET", url: "/api/tutor/status" })).json().speech,
      true,
    );
    const r = await dsHttp.inject({
      method: "POST",
      url: "/api/tutor/speech",
      headers: { origin },
      payload: { text: "学而时习之" },
    });
    assert.equal([200, 201].includes(r.statusCode), true);
    assert.equal(r.headers["content-type"], "audio/wav");
    assert.equal(Buffer.from(r.rawPayload).toString(), " tiny wav bytes ");
    assert.equal(saw.model, "cosyvoice-test");
    assert.deepEqual(saw.input, { text: "学而时习之", voice: "longanyang", format: "wav", sample_rate: 24000 });
  } finally {
    await dsApp.close();
    upstream.close();
  }
});

test("sharing toggles mint fresh tokens; visits are read-only and token-gated", async () => {
  const parent = (
    await request("POST", "/worlds", { seed: 4242, name: "参观测试" })
  ).json();
  // Sharing defaults to private; only the owner may read or change it.
  const initial = (await request("GET", `/worlds/${parent.id}/sharing`)).json();
  assert.equal(initial.sharing, "private");
  assert.equal(initial.shareToken, null);
  assert.equal(
    (
      await request("PUT", `/worlds/${parent.id}/sharing`, { sharing: "link" }, other)
    ).statusCode,
    404,
  );
  assert.equal(
    (await request("GET", `/worlds/${parent.id}/sharing`, null, other)).statusCode,
    404,
  );
  // Before sharing is on, any visitor path is refused.
  assert.equal(
    (await request("GET", `/worlds/${parent.id}/visit`, null, "")).statusCode,
    401,
  );
  assert.equal(
    (
      await request("GET", `/worlds/${parent.id}/visit`, null, other)
    ).json().error.code,
    "SHARING_DISABLED",
  );
  // Enable: a fresh token and a ready-to-share URL; disable kills it;
  // re-enabling must mint a different token.
  const on = (
    await request("PUT", `/worlds/${parent.id}/sharing`, { sharing: "link" })
  ).json();
  assert.equal(on.sharing, "link");
  assert.ok(on.shareToken.length > 10);
  assert.ok(on.shareUrl.includes(`/visit/${parent.id}?t=${on.shareToken}`));
  const off = (
    await request("PUT", `/worlds/${parent.id}/sharing`, { sharing: "private" })
  ).json();
  assert.equal(off.shareToken, null);
  const again = (
    await request("PUT", `/worlds/${parent.id}/sharing`, { sharing: "link" })
  ).json();
  assert.notEqual(again.shareToken, on.shareToken);
  // Plant toggles while the link stays open must NOT mint a new token.
  const withPlant = (
    await request("PUT", `/worlds/${parent.id}/sharing`, {
      sharing: "link",
      plant: true,
    })
  ).json();
  assert.equal(withPlant.plant, true);
  assert.equal(withPlant.shareToken, again.shareToken);
  // Wrong token is rejected distinctly from sharing off.
  assert.equal(
    (
      await request(
        "GET",
        `/worlds/${parent.id}/visit?t=nope`,
        null,
        other,
      )
    ).json().error.code,
    "INVALID_SHARE_TOKEN",
  );
  // Valid token: island snapshot plus the created-rooms list (empty first).
  const visit = (
    await request("GET", `/worlds/${parent.id}/visit?t=${again.shareToken}`, null, other)
  ).json();
  assert.equal(visit.world.snapshot.scene, "island");
  assert.equal(visit.owner.name.startsWith("other_"), false);
  assert.deepEqual(visit.scenes, []);
  // The owner can visit without any token.
  assert.equal(
    (await request("GET", `/worlds/${parent.id}/visit`)).statusCode,
    200,
  );
  // Visiting an un-created room 404s and must not create the child world.
  assert.equal(
    (
      await request(
        "GET",
        `/worlds/${parent.id}/visit/garden?t=${again.shareToken}`,
        null,
        other,
      )
    ).json().error.code,
    "SCENE_NOT_CREATED",
  );
  const strays = await pool.query(
    "SELECT count(*) FROM world_scenes WHERE parent_id=$1",
    [parent.id],
  );
  assert.equal(Number(strays.rows[0].count), 0);
  // Once the owner enters the room, the visitor can read it read-only.
  assert.equal(
    (
      await request("POST", `/worlds/${parent.id}/scenes/garden`, {})
    ).statusCode,
    201,
  );
  const garden = (
    await request(
      "GET",
      `/worlds/${parent.id}/visit/garden?t=${again.shareToken}`,
      null,
      other,
    )
  ).json();
  assert.equal(garden.snapshot.scene, "garden");
  const scenes = (
    await request("GET", `/worlds/${parent.id}/visit?t=${again.shareToken}`, null, other)
  ).json().scenes;
  assert.deepEqual(
    scenes.map((s) => s.scene),
    ["garden"],
  );
  // A child world id is not a valid visit root (the owner passes the
  // access gate, so this reaches the scene check; visitors just see the
  // child's own sharing=private refusal).
  assert.equal(
    (await request("GET", `/worlds/${garden.id}/visit`)).json().error.code,
    "INVALID_PARENT",
  );
  // Turning sharing off locks the visitor out again.
  await request("PUT", `/worlds/${parent.id}/sharing`, { sharing: "private" });
  assert.equal(
    (
      await request("GET", `/worlds/${parent.id}/visit?t=${again.shareToken}`, null, other)
    ).json().error.code,
    "SHARING_DISABLED",
  );
});

test("presence websocket rooms: owner and token visitor see each other", async () => {
  // inject() cannot perform upgrades, so listen for real on a free port.
  await app.listen(0, "127.0.0.1");
  const port = http.server.address().port;
  const parent = (
    await request("POST", "/worlds", { seed: 777, name: "同屏测试" })
  ).json();
  const share = (
    await request("PUT", `/worlds/${parent.id}/sharing`, { sharing: "link" })
  ).json();
  
  await request("POST", `/worlds/${parent.id}/scenes/garden`, {});
  const avatar = { form: "islander", accent: "#5f9fe2", hat: "none" };
  const url = (query, t) =>
    `ws://127.0.0.1:${port}/api/presence?${query}` +
    (t ? `&t=${t}` : "");

  const open = (query, cookie, t, originHeader = origin) =>
    new Promise((resolve) => {
      const ws = new WebSocket(url(query, t), {
        headers: { origin: originHeader, ...(cookie ? { cookie } : {}) },
      });
      ws.once("unexpected-response", (_req, res) =>
        resolve({ ws: null, code: res.statusCode }),
      );
      ws.once("open", () => resolve({ ws }));
      ws.once("close", (code) => resolve({ ws: null, code }));
      setTimeout(() => resolve({ ws: ws.readyState === 1 ? ws : null }), 2500)
        .unref?.();
    });
  const next = (ws, type, ms = 2500) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), ms).unref?.();
      ws.on("message", (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === type) {
          clearTimeout(timer);
          resolve(msg);
        }
      });
    });

  const closeCode = (ws, ms = 3000) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(-1), ms).unref?.();
      ws.once("close", (c, reason) => {
        clearTimeout(timer);
        resolve(c);
      });
    });
  // Handshake failures: bad origin, no session, bad token, un-created room.
  // The HTTP upgrade itself always succeeds; the handler validates and then
  // closes with a 44xx code.
  const badOrigin = await open(`world=${parent.id}&scene=island`, owner, share.shareToken, "https://evil.example");
  assert.ok(badOrigin.ws);
  assert.equal(await closeCode(badOrigin.ws), 4403);
  const noAuth = await open(`world=${parent.id}&scene=island`, "");
  assert.ok(noAuth.ws);
  assert.equal(await closeCode(noAuth.ws), 4401);
  const badToken = await open(`world=${parent.id}&scene=island`, other, "nope");
  assert.ok(badToken.ws);
  assert.equal(await closeCode(badToken.ws), 4403);
  const noRoom = await open(`world=${parent.id}&scene=forest`, other, share.shareToken);
  assert.ok(noRoom.ws);
  assert.equal(await closeCode(noRoom.ws), 4404);

  // Owner joins without a token, then a visitor with the share token.
  const host = await open(`world=${parent.id}&scene=island`, owner);
  assert.ok(host.ws, "owner should connect");
  host.ws.send(JSON.stringify({ type: "hello", name: "岛主", avatar }));
  const hostWelcome = await next(host.ws, "welcome");
  assert.equal(hostWelcome.you.length > 10, true);
  assert.deepEqual(hostWelcome.players, []);

  const guest = await open(`world=${parent.id}&scene=island`, other, share.shareToken);
  assert.ok(guest.ws, "visitor with token should connect");
  guest.ws.send(JSON.stringify({ type: "hello", name: "访客", avatar }));
  const guestWelcome = await next(guest.ws, "welcome");
  assert.equal(guestWelcome.players.length, 1);
  assert.equal(guestWelcome.players[0].name, "岛主");
  const joinSeen = await next(host.ws, "join");
  assert.equal(joinSeen.player.name, "访客");
  await new Promise((r) => setTimeout(r, 100));

  // Positions relay to the other side only; no echo to the sender.
  const posMsg = { type: "pos", x: 3, z: 4, yaw: 0.5, moving: true };
  guest.ws.send(JSON.stringify(posMsg));
  const relayed = await next(host.ws, "pos");
  assert.equal(relayed.id, guestWelcome.you);
  assert.equal(relayed.x, 3);
  let echoed = false;
  guest.ws.on("message", (raw) => {
    if (JSON.parse(String(raw)).type === "pos") echoed = true;
  });
  guest.ws.send(JSON.stringify({ ...posMsg, x: 5 }));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(echoed, false);

  // Bubbles relay with a timestamp.
  guest.ws.send(JSON.stringify({ type: "bubble", emote: "heart" }));
  const bubble = await next(host.ws, "bubble");
  assert.equal(bubble.id, guestWelcome.you);
  assert.equal(bubble.emote, "heart");
  assert.ok(bubble.at > 0);

  // Leaving announces to the room.
  host.ws.close();
  assert.equal((await next(guest.ws, "leave", 3000))?.id, hostWelcome.you);
  guest.ws.close();
});

test("presence revocation: closed sharing evicts visitors instantly; logout ends that session", async () => {
  if (!http.server?.listening) await app.listen(0, "127.0.0.1");
  const port = http.server.address().port;
  const parent = (
    await request("POST", "/worlds", { seed: 778, name: "撤权测试" })
  ).json();
  const share = (
    await request("PUT", `/worlds/${parent.id}/sharing`, { sharing: "link" })
  ).json();
  const avatar = { form: "islander", accent: "#5f9fe2", hat: "none" };
  const url = (query, t) =>
    `ws://127.0.0.1:${port}/api/presence?${query}${t ? `&t=${t}` : ""}`;
  const open = (query, cookie, t) =>
    new Promise((resolve) => {
      const ws = new WebSocket(url(query, t), {
        headers: { origin, ...(cookie ? { cookie } : {}) },
      });
      ws.once("unexpected-response", (_req, res) =>
        resolve({ ws: null, code: res.statusCode }),
      );
      ws.once("open", () => resolve({ ws }));
      setTimeout(() => resolve({ ws: ws.readyState === 1 ? ws : null }), 2500)
        .unref?.();
    });
  const next = (ws, type, ms = 2500) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), ms).unref?.();
      ws.on("message", (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === type) {
          clearTimeout(timer);
          resolve(msg);
        }
      });
    });
  const closeCode = (ws, ms = 4000) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(-1), ms).unref?.();
      ws.once("close", (c) => {
        clearTimeout(timer);
        resolve(c);
      });
    });
  const hello = async (ws, name) => {
    ws.send(JSON.stringify({ type: "hello", name, avatar }));
    return next(ws, "welcome");
  };

  // Owner and a token visitor are both live in the room.
  const host = await open(`world=${parent.id}&scene=island`, owner);
  assert.ok(host.ws, "owner should connect");
  await hello(host.ws, "岛主");
  const guest = await open(`world=${parent.id}&scene=island`, other, share.shareToken);
  assert.ok(guest.ws, "visitor with token should connect");
  await hello(guest.ws, "访客");

  // Turning sharing off closes the visitor's socket with 4403 right away,
  // while the owner keeps relaying. The close watcher must be armed before
  // the request: eviction can beat the HTTP response back.
  const guestClosed = closeCode(guest.ws);
  await request("PUT", `/worlds/${parent.id}/sharing`, { sharing: "private" });
  assert.equal(await guestClosed, 4403, "visitor should be evicted");
  host.ws.send(JSON.stringify({ type: "pos", x: 1, z: 2, yaw: 0, moving: false }));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(host.ws.readyState, host.ws.OPEN, "owner must stay connected");

  // A fresh token lets a new visitor in; logging that visitor out closes
  // exactly their session's socket (4401) without touching the owner.
  const again = (
    await request("PUT", `/worlds/${parent.id}/sharing`, { sharing: "link" })
  ).json();
  const third = await login("revoke-guest");
  const guest2 = await open(`world=${parent.id}&scene=island`, third, again.shareToken);
  assert.ok(guest2.ws, "second visitor should connect");
  await hello(guest2.ws, "访客二");
  const guest2Closed = closeCode(guest2.ws);
  assert.equal(
    (await request("POST", "/auth/logout", null, third)).statusCode,
    201,
  );
  assert.equal(await guest2Closed, 4401, "logged-out session evicted");
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(host.ws.readyState, host.ws.OPEN, "owner unaffected by logout");
  host.ws.close();
});

test("co-play: visitor planting is server-authoritative, idempotent and announced", async () => {
  // Reuse the listener the presence test opened; listen ourselves when
  // this test runs alone.
  if (!http.server?.listening) await app.listen(0, "127.0.0.1");
  const port = http.server.address().port;
  const parent = (
    await request("POST", "/worlds", { seed: 555, name: "共玩测试" })
  ).json();
  const share = (
    await request("PUT", `/worlds/${parent.id}/sharing`, { sharing: "link" })
  ).json();
  assert.equal(share.plant, false);
  const place = (scene, body, cookie, t) =>
    request(
      "POST",
      `/worlds/${parent.id}/visit/${scene}/place${t ? `?t=${t}` : ""}`,
      body,
      cookie,
    );
  // Planting is off until the owner opens it.
  assert.equal(
    (
      await place("island", { kind: "flower", x: 30, z: 30 }, other, share.shareToken)
    ).json().error.code,
    "PLANTING_DISABLED",
  );
  assert.equal(
    (
      await request("PUT", `/worlds/${parent.id}/sharing`, {
        sharing: "link",
        plant: true,
      })
    ).json().plant,
    true,
  );
  // A valid spot plants; revision bumps and the entity appears.
  const planted = (
    await place(
      "island",
      { kind: "flower", x: 30, z: 30, id: "visit-flower-1" },
      other,
      share.shareToken,
    )
  ).json();
  assert.equal(planted.revision, 2);
  assert.equal(
    planted.snapshot.entities.some((e) => e.id === "visit-flower-1" && e.kind === "flower"),
    true,
  );
  // Retrying the same entity id is a no-op (no duplicate, no revision bump).
  const again = (
    await place(
      "island",
      { kind: "flower", x: 30, z: 30, id: "visit-flower-1" },
      other,
      share.shareToken,
    )
  ).json();
  assert.equal(again.revision, 2);
  assert.equal(again.snapshot.entities.length, planted.snapshot.entities.length);
  // Out-of-bounds coordinates are rejected by the schema.
  assert.equal(
    (await place("island", { kind: "tree", x: 999, z: 0 }, other, share.shareToken))
      .statusCode,
    400,
  );
  // The owner can plant through the same endpoint without a token.
  assert.equal(
    (
      await place("island", { kind: "bench", x: -30, z: -30, id: "visit-bench-1" }, owner)
    ).json().revision,
    3,
  );
  // Wrong token never plants.
  assert.equal(
    (
      await place("island", { kind: "tree", x: 40, z: 40 }, other, "nope")
    ).json().error.code,
    "INVALID_SHARE_TOKEN",
  );

  // Sub-scene planting targets the child world.
  await request("POST", `/worlds/${parent.id}/scenes/garden`, {});
  const gardenPlanted = (
    await place(
      "garden",
      { kind: "flower", x: 6, z: 6, id: "visit-garden-1" },
      other,
      share.shareToken,
    )
  ).json();
  assert.equal(gardenPlanted.snapshot.scene, "garden");
  assert.equal(gardenPlanted.revision, 2);

  // Room announcement: connect a visitor, plant again, expect {type:"world"}.
  const avatar = { form: "islander", accent: "#5f9fe2", hat: "none" };
  const watcher = new WebSocket(
    `ws://127.0.0.1:${port}/api/presence?world=${parent.id}&scene=island&t=${share.shareToken}`,
    { headers: { origin, cookie: other } },
  );
  const frames = [];
  watcher.on("message", (raw) => frames.push(JSON.parse(String(raw))));
  await new Promise((r) => {
    watcher.on("open", () => {
      watcher.send(JSON.stringify({ type: "hello", name: "watch", avatar }));
      setTimeout(r, 400);
    });
    setTimeout(r, 4000);
  });
  await place(
    "island",
    { kind: "tree", x: 10, z: -10, id: "visit-tree-1" },
    other,
    share.shareToken,
  );
  await new Promise((r) => setTimeout(r, 500));
  const world = frames.find((f) => f.type === "world");
  assert.ok(world, "room should receive a world event");
  assert.equal(world.scene, "island");
  assert.equal(world.revision, 4);
  if (watcher.readyState === 1) watcher.close();

  // Host-only agent relay: the host's agents frame reaches the visitor,
  // the visitor's own agents frame never reaches the host.
  const seen = { host: [], guest: [] };
  // Attach collectors before connecting: welcome frames arrive the moment
  // the socket opens, earlier than any later-added listener would fire.
  const host = new WebSocket(
    `ws://127.0.0.1:${port}/api/presence?world=${parent.id}&scene=island`,
    { headers: { origin, cookie: owner } },
  );
  const guest = new WebSocket(
    `ws://127.0.0.1:${port}/api/presence?world=${parent.id}&scene=island&t=${share.shareToken}`,
    { headers: { origin, cookie: other } },
  );
  host.on("message", (raw) => seen.host.push(JSON.parse(String(raw))));
  guest.on("message", (raw) => seen.guest.push(JSON.parse(String(raw))));
  // Parallel hello: sequential awaits can miss the second socket's open
  // event (it fires while we are still waiting on the first).
  const sayHello = (ws) => {
    if (ws.readyState === 1) ws.send(JSON.stringify({ type: "hello", name: "x", avatar }));
    else ws.once("open", () => ws.send(JSON.stringify({ type: "hello", name: "x", avatar })));
    return new Promise((r) => setTimeout(r, 500));
  };
  await Promise.all([sayHello(host), sayHello(guest)]);

  // The guest sees the host flagged — in the welcome roster here (the
  // host connected first), or in a join frame when the order flips.
  const roster = seen.guest.find((f) => f.type === "welcome");
  assert.equal(
    (roster?.players ?? []).some((p) => p.host) ||
      seen.guest.some((f) => f.type === "join" && f.player?.host),
    true,
    "visitor should see the host flagged",
  );
  host.send(
    JSON.stringify({
      type: "agents",
      list: [{ id: "island-团团", kind: "panda", x: 1, z: 2, action: "rest" }],
    }),
  );
  guest.send(
    JSON.stringify({
      type: "agents",
      list: [{ id: "fake", kind: "panda", x: 9, z: 9 }],
    }),
  );
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(
    seen.guest.some((f) => f.type === "agents" && f.agents[0].id === "island-团团"),
    true,
    "host agents reach the visitor",
  );
  assert.equal(
    seen.host.some((f) => f.type === "agents"),
    false,
    "visitor agents never relay",
  );
  host.close();
  guest.close();
  watcher.close();
});

test("shared reading: notes are public, progress is monotonic, explain needs LLM", async () => {
  const B = "/books/qianziwen";
  assert.equal(
    (await request("POST", `${B}/notes`, { page: 1, text: "guest" }, "")).statusCode,
    401,
  );
  const note = (
    await request("POST", `${B}/notes`, { page: 3, text: "露结为霜，早上见霜说明天冷了" }, other)
  ).json();
  assert.equal(note.page, 3);
  assert.equal(note.author.name.includes("other_"), true);
  // Everyone sees the note.
  const list = (await request("GET", `${B}/notes`, null, owner)).json().notes;
  assert.equal(list.some((n) => n.id === note.id && n.text.includes("霜")), true);
  // Someone else cannot delete it.
  assert.equal(
    (await request("DELETE", `/books/notes/${note.id}`, null, owner)).statusCode,
    404,
  );
  assert.equal(
    (await request("DELETE", `/books/notes/${note.id}`, null, other)).json().ok,
    true,
  );
  assert.equal(
    (await request("GET", `${B}/notes`, null, other)).json().notes.some((n) => n.id === note.id),
    false,
  );
  // Validation.
  assert.equal(
    (await request("POST", `${B}/notes`, { page: 0, text: "x" }, other)).statusCode,
    400,
  );
  // Progress: upsert keeps the furthest page.
  await request("PUT", `${B}/progress`, { page: 5 }, other);
  await request("PUT", `${B}/progress`, { page: 2 }, other);
  const readers = (await request("GET", `${B}/readers`, null, owner)).json().readers;
  const me = readers.find((r) => r.name.includes("other_"));
  assert.equal(me.page, 5);
  // AI explain grounds in an existing book but needs a configured LLM.
  const explain = await request(
    "POST",
    `${B}/explain`,
    { page: 1, text: "天地玄黄，宇宙洪荒。" },
    other,
  );
  assert.equal([200, 503].includes(explain.statusCode), true);
  if (explain.statusCode === 503)
    assert.equal(explain.json().error.code, "TUTOR_NOT_CONFIGURED");
  assert.equal(
    (
      await request(
        "POST",
        "/books/no-such-book/explain",
        { page: 1, text: "内容" },
        other,
      )
    ).json().error.code,
    "BOOK_NOT_FOUND",
  );
});

test("AI studio: gates without key, validates requests, routes auth", async () => {
  assert.equal((await request("GET", "/studio/status", null, "")).statusCode, 200);
  assert.equal(
    (
      await request("POST", "/studio/tasks", { kind: "image", prompt: "月亮" }, "")
    ).statusCode,
    401,
  );
  // With no AIAI key configured the start is a friendly 503.
  const start = await request(
    "POST",
    "/studio/tasks",
    { kind: "image", prompt: "月亮升起来" },
    owner,
  );
  assert.equal([200, 503].includes(start.statusCode), true);
  if (start.statusCode === 503)
    assert.equal(start.json().error.code, "STUDIO_NOT_CONFIGURED");
  // Validation: bad kind / short prompt / bad reference.
  assert.equal(
    (
      await request("POST", "/studio/tasks", { kind: "music", prompt: "x".repeat(10) }, owner)
    ).statusCode,
    400,
  );
  assert.equal(
    (
      await request(
        "POST",
        "/studio/tasks",
        { kind: "video", prompt: "海浪", referenceUrl: "ftp://nope" },
        owner,
      )
    ).statusCode,
    400,
  );
  assert.equal(
    (await request("GET", "/studio/tasks/music/abc", null, owner)).statusCode,
    404,
  );
  assert.equal(
    (await request("GET", "/studio/tasks/image/not a valid id", null, owner)).statusCode,
    400,
  );
});

// Voiceover needs real ffmpeg on the machine; skip cleanly where absent.
const execFileAsync = promisify(execFile);
const ffmpegAvailable = await new Promise((resolve) => {
  execFile("ffmpeg", ["-version"], (err) => resolve(!err));
});
test(
  "studio voiceover narrates a silent clip via TTS + ffmpeg",
  { skip: ffmpegAvailable ? false : "ffmpeg not installed" },
  async () => {
    // Without an LLM block the endpoint stays a friendly 503.
    assert.equal(
      (
        await request(
          "POST",
          "/studio/voiceover",
          { videoUrl: "https://aiai.ac/x.mp4", prompt: "海边的月亮" },
          owner,
        )
      ).json().error.code,
      "STUDIO_NOT_CONFIGURED",
    );
    // Local stand-ins: a 2s silent clip and a 1s tone.
    const tmp = `/tmp/island-vo-${randomUUID().slice(0, 8)}`;
    await execFileAsync(
      "ffmpeg",
      ["-y", "-f", "lavfi", "-i", "testsrc=duration=2:size=320x240:rate=15",
       "-pix_fmt", "yuv420p", "-c:v", "libx264", `${tmp}.mp4`],
      { timeout: 60_000 },
    );
    await execFileAsync(
      "ffmpeg",
      ["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
       "-c:a", "pcm_s16le", `${tmp}.wav`],
      { timeout: 60_000 },
    );
    const [clip, tone] = await Promise.all([
      readFile(`${tmp}.mp4`),
      readFile(`${tmp}.wav`),
    ]);
    // One mock server plays every upstream role: chat rewrite, TTS, clip CDN.
    const upstream = createServer((req, res) => {
      if (req.method === "GET" && req.url === "/clip.mp4") {
        res.writeHead(200, { "content-type": "video/mp4", "content-length": clip.length });
        res.end(clip);
        return;
      }
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.url === "/audio/speech") {
          assert.equal(JSON.parse(body).model, "test-tts");
          res.writeHead(200, { "content-type": "audio/wav", "content-length": tone.length });
          res.end(tone);
        } else {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({ choices: [{ message: { content: "海边的月亮慢慢升起来了。" } }] }),
          );
        }
      });
    });
    await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
    const port = upstream.address().port;
    const voApp = await createApplication({
      ...config,
      llm: {
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "test-key",
        model: "test-model",
        ttsModel: "test-tts",
        ttsVoice: "v",
      },
    });
    const voHttp = voApp.getHttpAdapter().getInstance();
    const voOwner = (
      await voHttp.inject({
        method: "POST",
        url: "/api/auth/development",
        payload: { name: `vo_${randomUUID().slice(0, 6)}` },
        headers: { origin },
      })
    ).headers["set-cookie"].split(";")[0];
    try {
      const made = await voHttp.inject({
        method: "POST",
        url: "/api/studio/voiceover",
        headers: { origin, cookie: voOwner },
        payload: {
          videoUrl: `http://127.0.0.1:${port}/clip.mp4`,
          prompt: "海边的月亮，低多边形",
        },
      });
      assert.equal([200, 201].includes(made.statusCode), true);
      assert.equal(made.json().narration, "海边的月亮慢慢升起来了。");
      const url = made.json().videoUrl;
      assert.match(url, /^\/api\/studio\/voiceover\/[0-9a-f]{16}$/);
      const played = await voHttp.inject({ method: "GET", url, headers: { origin, cookie: voOwner } });
      assert.equal(played.statusCode, 200);
      assert.match(played.headers["content-type"], /video\/mp4/);
      const mp4 = Buffer.from(played.rawPayload);
      assert.equal(mp4.slice(4, 8).toString(), "ftyp");
      assert.ok(mp4.length > clip.length);
      assert.equal(
        (
          await voHttp.inject({
            method: "GET",
            url: "/api/studio/voiceover/0000000000000000",
            headers: { origin, cookie: voOwner },
          })
        ).statusCode,
        404,
      );
      // Non-https, non-localhost references are rejected at validation.
      assert.equal(
        (
          await voHttp.inject({
            method: "POST",
            url: "/api/studio/voiceover",
            headers: { origin, cookie: voOwner },
            payload: { videoUrl: "http://example.com/x.mp4", prompt: "x".repeat(5) },
          })
        ).statusCode,
        400,
      );
    } finally {
      await voApp.close();
      upstream.close();
      await rm(`${tmp}.mp4`, { force: true });
      await rm(`${tmp}.wav`, { force: true });
    }
  },
);

function cookieHeader(response) {
  return response.cookies
    .map((item) => `${item.name}=${item.value}`)
    .join("; ");
}

test("guest can visit, keeps one island, and cannot open the admin console", async () => {
  const created = await request("POST", "/auth/guest", { name: "小石头" }, "");
  assert.equal(created.statusCode, 201);
  assert.equal(created.json().provider, "guest");
  const cookie = cookieHeader(created);
  assert.match(cookie, /island_guest=/);
  const again = await http.inject({
    method: "POST",
    url: "/api/auth/guest",
    headers: { origin, cookie },
    payload: { name: "小石头" },
  });
  assert.equal(again.statusCode, 201);
  assert.equal(again.json().id, created.json().id);
  const session = cookieHeader(again);
  const island = await http.inject({
    method: "POST",
    url: "/api/worlds",
    headers: { origin, cookie: session },
    payload: { name: "访客的岛", seed: 7 },
  });
  assert.equal(island.statusCode, 201);
  const second = await http.inject({
    method: "POST",
    url: "/api/worlds",
    headers: { origin, cookie: session },
    payload: { name: "第二座", seed: 8 },
  });
  assert.equal(second.json().error.code, "GUEST_LIMIT");
  assert.equal(
    (
      await http.inject({
        method: "GET",
        url: "/api/admin/overview",
        headers: { origin, cookie: session },
      })
    ).json().error.code,
    "ADMIN_ORIGIN",
  );
  assert.equal(
    (
      await http.inject({
        method: "GET",
        url: "/api/admin/overview",
        headers: { origin: "http://localhost:5179", cookie: session },
      })
    ).json().error.code,
    "FORBIDDEN",
  );
});

test("production keeps guest login and refuses the development entrance", async () => {
  const prod = await createApplication({
    ...config,
    devAuth: false,
    production: true,
    origin: "https://island.example",
    origins: ["https://island.example"],
    adminOrigins: ["https://admin.example"],
  });
  try {
    const http2 = prod.getHttpAdapter().getInstance();
    assert.equal(
      (
        await http2.inject({
          method: "POST",
          url: "/api/auth/development",
          headers: { origin: "https://island.example" },
          payload: { name: "demo" },
        })
      ).statusCode,
      404,
    );
    const guest = await http2.inject({
      method: "POST",
      url: "/api/auth/guest",
      headers: { origin: "https://island.example" },
      payload: { name: "小林" },
    });
    assert.equal(guest.statusCode, 201);
    assert.equal(guest.json().provider, "guest");
  } finally {
    await prod.close();
  }
});

test("save history stays bounded and a lost response can still be replayed", async () => {
  const created = await request("POST", "/worlds", { name: "很多版本", seed: 9 });
  assert.equal(created.statusCode, 201);
  const id = created.json().id;
  const deviceId = randomUUID();
  const held = (
    await request("POST", `/worlds/${id}/lease`, { deviceId })
  ).json();
  let revision = 1;
  for (let i = 0; i < 40; i++) {
    const payload = {
      baseRevision: revision,
      leaseToken: held.token,
      deviceId,
      idempotencyKey: randomUUID(),
      operations: [
        {
          op: "environment",
          hour: (i % 23) + 0.1,
          season: "summer",
        },
      ],
    };
    const saved = await request("PUT", `/worlds/${id}`, payload);
    assert.equal(saved.statusCode, 200);
    revision = saved.json().revision;
    if (i === 39) {
      const replay = await request("PUT", `/worlds/${id}`, payload);
      assert.deepEqual(replay.json(), saved.json());
    }
  }
  const rows = await pool.query(
    "SELECT count(*) FROM world_revisions WHERE world_id=$1",
    [id],
  );
  assert.equal(Number(rows.rows[0].count), 30);
  const keys = await pool.query(
    "SELECT count(*) FROM idempotency_records WHERE world_id=$1",
    [id],
  );
  assert.equal(Number(keys.rows[0].count), 3);
});

test("grant-admin writes an audit row and refuses a guest", async () => {
  const exec = promisify(execFile);
  const guest = await request("POST", "/auth/guest", { name: "不能当管理员" }, "");
  assert.equal(guest.statusCode, 201);
  await assert.rejects(
    exec(process.execPath, ["scripts/grant-admin.mjs", guest.json().id], {
      env: { ...process.env, DATABASE_URL: databaseUrl },
    }),
    (error) => /访客不能成为管理员/.test(String(error.stderr ?? error.message)),
  );
  const name = `keeper_${randomUUID().slice(0, 8)}`;
  const keeper = await request("POST", "/auth/development", { name }, "");
  assert.equal(keeper.statusCode, 201);
  const granted = await exec(
    process.execPath,
    ["scripts/grant-admin.mjs", keeper.json().id],
    { env: { ...process.env, DATABASE_URL: databaseUrl } },
  );
  assert.match(granted.stdout, /已授予管理员/);
  assert.equal(
    (await pool.query("SELECT role FROM users WHERE id=$1", [keeper.json().id]))
      .rows[0].role,
    "admin",
  );
  assert.equal(
    (
      await pool.query("SELECT action FROM admin_audit WHERE subject=$1", [
        keeper.json().id,
      ])
    )    .rows[0].action,
    "grant-admin",
  );
});

test("inventory records a pickup once and keeps stars on the server", async () => {
  assert.equal((await request("GET", "/inventory", null, "")).statusCode, 401);
  const catalog = (await request("GET", "/items", null, "")).json();
  assert.equal(
    catalog.items.some((item) => item.id === "petal" && item.kind === "forage"),
    true,
  );
  assert.equal(
    catalog.items.some((item) => item.id === "hat-starcrown" && item.stack === null),
    true,
  );
  const empty = (await request("GET", "/inventory")).json();
  assert.equal(empty.fresh, true);
  assert.equal(empty.stars, 0);
  const key = randomUUID();
  const picked = await request("POST", "/inventory/act", {
    idempotencyKey: key,
    action: { op: "collect", itemId: "petal" },
  });
  assert.equal(picked.statusCode, 200, picked.body);
  assert.equal(picked.json().stars, 1);
  assert.equal(picked.json().collected.petal, 1);
  const replay = await request("POST", "/inventory/act", {
    idempotencyKey: key,
    action: { op: "collect", itemId: "petal" },
  });
  assert.equal(replay.json().stars, 1);
  assert.equal(replay.json().collected.petal, 1);
  const again = await request("POST", "/inventory/act", {
    idempotencyKey: randomUUID(),
    action: { op: "collect", itemId: "petal" },
  });
  assert.equal(again.json().stars, 1);
  assert.equal(again.json().collected.petal, 2);
  const bought = await request("POST", "/inventory/act", {
    idempotencyKey: randomUUID(),
    action: { op: "buy", itemId: "hat-starcrown" },
  });
  assert.equal(bought.json().error.code, "NOT_ENOUGH_STARS");
  const walked = await request("POST", "/inventory/act", {
    idempotencyKey: randomUUID(),
    action: { op: "event", type: "avatar.walked" },
  });
  assert.equal(walked.statusCode, 200, walked.body);
  assert.equal(walked.json().stars, 2);
  assert.equal(walked.json().done["first-steps"], true);
  const repeated = await request("POST", "/inventory/act", {
    idempotencyKey: randomUUID(),
    action: { op: "event", type: "avatar.walked" },
  });
  assert.equal(repeated.json().stars, 2);
  const me = (await request("GET", "/auth/me")).json();
  const rows = await pool.query(
    "SELECT quantity FROM inventory_items WHERE user_id=$1 AND item_id='petal'",
    [me.id],
  );
  assert.equal(Number(rows.rows[0].quantity), 2);
  const brought = await request(
    "POST",
    "/inventory/import",
    {
      stars: 3,
      counts: {},
      done: {},
      deeds: [],
      owned: {},
      collected: { shell: 1 },
    },
    other,
  );
  assert.equal(brought.statusCode, 200, brought.body);
  assert.equal(brought.json().stars, 3);
  const blocked = await request(
    "POST",
    "/inventory/import",
    {
      stars: 9,
      counts: {},
      done: {},
      deeds: [],
      owned: {},
      collected: {},
    },
    other,
  );
  assert.equal(blocked.json().error.code, "ALREADY_STARTED");
});

test("published content stays on the island it was installed for", async () => {
  const placeId = `cfg${randomUUID().slice(0, 8)}`;
  const definition = {
    id: placeId,
    name: "私人谷",
    tagline: "只属于一座岛",
    accent: "#6f8d63",
    ground: { shape: "disc", size: 60, color: "#a8b58c" },
    sky: { day: "#c5d5bb", night: "#172d39", stars: 100 },
  };
  await pool.query(
    `INSERT INTO content_items(id, kind, status, latest_version, definition)
     VALUES ($1, 'place', 'published', 1, $2::jsonb)`,
    [placeId, JSON.stringify(definition)],
  );
  await pool.query(
    `INSERT INTO content_versions(item_id, version, definition) VALUES ($1, 1, $2::jsonb)`,
    [placeId, JSON.stringify(definition)],
  );
  assert.equal((await request("GET", "/content/places", null, "")).statusCode, 401);
  const beforeInstall = await request("GET", "/content/places");
  assert.equal(beforeInstall.statusCode, 200, beforeInstall.body);
  assert.equal(
    beforeInstall.json().places.some((place) => place.id === placeId),
    false,
  );
  const me = (await request("GET", "/auth/me")).json();
  const name = `keeper_${randomUUID().slice(0, 8)}`;
  const keeper = await request("POST", "/auth/development", { name }, "");
  assert.equal(keeper.statusCode, 201, keeper.body);
  const exec = promisify(execFile);
  await exec(process.execPath, ["scripts/grant-admin.mjs", keeper.json().id], {
    env: { ...process.env, DATABASE_URL: databaseUrl },
  });
  const denied = await http.inject({
    method: "POST",
    url: `/api/admin/users/${me.id}/installs`,
    headers: { origin, cookie: cookieHeader(keeper) },
    payload: { itemId: placeId },
  });
  assert.equal(denied.json().error.code, "ADMIN_ORIGIN");
  const installed = await http.inject({
    method: "POST",
    url: `/api/admin/users/${me.id}/installs`,
    headers: {
      origin: "http://localhost:5179",
      cookie: cookieHeader(keeper),
    },
    payload: { itemId: placeId },
  });
  assert.equal(installed.statusCode, 201, installed.body);
  const mine = await request("GET", "/content/places");
  assert.equal(mine.json().places.some((place) => place.id === placeId), true);
  const theirs = await request("GET", "/content/places", null, other);
  assert.equal(theirs.json().places.some((place) => place.id === placeId), false);
  const worlds = (await request("GET", "/worlds")).json();
  const shared = await request("PUT", `/worlds/${worlds[0].id}/sharing`, {
    sharing: "link",
  });
  assert.equal(shared.statusCode, 200, shared.body);
  const token = shared.json().shareToken;
  const visiting = await request(
    "GET",
    `/content/places?world=${worlds[0].id}&t=${encodeURIComponent(token)}`,
    null,
    other,
  );
  assert.equal(visiting.statusCode, 200, visiting.body);
  assert.equal(visiting.json().places.some((place) => place.id === placeId), true);
  const peeked = await request(
    "GET",
    `/content/places?world=${worlds[0].id}`,
    null,
    other,
  );
  assert.equal(peeked.statusCode, 403);
});

test("knowledge cards: built-ins serve, installs override, visits follow the token, flag gates", async () => {
  const flagBefore = process.env.KNOWLEDGE_CARDS_ENABLED;
  try {
    // Switched off, the endpoint refuses before anything else.
    delete process.env.KNOWLEDGE_CARDS_ENABLED;
    assert.equal((await request("GET", "/content/cards")).statusCode, 403);

    process.env.KNOWLEDGE_CARDS_ENABLED = "true";
    assert.equal(
      (await request("GET", "/content/cards", null, "")).statusCode,
      401,
    );
    const base = (await request("GET", "/content/cards")).json();
    assert.equal(base.cards.length, 12);
    const builtinCrab = base.cards.find((c) => c.subject === "forage:crab");
    assert.equal(builtinCrab.title, "螃蟹");
    assert.ok(builtinCrab.facts.length >= 1);

    // A published install with the same id overrides the built-in card.
    const override = {
      ...builtinCrab,
      title: "小螃蟹",
      look: "测试覆盖的正文。",
    };
    await pool.query(
      `INSERT INTO content_items(id, kind, status, latest_version, definition)
       VALUES ('forage-crab', 'card', 'published', 1, $1::jsonb)`,
      [JSON.stringify(override)],
    );
    await pool.query(
      `INSERT INTO content_versions(item_id, version, definition)
       VALUES ('forage-crab', 1, $1::jsonb)`,
      [JSON.stringify(override)],
    );
    const me = (await request("GET", "/auth/me")).json();
    await pool.query(
      `INSERT INTO island_installs(user_id, item_id, version)
       VALUES ($1, 'forage-crab', 1)
       ON CONFLICT (user_id, item_id) DO UPDATE SET version = 1`,
      [me.id],
    );
    const mine = (await request("GET", "/content/cards")).json();
    const mineCrab = mine.cards.find((c) => c.subject === "forage:crab");
    assert.equal(mineCrab.title, "小螃蟹");
    // Another island keeps the built-in version.
    const theirs = (await request("GET", "/content/cards", null, other)).json();
    assert.equal(
      theirs.cards.find((c) => c.subject === "forage:crab").title,
      "螃蟹",
    );

    // Visitors read the owner's installed card through the share token.
    const worlds = (await request("GET", "/worlds")).json();
    const shared = await request("PUT", `/worlds/${worlds[0].id}/sharing`, {
      sharing: "link",
    });
    const token = shared.json().shareToken;
    const visiting = await request(
      "GET",
      `/content/cards?world=${worlds[0].id}&t=${encodeURIComponent(token)}`,
      null,
      other,
    );
    assert.equal(visiting.statusCode, 200, visiting.body);
    assert.equal(
      visiting.json().cards.find((c) => c.subject === "forage:crab").title,
      "小螃蟹",
    );
    // Without the token the peek is refused.
    assert.equal(
      (
        await request(
          "GET",
          `/content/cards?world=${worlds[0].id}`,
          null,
          other,
        )
      ).statusCode,
      403,
    );

    // Retire + uninstall falls back to the built-in card.
    await pool.query(
      "UPDATE content_items SET status='retired' WHERE id='forage-crab'",
    );
    const fallback = (await request("GET", "/content/cards")).json();
    assert.equal(
      fallback.cards.find((c) => c.subject === "forage:crab").title,
      "螃蟹",
    );
  } finally {
    if (flagBefore === undefined) delete process.env.KNOWLEDGE_CARDS_ENABLED;
    else process.env.KNOWLEDGE_CARDS_ENABLED = flagBefore;
    await pool.query("DELETE FROM island_installs WHERE item_id='forage-crab'");
    await pool.query("DELETE FROM content_versions WHERE item_id='forage-crab'");
    await pool.query("DELETE FROM content_items WHERE id='forage-crab'");
  }
});

test("speaking entities: species, residents and sign devices resolve behind their flag", async () => {
  // The mock upstream captures each request's system prompt.
  let prompts = [];
  const upstream = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const { messages, stream } = JSON.parse(body);
      if (!stream) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ intent: "先打招呼", skill: null, arguments: {} }) } }] }));
        return;
      }
      prompts.push(messages[0].content);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"content":"好"}}]}\n\n');
      res.write('data: {"choices":[{"finish_reason":"stop"}]}\n\n');
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const llmApp = await createApplication({
    ...config,
    llm: {
      baseUrl: `http://127.0.0.1:${upstream.address().port}`,
      apiKey: "test-key",
      model: "test-model",
      ttsModel: "test-tts",
      ttsVoice: null,
    },
  });
  const llm = llmApp.getHttpAdapter().getInstance();
  const npc = (payload, cookie = owner) =>
    llm.inject({
      method: "POST",
      url: "/api/npc/chat",
      headers: { origin, ...(cookie ? { cookie } : {}) },
      payload,
    });
  const flagBefore = process.env.SPEAKING_ENTITIES_ENABLED;
  try {
    // Flag off: new subject families refuse, and refuse before any LLM work.
    delete process.env.SPEAKING_ENTITIES_ENABLED;
    assert.equal(
      (await npc({ speakerId: "species:fox", message: "你好" })).json()
        .error.code,
      "FEATURE_DISABLED",
    );

    process.env.SPEAKING_ENTITIES_ENABLED = "true";
    prompts = [];
    let r = await npc({ speakerId: "species:fox", message: "你好" });
    assert.equal(r.statusCode, 200, r.body);
    assert.match(prompts[0], /小狐狸/);
    assert.match(prompts[0], /机灵、热情/);
    const { rows: foxMemory } = await pool.query(
      "SELECT 1 FROM agent_threads WHERE user_id=$1 AND owner_id=$1 AND speaker_key='species:fox'",
      [(await llm.inject({ method: "GET", url: "/api/auth/me", headers: { origin, cookie: owner } })).json().id],
    );
    assert.equal(foxMemory.length, 1);

    r = await npc({ speakerId: "resident:团团", message: "你好" });
    assert.equal(r.statusCode, 200, r.body);
    assert.match(prompts.at(-1), /团团/);

    r = await npc({ speakerId: "species:cat", message: "你好，小猫" });
    assert.equal(r.statusCode, 200, r.body);
    assert.match(prompts.at(-1), /几何小猫/);
    r = await npc({ speakerId: "resident:方方", message: "你叫什么名字" });
    assert.equal(r.statusCode, 200, r.body);
    assert.match(prompts.at(-1), /方方/);

    assert.equal(
      (await npc({ speakerId: "resident:不存在", message: "你好" })).json()
        .error.code,
      "NPC_NOT_FOUND",
    );
    assert.equal(
      (await npc({ speakerId: "nonsense:x", message: "你好" })).json().error
        .code,
      "NPC_NOT_FOUND",
    );

    // A talking sign needs a placed island:sign on a readable island.
    const parent = (
      await llm.inject({
        method: "POST",
        url: "/api/worlds",
        headers: { origin, cookie: owner },
        payload: { name: "说话牌测试", seed: 20261017 },
      })
    ).json();
    const room = (
      await llm.inject({
        method: "POST",
        url: `/api/worlds/${parent.id}/scenes/library`,
        headers: { origin, cookie: owner },
        payload: {},
      })
    ).json();
    const devId = randomUUID(),
      leaseDevice = randomUUID();
    const lease = (
      await llm.inject({
        method: "POST",
        url: `/api/worlds/${room.id}/lease`,
        headers: { origin, cookie: owner },
        payload: { deviceId: leaseDevice },
      })
    ).json();
    const sign = {
      id: devId,
      definitionId: "island:sign",
      definitionVersion: 1,
      dataVersion: 1,
      placement: {
        state: "placed",
        x: 17,
        y: 0,
        z: -10,
        rotation: 0,
        support: { type: "ground" },
      },
      payload: {
        kind: "sign",
        lines: ["欢迎来到书屋", "慢慢走", "轻轻说", "读完放回去"],
      },
    };
    const saved = await llm.inject({
      method: "PUT",
      url: `/api/worlds/${room.id}`,
      headers: { origin, cookie: owner },
      payload: {
        baseRevision: room.revision,
        deviceId: leaseDevice,
        idempotencyKey: randomUUID(),
        capabilities: ["constructionV1", "devicesV1", "sceneContentV1"],
        leaseToken: lease.token,
        operations: [{ op: "device.put", expected: null, device: sign }],
      },
    });
    assert.equal(saved.statusCode, 200, saved.body);

    // A sign on someone else's island cannot be addressed without a token.
    assert.equal(
      (await npc({ speakerId: `device:${devId}`, message: "你好" })).json()
        .error.code,
      "NPC_NOT_FOUND",
    );
    prompts = [];
    r = await npc({
      speakerId: `device:${devId}`,
      message: "你好",
      world: room.id,
    });
    assert.equal(r.statusCode, 200, r.body);
    assert.match(prompts[0], /告示牌/);
    assert.match(prompts[0], /欢迎来到书屋/);

    // Sharing the island lets a visitor chat with the same sign.
    const shared = (
      await llm.inject({
        method: "PUT",
        url: `/api/worlds/${parent.id}/sharing`,
        headers: { origin, cookie: owner },
        payload: { sharing: "link" },
      })
    ).json();
    r = await npc(
      {
        speakerId: `device:${devId}`,
        message: "你好",
        world: room.id,
        token: shared.shareToken,
      },
      other,
    );
    assert.equal(r.statusCode, 200, r.body);

    // Legacy bare slugs keep their old failure mode (nothing installed).
    assert.equal(
      (await npc({ speakerId: "moon-cat", message: "你好" })).json().error
        .code,
      "NPC_NOT_FOUND",
    );
  } finally {
    if (flagBefore === undefined) delete process.env.SPEAKING_ENTITIES_ENABLED;
    else process.env.SPEAKING_ENTITIES_ENABLED = flagBefore;
    await llmApp.close();
    upstream.close();
  }
});

test("dinosaur park is an owned, independently saved scene with protected habitats", async () => {
  const parent = (await request("POST", "/worlds", { seed: 717, name: "恐龙公园测试" })).json();
  const before = (await request("GET", `/worlds/${parent.id}`)).json();
  const url = `/worlds/${parent.id}/scenes/dinosaur`;
  assert.equal((await request("POST", url, {}, other)).statusCode, 404);
  const opened = await Promise.all([request("POST", url, {}), request("POST", url, {})]);
  assert.equal(opened[0].statusCode, 201, opened[0].body);
  const park = opened[0].json();
  assert.equal(park.id, opened[1].json().id);
  assert.equal(park.snapshot.scene, "dinosaur");
  const id = randomUUID();
  const lease = (await request("POST", `/worlds/${park.id}/lease`, { deviceId: id })).json();
  const edit = { baseRevision: 1, leaseToken: lease.token, deviceId: id, idempotencyKey: randomUUID(), operations: [{ op: "place", entity: { id: "park-flower", kind: "flower", x: -75, z: 55, seed: 11, growth: 1 } }] };
  // Pick an empty legal spot in case this seed already planted the first candidate.
  for (let x = -82; x <= -68; x += 2) {
    for (let z = 44; z <= 66; z += 2) {
      if (dinosaurPlacementError({ x, z }, park.snapshot.entities, undefined, "flower") === null) {
        edit.operations[0].entity.x = x; edit.operations[0].entity.z = z;
      }
    }
  }
  const saved = await request("PUT", `/worlds/${park.id}`, edit);
  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal(saved.json().revision, 2);
  assert.deepEqual((await request("POST", url, {})).json(), saved.json());
  assert.deepEqual((await request("GET", `/worlds/${parent.id}`)).json(), before);
  const rejected = await request("PUT", `/worlds/${park.id}`, { ...edit, baseRevision: 2, idempotencyKey: randomUUID(), operations: [{ op: "place", entity: { ...edit.operations[0].entity, id: "blocked-nest", x: 43, z: -32 } }] });
  assert.equal(rejected.statusCode, 422, rejected.body);
  assert.equal((await request("GET", `/worlds/${park.id}`, null, other)).statusCode, 404);
});
