import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { createApplication } from "../dist/app.js";
import { appReturnPath } from "../dist/joyhouse-auth.js";
import { migrateTestDatabase } from "../../../scripts/migrate-test-database.mjs";
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("explicit *_test database required");
const pool = new pg.Pool({ connectionString: databaseUrl });
const origin = "http://localhost:5178",
  adminOrigin = "http://localhost:5179";
const suffix = randomUUID().slice(0, 8),
  lessonId = `learn-${suffix}`;
let app, http, owner, other, admin, world, lesson, session;
const request = (method, path, payload, cookie = owner, from = origin) =>
  http.inject({
    method,
    url: `/api${path}`,
    headers: { origin: from, ...(cookie ? { cookie } : {}) },
    ...(payload === undefined ? {} : { payload }),
  });
async function login(name) {
  const r = await request("POST", "/auth/development", { name }, "");
  assert.equal(r.statusCode, 201);
  return r.headers["set-cookie"].split(";")[0];
}
const context = () => ({
  worldId: world.id,
  scene: "library",
  position: { x: 2, z: 3, yaw: 1 },
});
const adminRequest = (method, path, body) =>
  request(method, path, body, admin, adminOrigin);
before(async () => {
  await migrateTestDatabase(pool);
  process.env.LEARNING_ENABLED = "true";
  app = await createApplication({
    databaseUrl,
    origin,
    origins: [origin, adminOrigin],
    adminOrigins: [adminOrigin],
    adminSubjects: [`learn_admin_${suffix}`],
    production: false,
    devAuth: true,
    physicsEnabled: true,
    host: "127.0.0.1",
    port: 0,
    websiteId: "",
    websiteSecret: "",
    h5Id: "",
    h5Secret: "",
    platformId: "",
  });
  http = app.getHttpAdapter().getInstance();
  owner = await login(`learn_owner_${suffix}`);
  other = await login(`learn_other_${suffix}`);
  admin = await login(`learn_admin_${suffix}`);
  world = (
    await request("POST", "/worlds", { seed: 180, name: "学习任务测试" })
  ).json();
  const seed = (
    await pool.query(
      "SELECT definition FROM content_versions WHERE item_id='cat-shape-lab' AND version=1",
    )
  ).rows[0].definition;
  lesson = { ...seed, id: lessonId };
});
after(async () => {
  await app?.close();
  await pool.end();
});
test("learning is gated, private, and admin publication uses versioned content", async () => {
  delete process.env.LEARNING_ENABLED;
  assert.equal(
    (await request("GET", "/learning/catalog")).json().error.code,
    "FEATURE_DISABLED",
  );
  process.env.LEARNING_ENABLED = "true";
  assert.equal(
    (await request("GET", "/learning/catalog", undefined, "")).statusCode,
    401,
  );
  assert.equal(
    (
      await request(
        "PUT",
        `/admin/lessons/${lessonId}`,
        { definition: lesson },
        owner,
        adminOrigin,
      )
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await adminRequest("PUT", `/admin/lessons/${lessonId}`, {
        definition: lesson,
      })
    ).statusCode,
    200,
  );
  assert.equal(
    (
      await request("POST", `/learning/lessons/${lessonId}/start`, {
        returnContext: context(),
      })
    ).statusCode,
    404,
  );
  assert.equal(
    (await adminRequest("POST", `/admin/lessons/${lessonId}/publish`)).json()
      .version,
    1,
  );
  const catalog = (await request("GET", "/learning/catalog")).json();
  const entry = catalog.lessons.find((l) => l.lesson.id === lessonId);
  assert.ok(entry);
  assert.equal(entry.lesson.steps[1].correctIndex, undefined);
  const otherWorld = (
    await request("POST", "/worlds", { seed: 181 }, other)
  ).json();
  assert.equal(
    (
      await request("POST", `/learning/lessons/${lessonId}/start`, {
        returnContext: { ...context(), worldId: otherWorld.id },
      })
    ).statusCode,
    404,
  );
  const results = await Promise.all(
    [1, 2].map(() =>
      request("POST", `/learning/lessons/${lessonId}/start`, {
        returnContext: context(),
      }),
    ),
  );
  assert.equal(results[0].statusCode, 201);
  assert.equal(results[0].json().id, results[1].json().id);
  session = (
    await request("GET", `/learning/sessions/${results[0].json().id}`)
  ).json();
  assert.equal(session.version, 1);
  assert.deepEqual(session.returnContext, context());
  assert.equal(
    (await request("GET", `/learning/sessions/${session.id}`, undefined, other))
      .statusCode,
    404,
  );
  assert.equal(
    (
      await request(
        "PUT",
        `/learning/sessions/${session.id}/steps/observe`,
        { revision: session.revision, response: true, complete: true },
        other,
      )
    ).statusCode,
    404,
  );
});
test("sequential completion, wrong answers, conflicts, frozen version and idempotent awards", async () => {
  const step = (id, response, complete = true, revision = session.revision) =>
    request("PUT", `/learning/sessions/${session.id}/steps/${id}`, {
      revision,
      response,
      complete,
    });
  assert.equal((await step("count", 2)).json().error.code, "STEP_ORDER");
  const initialRevision = session.revision;
  session = (await step("observe", true)).json();
  assert.deepEqual(session.completedSteps, ["observe"]);
  assert.equal(
    (await step("observe", true, true, initialRevision)).json().revision,
    session.revision,
  );
  assert.equal((await step("count", 0)).json().error.code, "TRY_AGAIN");
  assert.equal(
    (await step("count", 2, false, initialRevision)).json().error.code,
    "LEARNING_CONFLICT",
  );
  session = (await step("count", 1, false)).json();
  assert.equal(session.responses.count, 1);
  assert.equal(session.completedSteps.length, 1);
  const revised = {
    ...lesson,
    title: "新版小猫",
    steps: lesson.steps.map((s) =>
      s.kind === "choice" ? { ...s, correctIndex: 0 } : s,
    ),
  };
  await adminRequest("PUT", `/admin/lessons/${lessonId}`, {
    definition: revised,
  });
  assert.equal(
    (await adminRequest("POST", `/admin/lessons/${lessonId}/publish`)).json()
      .version,
    2,
  );
  await adminRequest("POST", `/admin/lessons/${lessonId}/retire`);
  assert.equal(
    (
      await request(
        "POST",
        `/learning/lessons/${lessonId}/start`,
        { returnContext: { worldId: null, scene: "island" } },
        other,
      )
    ).statusCode,
    404,
  );
  session = (await step("count", 2)).json();
  assert.equal(session.version, 1);
  assert.equal(session.lesson.title, lesson.title);
  const art = { headWidth: 1.2, color: "#91b7d5", note: "" };
  assert.equal(
    (await step("create", art)).json().error.code,
    "REFLECTION_REQUIRED",
  );
  session = (await step("create", art, false)).json();
  assert.equal(session.status, "active");
  art.note = "我发现宽一点的头看起来圆圆的。";
  const completeRevision = session.revision;
  const completed = await Promise.all([
    step("create", art),
    step("create", art),
  ]);
  assert.equal(completed[0].statusCode, 200);
  assert.equal(completed[1].statusCode, 200);
  session = completed[0].json();
  assert.equal(session.status, "completed");
  assert.ok(session.badge);
  assert.equal(session.revision, completeRevision + 1);
  assert.equal(
    (
      await pool.query(
        "SELECT count(*) FROM learning_awards WHERE session_id=$1",
        [session.id],
      )
    ).rows[0].count,
    "1",
  );
  const stored = (
    await request("GET", `/learning/sessions/${session.id}`)
  ).json();
  assert.deepEqual(stored.responses.create, art);
});
test("prerequisites are checked on server, and local OAuth return paths are allowlisted", async () => {
  const next = { ...lesson, id: `next-${suffix}`, prerequisite: lessonId };
  await adminRequest("PUT", `/admin/lessons/${next.id}`, { definition: next });
  await adminRequest("POST", `/admin/lessons/${next.id}/publish`);
  assert.equal(
    (
      await request(
        "POST",
        `/learning/lessons/${next.id}/start`,
        { returnContext: { worldId: null, scene: "island" } },
        other,
      )
    ).json().error.code,
    "PREREQUISITE",
  );
  assert.equal(
    (
      await request("POST", `/learning/lessons/${next.id}/start`, {
        returnContext: context(),
      })
    ).statusCode,
    201,
  );
  for (const invalid of [
    "//evil.example",
    "/learn?redirect=https://evil.example",
    "/learn/../admin",
    "/learn\\evil",
    "https://evil.example",
    null,
  ])
    assert.equal(appReturnPath(invalid), "/island");
  assert.equal(appReturnPath("/learn"), "/learn");
  assert.equal(
    appReturnPath(`/learn/sessions/${session.id}`),
    `/learn/sessions/${session.id}`,
  );
  // A course cannot overwrite a book through the generic CMS upsert.
  const bookId = `book-${suffix}`;
  await pool.query(
    "INSERT INTO content_items(id,kind,definition) VALUES($1,'book','{}')",
    [bookId],
  );
  assert.equal(
    (
      await adminRequest("PUT", `/admin/lessons/${bookId}`, {
        definition: { ...lesson, id: bookId },
      })
    ).json().error.code,
    "CONTENT_KIND_CONFLICT",
  );
});

test("OAuth callback uses the browser-bound learning return path, not callback input", async () => {
  const oauthApp = await createApplication({
    databaseUrl,
    origin,
    origins: [origin],
    adminOrigins: [],
    adminSubjects: [],
    production: false,
    devAuth: false,
    host: "127.0.0.1",
    port: 0,
    websiteId: "",
    websiteSecret: "",
    h5Id: "",
    h5Secret: "",
    platformId: "",
    joyhouseOAuth: {
      origin: "https://auth.example.test",
      clientId: "learning-test",
    },
  });
  const inject = oauthApp
    .getHttpAdapter()
    .getInstance()
    .inject.bind(oauthApp.getHttpAdapter().getInstance());
  const originalFetch = globalThis.fetch;
  try {
    const destination = `/learn/sessions/${session.id}`;
    const start = await inject({
      method: "GET",
      url: `/api/auth/joyhouse/start?mode=scan&returnTo=${encodeURIComponent(destination)}`,
    });
    assert.equal(start.statusCode, 302);
    const state = new URL(start.headers.location).searchParams.get("state");
    const cookie = start.headers["set-cookie"].split(";")[0];
    globalThis.fetch = async (url, options) => {
      assert.equal(String(url), "https://auth.example.test/oauth/token");
      assert.ok(JSON.parse(options.body).code_verifier);
      return new Response(
        JSON.stringify({
          account: {
            user_id: `learn_oauth_${suffix}`,
            status: "active",
            display_name: "学习登录测试",
          },
        }),
        { status: 200 },
      );
    };
    const result = await inject({
      method: "GET",
      url: `/api/auth/joyhouse/callback?state=${state}&code=abcdefghijklmnopqrstuvwx&returnTo=https://evil.example`,
      headers: { cookie },
    });
    assert.equal(result.statusCode, 302);
    assert.equal(result.headers.location, `${origin}${destination}`);
    const replay = await inject({
      method: "GET",
      url: `/api/auth/joyhouse/callback?state=${state}&code=abcdefghijklmnopqrstuvwx`,
      headers: { cookie },
    });
    assert.equal(replay.statusCode, 400);
  } finally {
    globalThis.fetch = originalFetch;
    await oauthApp.close();
  }
});

test("geometry series validates observations, targets, training and unlocks with cloud replay", async () => {
  const catalog = (await request("GET", "/learning/catalog")).json();
  const series = catalog.lessons.filter(
    (x) => x.lesson.series?.id === "geometry-ai",
  );
  assert.equal(series.length, 5);
  assert.ok(series.every((x) => x.lesson.goals.length >= 2));
  const start = async (id) => {
    const r = await request("POST", `/learning/lessons/${id}/start`, {
      returnContext: { worldId: null, scene: "island" },
    });
    assert.equal(r.statusCode, 201);
    return r.json();
  };
  let current = await start("geometry-03-features");
  const submit = async (id, response, complete = true) =>
    request("PUT", `/learning/sessions/${current.id}/steps/${id}`, {
      revision: current.revision,
      response,
      complete,
    });
  let work = {
    type: "geometry",
    solid: "cone",
    height: 2,
    size: 1.3,
    observed: [],
    note: "高变了，顶点数量没有变。",
  };
  assert.equal(
    (await submit("explore", work)).json().error.code,
    "OBSERVE_SOLIDS",
  );
  current = (await submit("explore", work, false)).json();
  assert.deepEqual(
    (await request("GET", `/learning/sessions/${current.id}`)).json().responses
      .explore,
    work,
  );
  work.observed = ["triangular-pyramid", "square-pyramid", "cylinder", "cone"];
  current = (await submit("explore", work)).json();
  assert.equal(
    (await submit("explore", work)).json().revision,
    current.revision,
  );
  current = (await submit("think", 2)).json();
  assert.equal(current.status, "completed");
  current = await start("geometry-04-parameters");
  assert.equal(
    (await submit("explore", work)).json().error.code,
    "MODEL_TARGET",
  );
  work = { ...work, height: 2.6, size: 0.9 };
  current = (await submit("explore", work)).json();
  current = (await submit("think", 0)).json();
  assert.equal(current.status, "completed");
  current = await start("geometry-05-learning");
  const model = { type: "model", weight: 1, note: "训练让误差降低。" };
  assert.equal((await submit("train", model)).json().error.code, "MODEL_ERROR");
  current = (await submit("train", model, false)).json();
  current = (await submit("train", { ...model, weight: 2 })).json();
  assert.equal(
    (await submit("adapt", { ...model, weight: 2 })).json().error.code,
    "MODEL_ERROR",
  );
  assert.equal(
    (await submit("adapt", { ...model, weight: 3, note: "" })).json().error
      .code,
    "REFLECTION_REQUIRED",
  );
  current = (await submit("adapt", { ...model, weight: 3 })).json();
  current = (await submit("think", 1)).json();
  assert.equal(current.status, "completed");
  assert.ok(current.badge);
  const otherStart = await request(
    "POST",
    "/learning/lessons/geometry-05-learning/start",
    { returnContext: { worldId: null, scene: "island" } },
    other,
  );
  assert.equal(otherStart.json().error.code, "PREREQUISITE");
});

test("learning returns to an owned physical scene without creating a legacy world", async () => {
  const cookie = await login(`learn_phys_${suffix}`);
  const user = (await request("GET", "/auth/me", undefined, cookie)).json();
  const created = await request(
    "POST",
    "/physics/worlds",
    { id: randomUUID(), name: "新书屋" },
    cookie,
  );
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().id;
  const returnContext = {
    destination: "physics",
    worldId: id,
    scene: "library",
    position: null,
  };
  const start = (context = returnContext, account = cookie) =>
    request(
      "POST",
      "/learning/lessons/cat-shape-lab/start",
      { returnContext: context },
      account,
    );
  assert.equal((await start()).statusCode, 404, "unopened scene rejected");
  const opened = await request(
    "POST",
    `/physics/worlds/${id}/scenes/library`,
    {},
    cookie,
  );
  assert.equal(opened.statusCode, 200, opened.body);
  const started = await start();
  assert.equal(started.statusCode, 201, started.body);
  assert.deepEqual(started.json().returnContext, returnContext);
  assert.deepEqual(
    (
      await request(
        "GET",
        `/learning/sessions/${started.json().id}`,
        undefined,
        cookie,
      )
    ).json().returnContext,
    returnContext,
  );
  assert.equal(
    (await start(returnContext, other)).statusCode,
    404,
    "other owner's world rejected",
  );
  assert.equal(
    (await start({ ...returnContext, worldId: world.id })).statusCode,
    404,
    "legacy id cannot masquerade as physics",
  );
  assert.equal(
    (await start({ ...returnContext, worldId: null })).statusCode,
    400,
  );
  assert.equal(
    (await start({ ...returnContext, position: { x: 1, z: 2, yaw: 0 } }))
      .statusCode,
    400,
    "untrusted teleport rejected",
  );
  assert.equal(
    (await pool.query("SELECT 1 FROM worlds WHERE owner_id=$1", [user.id]))
      .rowCount,
    0,
  );
});
