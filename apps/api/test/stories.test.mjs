import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { migrateTestDatabase } from "../../../scripts/migrate-test-database.mjs";
import { createApplication } from "../dist/app.js";
import { LlmService } from "../dist/core/llm.js";
import { parseStoryCompletion } from "../dist/studio/stories.js";
import { sampleStory } from "../../../open/packages/contracts/dist/index.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("Explicit _test database required");
const pool = new pg.Pool({
  connectionString: databaseUrl,
  connectionTimeoutMillis: 3000,
});
const origin = "http://localhost:5193";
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
    llm: {
      baseUrl: "https://example.invalid/v1",
      apiKey: "fixture",
      model: "fixture",
    },
  });
  http = app.getHttpAdapter().getInstance();
  for (const who of ["owner", "other"]) {
    const r = await req(
      "POST",
      "/auth/development",
      { name: "story_" + who + "_" + randomUUID().slice(0, 8) },
      "",
    );
    ok(r, 201);
    const cookie = r.headers["set-cookie"].split(";")[0];
    if (who === "owner") owner = cookie;
    else other = cookie;
  }
});
after(async () => {
  await app?.close();
  await pool.end();
});
test("story endpoints require ownership and origin and never cache private drafts", async () => {
  const anonymous = await req("GET", "/stories", undefined, "");
  assert.equal(anonymous.statusCode, 401);
  assert.match(anonymous.headers["cache-control"], /no-store/);
  assert.equal(
    (await req("POST", "/stories/generate", {}, "")).statusCode,
    401,
  );
  const cross = await http.inject({
    method: "PUT",
    url: "/api/stories/" + randomUUID(),
    headers: { origin: "https://evil.invalid", cookie: owner },
    payload: {},
  });
  assert.equal(cross.statusCode, 403);
});
test("cloud saves replay once, isolate owners and reject conflicting revisions", async () => {
  const id = randomUUID(),
    story = sampleStory(),
    payload = { expectedRevision: 0, story };
  const saved = ok(await req("PUT", "/stories/" + id, payload));
  assert.equal(saved.revision, 1);
  assert.equal(ok(await req("PUT", "/stories/" + id, payload)).revision, 1);
  assert.equal(
    (await req("PUT", "/stories/" + id, payload, other)).statusCode,
    404,
  );
  assert.equal(
    ok(await req("GET", "/stories", undefined, other)).stories.length,
    0,
  );
  const results = await Promise.all([
    req("PUT", "/stories/" + id, {
      expectedRevision: 1,
      story: { ...story, title: "第一稿" },
    }),
    req("PUT", "/stories/" + id, {
      expectedRevision: 1,
      story: { ...story, title: "另一稿" },
    }),
  ]);
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 409]);
  const list = ok(await req("GET", "/stories"));
  assert.equal(list.stories.find((s) => s.id === id).revision, 2);
});
test("incomplete branches can be saved as drafts; malformed payloads cannot", async () => {
  const story = sampleStory();
  story.nodes[0].choices[0].next = "missing";
  ok(
    await req("PUT", "/stories/" + randomUUID(), {
      expectedRevision: 0,
      story,
    }),
  );
  assert.equal(
    (
      await req("PUT", "/stories/" + randomUUID(), {
        expectedRevision: 0,
        story: { ...story, script: "execute" },
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (await req("PUT", "/stories/not-a-uuid", { expectedRevision: 0, story }))
      .statusCode,
    400,
  );
});
test("AI output is a validated proposal, never an automatic draft save", async () => {
  const llm = app.get(LlmService);
  const saved = llm.completion;
  let calls = 0;
  llm.completion = async () => {
    calls++;
    return JSON.stringify(sampleStory());
  };
  try {
    const before = ok(await req("GET", "/stories")).stories;
    const brief = {
      theme: "准备一次观星会",
      mood: "温暖",
      cast: ["umbreon", "pikachu", "sylveon"],
      scene: "starlight",
    };
    assert.equal(
      ok(await req("POST", "/stories/generate", brief), 201).story.title,
      sampleStory().title,
    );
    assert.deepEqual(ok(await req("GET", "/stories")).stories, before);
    assert.equal(
      (await req("POST", "/stories/generate", { ...brief, cast: [] }))
        .statusCode,
      400,
    );
    assert.equal(calls, 1);
    llm.completion = async () =>
      JSON.stringify({ ...sampleStory(), entry: "missing" });
    assert.equal(
      (await req("POST", "/stories/generate", brief)).statusCode,
      502,
    );
    llm.completion = async () => JSON.stringify(sampleStory());
    assert.equal(
      (await req("POST", "/stories/generate", { ...brief, cast: ["umbreon"] }))
        .statusCode,
      502,
    );
  } finally {
    llm.completion = saved;
  }
});
test("AI parsing rejects unknown actions and broken routes without leaking model output", () => {
  assert.deepEqual(
    parseStoryCompletion("```json\n" + JSON.stringify(sampleStory()) + "\n```"),
    sampleStory(),
  );
  for (const raw of [
    "secret-provider-error",
    JSON.stringify({ ...sampleStory(), reward: 100 }),
    JSON.stringify({ ...sampleStory(), nodes: [] }),
  ]) {
    assert.throws(
      () => parseStoryCompletion(raw),
      (e) =>
        e.getStatus() === 502 && !e.message.includes("secret-provider-error"),
    );
  }
});

test("concurrent creation using the same ID cannot overwrite another owner's draft", async () => {
  const id = randomUUID(),
    story = sampleStory();
  const results = await Promise.all([
    req("PUT", "/stories/" + id, {
      expectedRevision: 0,
      story: { ...story, title: "owner" },
    }),
    req(
      "PUT",
      "/stories/" + id,
      { expectedRevision: 0, story: { ...story, title: "other" } },
      other,
    ),
  ]);
  assert.equal(results.filter((r) => r.statusCode === 200).length, 1);
  assert.ok(results.some((r) => [404, 409].includes(r.statusCode)));
  const lists = await Promise.all([
    req("GET", "/stories"),
    req("GET", "/stories", undefined, other),
  ]);
  const matches = lists
    .map((r, i) => ({
      draft: ok(r).stories.find((s) => s.id === id),
      name: i === 0 ? "owner" : "other",
    }))
    .filter((x) => x.draft);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].draft.story.title, matches[0].name);
  assert.equal(matches[0].draft.revision, 1);
});
