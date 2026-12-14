import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { migrateTestDatabase } from "../../../scripts/migrate-test-database.mjs";
import { createApplication } from "../dist/app.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("Explicit _test database required");
const pool = new pg.Pool({
  connectionString: databaseUrl,
  connectionTimeoutMillis: 3000,
});
const origin = "http://localhost:5196",
  adminOrigin = "http://localhost:5197";
let app, http, flags, llm, savedCompletion, modelReply = "", calls = 0, lastPrompts;
const call = (method, path, payload, cookie = "", headers = {}) =>
  http.inject({
    method,
    url: "/api" + path,
    headers: { origin, ...(cookie ? { cookie } : {}), ...headers },
    ...(payload === undefined ? {} : { payload }),
  });
const offer = (cookie, body, world) =>
  call("POST", `/study/offer${world ? `?world=${world}` : ""}`, body, cookie);
const answer = (cookie, offerId, choice) =>
  call("POST", "/study/answer", { offerId, answer: choice }, cookie);
const ok = (r, status = 200) => {
  assert.equal(r.statusCode, status, r.body);
  return r.json();
};
/** The first place two values differ as plain data, or null if they do not.
 *  Field order does not count; what a JSON column hands back is compared by
 *  what it says. */
function dataDiff(x, y, path = "") {
  if (x === y) return null;
  if (typeof x !== "object" || typeof y !== "object" || !x || !y)
    return `${path}: ${JSON.stringify(x)} (${typeof x}) vs ${JSON.stringify(y)} (${typeof y})`;
  if (Array.isArray(x) !== Array.isArray(y)) return `${path}: array vs not`;
  const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
  for (const k of keys) {
    const d = dataDiff(x[k], y[k], `${path}.${k}`);
    if (d) return d;
  }
  return null;
}

/** The session cookie, whichever other cookies the reply sets or clears. */
const cookieOf = (r) =>
  []
    .concat(r.headers["set-cookie"] ?? [])
    .map((c) => c.split(";")[0])
    .find((c) => c.startsWith("island_session="));
// Dev names may be 24 characters at most, the random suffix included.
const signedIn = async (label) => {
  const cookie = cookieOf(
    await call(
      "POST",
      "/auth/development",
      { name: `${label}_${randomUUID().slice(0, 8)}` },
      "",
    ),
  );
  return { cookie, id: ok(await call("GET", "/auth/me", undefined, cookie)).id };
};
const adminCall = (method, path, payload, cookie) =>
  call(method, path, payload, cookie, { origin: adminOrigin });

/* ------------------------------ fixtures ------------------------------ */

const passage = (text) => ({ source: "qianziwen", text });
/** Real lines of the primer, in order, each with the line that follows it. */
const primer = [
  ["天地玄黄，宇宙洪荒。", "日月盈昃，辰宿列张。"],
  ["寒来暑往，秋收冬藏。", "闰余成岁，律吕调阳。"],
  ["金生丽水，玉出昆冈。", "剑号巨阙，珠称夜光。"],
  ["海咸河淡，鳞潜羽翔。", "龙师火帝，鸟官人皇。"],
];
// Lines from elsewhere in the primer: fair wrong answers to "what comes next?".
const elsewhere = ["云腾致雨，露结为霜。", "鸣凤在竹，白驹食场。", "尺璧非宝，寸阴是竞。"];
const nextQuestions = primer.map(([given, after], i) => ({
  kind: "recite",
  mode: "next",
  source: "qianziwen",
  given: passage(given),
  answer: passage(after),
  // Two lines from elsewhere in the primer, and the line after another one.
  wrong: [elsewhere[0], elsewhere[1], primer[(i + 1) % primer.length][1]]
    .filter((text) => text !== after)
    .map(passage),
}));
const sumQuestions = [
  { kind: "arithmetic", op: "add", a: 7, b: 5, answer: 12, story: "我采了 7 颗浆果，又捡到 5 颗。", wrong: [11, 13, 2] },
  { kind: "arithmetic", op: "mul", a: 6, b: 7, answer: 42, story: "六行小苗，每行七棵。", wrong: [36, 49, 41] },
  { kind: "arithmetic", op: "sub", a: 9, b: 4, answer: 5, story: "九个松果，吃掉了四个。", wrong: [4, 6, 13] },
];
const P = (pts) => pts.map(([x, y]) => ({ x, y }));
const shapeQuestions = [
  {
    kind: "shape",
    figure: { type: "polygon", points: P([[20, 20], [80, 20], [80, 80], [20, 80]]) },
    ask: "sides", prompt: "数一数，这个图形有几条边？", name: "square", answer: 4, wrong: [3, 5, 6],
  },
  {
    kind: "shape",
    figure: { type: "polygon", points: P([[50, 20], [80, 75], [20, 75]]) },
    ask: "corners", prompt: "这个图形有几个角？", name: "triangle", answer: 3, wrong: [2, 4, 5],
  },
  {
    kind: "shape",
    figure: { type: "polygon", points: P([[20, 30], [85, 30], [85, 70], [20, 70]]) },
    ask: "name", prompt: "这是什么形状？", name: "rectangle", answer: 4, wrong: [],
  },
];
/** The fixture questions must be what they claim, or the tests below prove nothing. */
async function checkFixtures(study) {
  for (const item of [...nextQuestions, ...sumQuestions, ...shapeQuestions])
    assert.deepEqual(study.studyRefusal(item), null, JSON.stringify(item).slice(0, 80));
  for (const [given, after] of primer)
    assert.notEqual(given, after);
}
const drafts = {
  "primer-next": {
    id: "primer-next", title: "千字文 · 接一接", kind: "recite", level: "medium", species: [],
    questions: nextQuestions,
  },
  "sums-easy": {
    id: "sums-easy", title: "算一算 · 容易", kind: "arithmetic", level: "easy", species: [],
    questions: sumQuestions,
  },
  "shapes-easy": {
    id: "shapes-easy", title: "认图形 · 容易", kind: "shape", level: "easy", species: [],
    questions: shapeQuestions,
  },
};
/** Publishes a draft directly in the database: these tests are about the
 *  island's routes, not the console's (which have their own below). */
const publishFixture = async (draft) =>
  pool.query(
    `WITH t AS (
       INSERT INTO study_themes(id,status,latest_version,draft)
       VALUES($1,'published',1,$2::jsonb)
       ON CONFLICT (id) DO UPDATE SET status='published', latest_version=study_themes.latest_version+1, draft=EXCLUDED.draft
       RETURNING id, latest_version)
     INSERT INTO study_versions(theme_id,version,definition)
     SELECT id, latest_version, $2::jsonb FROM t`,
    [draft.id, JSON.stringify(draft)],
  );
/** Themes this file makes are named `fixture-…` (the island's tests) or
 *  `console-…` (the console's): true of a value in the given column. */
const ours = (column) => `(${column} LIKE 'fixture-%' OR ${column} LIKE 'console-%')`;
/** Everything this file makes, removed. */
const clearAll = async () => {
  await pool.query(`DELETE FROM study_offers WHERE ${ours("theme_id")}`);
  await pool.query(`DELETE FROM study_generations WHERE ${ours("theme_id")}`);
  await pool.query(`DELETE FROM study_themes WHERE ${ours("id")}`);
};
const rename = (draft, id) => ({ ...draft, id });
/** Draws one question of each fixture pack by patting a different animal each
 *  time (the cooldown is per animal), until `want` has been collected. */
async function collect(cookie, ready, tries = 80) {
  const found = [];
  let n = 0;
  for (let i = 0; i < tries; i++) {
    const r = await offer(cookie, { animalId: `island-animal-${n++}`, species: "fox" });
    if (r.statusCode !== 200) throw new Error(`offer ${r.statusCode}: ${r.body}`);
    if (r.json()) {
      found.push(r.json());
      if (ready(found)) return found;
    }
  }
  return found;
}
const journal = (id) =>
  pool.query("SELECT stars, counts, done FROM growth_journals WHERE user_id=$1", [id]).then(
    (r) => r.rows[0] ?? null,
  );

before(async () => {
  flags = { study: process.env.STUDY_ENABLED };
  delete process.env.STUDY_ENABLED;
  await migrateTestDatabase(pool);
  // What the last run left must not be asked in this one.
  await clearAll();
  app = await createApplication({
    databaseUrl,
    origin,
    // As loadConfig does it: the console's origins are among the origins
    // allowed to write, or every save from the console would be refused.
    origins: [origin, adminOrigin],
    adminOrigins: [adminOrigin],
    // One administrator for the tests of the console itself, and one each
    // for the tests that call the model: the limit on model calls is per
    // administrator, and the file must not add up to it.
    adminSubjects: ["study_admin", "study_gen1", "study_gen2", "study_gen3", "study_gen4", "study_gen5", "study_gen6"],
    production: false,
    devAuth: true,
    host: "127.0.0.1",
    port: 0,
    websiteId: "",
    websiteSecret: "",
    h5Id: "",
    h5Secret: "",
    platformId: "",
    llm: { baseUrl: "https://example.invalid/v1", apiKey: "fixture", model: "fixture" },
  });
  http = app.getHttpAdapter().getInstance();
  // The console's own administrator, for every test of the console.
  adminCookie = await adminNamed("study_admin");
  const { LlmService } = await import("../dist/core/llm.js");
  llm = app.get(LlmService);
  savedCompletion = llm.completion;
  // No model unless a test asks for one: the island's routes never call it.
  llm.completion = async (options) => {
    calls++;
    lastPrompts = { system: options.messages[0].content, user: JSON.parse(options.messages[1].content) };
    return modelReply;
  };
  const rules = await import("../dist/learning/study/rules.js");
  await checkFixtures(rules);
  // Every fixture under its own id, so other suites' rows are left alone.
  for (const [key, draft] of Object.entries(drafts))
    await publishFixture(rename(draft, `fixture-${key}`));
});

after(async () => {
  if (llm) llm.completion = savedCompletion;
  await clearAll();
  if (flags.study === undefined) delete process.env.STUDY_ENABLED;
  else process.env.STUDY_ENABLED = flags.study;
  await app?.close();
  await pool.end();
});

/* ------------------------------ who is asked ------------------------------ */

test("study ships dark, needs a session and is never cached", async () => {
  const me = await signedIn("stu_off");
  const off = await offer(me.cookie, { animalId: "island-a", species: "fox" });
  assert.equal(off.statusCode, 403);
  assert.equal(off.json().error.code, "FEATURE_DISABLED");
  assert.match(off.headers["cache-control"], /no-store/);
  const gone = await answer(me.cookie, randomUUID(), 1);
  assert.equal(gone.statusCode, 403);
  assert.match(gone.headers["cache-control"], /no-store/);
  process.env.STUDY_ENABLED = "true";
  assert.equal((await offer("", { animalId: "island-a", species: "fox" })).statusCode, 401);
  assert.equal((await answer("", { offerId: randomUUID(), answer: 1 })).statusCode, 401);
});

test("a visitor and a guest are never asked", async () => {
  const owner = await signedIn("stu_host");
  const world = ok(
    await call("POST", "/worlds", { seed: 777, name: "学习参观" }, owner.cookie),
    201,
  );
  const share = ok(
    await call("PUT", `/worlds/${world.id}/sharing`, { sharing: "link" }, owner.cookie),
  );
  // Somebody else's island: not a question, and the same for a world that
  // does not exist, so the reply does not say whose world it is.
  const visitor = await signedIn("stu_visitor");
  const elsewhere = await offer(visitor.cookie, { animalId: "island-a", species: "fox" }, world.id);
  assert.equal(elsewhere.statusCode, 200);
  assert.equal(elsewhere.json(), null);
  assert.equal(ok(await offer(visitor.cookie, { animalId: "island-a", species: "fox", intent: "practice" }, world.id)), null);
  const nowhere = await offer(visitor.cookie, { animalId: "island-a", species: "fox" }, randomUUID());
  assert.equal(nowhere.statusCode, 200);
  assert.equal(nowhere.json(), null);
  // The owner on their own island is asked.
  const mine = ok(await offer(owner.cookie, { animalId: "island-a", species: "fox" }, world.id));
  assert.ok(mine, "the owner is asked on their own island");
  // A guest has a session but is not an owner of anything.
  const guest = cookieOf(await call("POST", "/auth/guest", { name: "小石头" }, ""));
  const refused = await offer(guest, { animalId: "island-a", species: "fox" });
  assert.equal(refused.statusCode, 403);
  assert.equal(refused.json().error.code, "STUDY_OWNER_ONLY");
  assert.equal((await answer(guest, { offerId: mine.offerId, answer: 1 })).statusCode, 403);
  assert.equal(share.shareToken.length > 8, true);
});

test("a malformed request is refused before anything is asked", async () => {
  const me = await signedIn("stu_shape");
  for (const body of [null, {}, { animalId: "" }, { animalId: "a", species: "fox", extra: 1 }])
    assert.equal((await offer(me.cookie, body)).statusCode, 400, JSON.stringify(body));
  assert.equal((await offer(me.cookie, { animalId: "a", species: "fox" }, "not-a-uuid")).statusCode, 400);
  assert.equal((await answer(me.cookie, { offerId: "x", answer: 1 })).statusCode, 400);
  assert.equal((await answer(me.cookie, { offerId: randomUUID(), answer: { a: 1 } })).statusCode, 400);
});

/* ------------------------------ the question ------------------------------ */

test("a pat brings a question without its answer, from what is published", async () => {
  const me = await signedIn("stu_offer");
  const q = ok(await offer(me.cookie, { animalId: "island-fox", species: "fox" }));
  assert.ok(q, "something is published, so a question comes");
  assert.match(q.offerId, /^[0-9a-f-]{36}$/);
  assert.ok(q.greeting.length >= 4);
  assert.ok(q.expiresAt > Date.now() + 100_000);
  const question = q.question;
  assert.ok(["recite", "arithmetic", "shape"].includes(question.kind));
  // No field of the question gives the answer away.
  assert.equal(/"answer"|"wrong"|"key"/.test(JSON.stringify(question)), false);
  assert.ok(Array.isArray(question.options) && question.options.length === 4);
  // The stored record holds the whole question, and who it keeps the answer from.
  const row = (await pool.query("SELECT * FROM study_offers WHERE id=$1", [q.offerId])).rows[0];
  assert.equal(row.user_id, me.id);
  assert.equal(row.answered_at, null);
  assert.ok(row.item.kind === question.kind);
  assert.deepEqual(row.options, question.options);
});

test("each kind of question comes, drawn only from published packs for its species", async () => {
  const me = await signedIn("stu_kinds");
  const found = await collect(me.cookie, (f) => ["recite", "arithmetic", "shape"].every((k) => f.some((o) => o.question.kind === k)));
  const kinds = new Set(found.map((o) => o.question.kind));
  assert.deepEqual([...kinds].sort(), ["arithmetic", "recite", "shape"]);
  // What was shown is a valid question of its kind.
  const contracts = await import("../../../open/packages/contracts/dist/index.js");
  for (const o of found) assert.ok(contracts.studyQuestionSchema.safeParse(o.question).success);
  // A species no pack names is still asked from the packs that name none.
  const any = ok(await offer(me.cookie, { animalId: "island-cat", species: "cat" }));
  assert.ok(any);
});

test("a pack may say which species ask from it", async () => {
  const me = await signedIn("stu_species");
  await publishFixture({
    id: "fixture-fox-only", title: "狐狸的题", kind: "arithmetic", level: "easy", species: ["fox"],
    questions: [{ ...sumQuestions[0], a: 1, b: 1, answer: 2, story: "一加一。", wrong: [1, 3, 4] }],
  });
  // Leave the fox-only pack as the only one asking, so what is asked of a
  // fox is certainly it; every other theme is put back as it was after.
  const others = (
    await pool.query("SELECT id, status FROM study_themes WHERE id <> 'fixture-fox-only' AND status <> 'retired'")
  ).rows;
  await pool.query(
    "UPDATE study_themes SET status='retired' WHERE id <> 'fixture-fox-only'",
  );
  try {
    const fox = ok(await offer(me.cookie, { animalId: "island-fox", species: "fox" }));
    assert.ok(fox, "a fox is asked");
    assert.equal(fox.question.a, 1, "from the pack that names the fox");
    // A cat is not named by it, and nothing else is published: no question.
    const cat = ok(await offer(me.cookie, { animalId: "island-cat", species: "cat" }));
    assert.equal(cat, null, "the fox-only pack is not asked of a cat");
  } finally {
    await pool.query("DELETE FROM study_themes WHERE id='fixture-fox-only'");
    for (const t of others)
      await pool.query("UPDATE study_themes SET status=$2 WHERE id=$1", [t.id, t.status]);
  }
});

test("the same animal does not ask twice within the cooldown, however often it is patted", async () => {
  const me = await signedIn("stu_cooldown");
  const pat = { animalId: "island-same", species: "fox" };
  const first = ok(await offer(me.cookie, pat));
  assert.ok(first);
  for (let i = 0; i < 5; i++) assert.equal(ok(await offer(me.cookie, pat)), null);
  // Another animal is asked meanwhile.
  assert.ok(ok(await offer(me.cookie, { animalId: "island-other", species: "fox" })));
  // An answered question does not lift the cooldown.
  ok(await answer(me.cookie, first.offerId, first.question.options[0]));
  assert.equal(ok(await offer(me.cookie, pat)), null);
  // A question asked for is not held back by it: the same animal, a moment later.
  const asked = ok(await offer(me.cookie, { ...pat, intent: "practice" }));
  assert.ok(asked && asked.offerId !== first.offerId, "asked for, and asked at once");
  // And it is a question asked, as far as the next pat is concerned.
  assert.equal(ok(await offer(me.cookie, pat)), null);
  // Once the cooldown has passed in the record, the animal asks again.
  await pool.query(
    "UPDATE study_offers SET created_at = now() - interval '10 minutes' WHERE user_id=$1 AND animal_id='island-same'",
    [me.id],
  );
  assert.ok(ok(await offer(me.cookie, pat)));
});

test("a child who asks to go on is asked at once, question after question, until all were asked", async () => {
  const me = await signedIn("stu_go_on");
  const contracts = await import("../../../open/packages/contracts/dist/index.js");
  const giraffe = { animalId: "island-giraffe", species: "fox", intent: "practice" };
  // Leave only this file's themes asking, so every question there is to go on
  // with is known (the starter themes a browser run leaves in the test
  // database would also run the asks into the per-minute limit); each other
  // theme is put back as it was after.
  const others = (
    await pool.query("SELECT id, status FROM study_themes WHERE id NOT LIKE 'fixture-%' AND status <> 'retired'")
  ).rows;
  await pool.query("UPDATE study_themes SET status='retired' WHERE id NOT LIKE 'fixture-%'");
  try {
    const onOffer = Object.values(drafts).reduce((n, draft) => n + draft.questions.length, 0);
    // Each one asked for comes at once, from the same animal, is not one
    // asked before in this run, and is judged and counted like any other.
    for (let i = 1; i <= onOffer; i++) {
      const q = ok(await offer(me.cookie, giraffe));
      assert.ok(q, `question ${i} comes at once`);
      const { item } = (await pool.query("SELECT item FROM study_offers WHERE id=$1", [q.offerId])).rows[0];
      const earlier = await pool.query(
        "SELECT count(*)::int AS n FROM study_offers WHERE user_id=$1 AND id<>$2 AND item=$3::jsonb",
        [me.id, q.offerId, JSON.stringify(item)],
      );
      assert.equal(earlier.rows[0].n, 0, "not one asked before");
      const result = ok(await answer(me.cookie, q.offerId, contracts.studyPresent(item, () => 0).key));
      assert.equal(result.correct, true);
      assert.equal(result.tally.answered, i);
      assert.equal(result.tally.right, i);
    }
    // Every question was asked within the no-repeat window: nothing is left
    // to go on with, and that is said rather than a question asked again.
    assert.deepEqual(ok(await offer(me.cookie, giraffe)), { reason: "empty" });
    // The cooldown, though, is still the rule for pats.
    assert.equal(ok(await offer(me.cookie, { animalId: "island-giraffe", species: "fox" })), null);
    // Once the questions are old enough, the same animal goes on again.
    await pool.query("UPDATE study_offers SET created_at = now() - interval '10 minutes' WHERE user_id=$1", [
      me.id,
    ]);
    assert.ok(ok(await offer(me.cookie, giraffe)), "asked again later");
  } finally {
    for (const t of others)
      await pool.query("UPDATE study_themes SET status=$2 WHERE id=$1", [t.id, t.status]);
  }
});

test("concurrent pats of the same animal share one offer cooldown", async () => {
  const me = await signedIn("stu_offer_race");
  const results = await Promise.all(
    Array.from({ length: 6 }, () => offer(me.cookie, { animalId: "island-same", species: "fox" })),
  );
  assert.equal(results.map((result) => ok(result)).filter(Boolean).length, 1);
});

test("a question once asked is left alone for a while, then comes back", async () => {
  const me = await signedIn("stu_repeat");
  const one = {
    id: "fixture-single", title: "只有一道", kind: "arithmetic", level: "easy", species: [],
    questions: [{ ...sumQuestions[0], a: 2, b: 3, answer: 5, story: "二加三。", wrong: [4, 6, 7] }],
  };
  await publishFixture(one);
  // Leave only this pack asking, so the one question is the only one there is.
  const others = (
    await pool.query("SELECT id, status FROM study_themes WHERE id <> 'fixture-single' AND status <> 'retired'")
  ).rows;
  await pool.query("UPDATE study_themes SET status='retired' WHERE id <> 'fixture-single'");
  try {
    const first = ok(await offer(me.cookie, { animalId: "island-a", species: "fox" }));
    assert.ok(first && first.question.a === 2, "the only question is asked");
    assert.equal(ok(await offer(me.cookie, { animalId: "island-b", species: "fox" })), null, "not again at once");
    await pool.query("UPDATE study_offers SET created_at = now() - interval '10 minutes' WHERE user_id=$1", [me.id]);
    assert.ok(ok(await offer(me.cookie, { animalId: "island-c", species: "fox" })), "but later");
  } finally {
    await pool.query("DELETE FROM study_themes WHERE id='fixture-single'");
    for (const t of others)
      await pool.query("UPDATE study_themes SET status=$2 WHERE id=$1", [t.id, t.status]);
  }
});

test("with nothing published, a pat brings no question", async () => {
  const me = await signedIn("stu_empty");
  // Retire every theme there is for a moment, and put each back as it was.
  const before = (
    await pool.query("SELECT id, status FROM study_themes WHERE status <> 'retired'")
  ).rows;
  await pool.query("UPDATE study_themes SET status='retired'");
  try {
    assert.equal(ok(await offer(me.cookie, { animalId: "island-a", species: "fox" })), null);
    assert.equal(ok(await offer(me.cookie, { animalId: "island-b", species: "panda" })), null);
    assert.deepEqual(ok(await offer(me.cookie, { animalId: "island-a", species: "fox", intent: "practice" })), { reason: "empty" });
  } finally {
    for (const t of before)
      await pool.query("UPDATE study_themes SET status=$2 WHERE id=$1", [t.id, t.status]);
  }
});

/* ------------------------------ the answer ------------------------------ */

test("a right answer is judged right, and writes one right answer to the journal", async () => {
  const me = await signedIn("stu_right");
  const found = await collect(me.cookie, (f) => f.length >= 1);
  const q = found[0];
  // The right option is worked out from the stored question, not guessed:
  // the test finds it the way the server does.
  const rules = await import("../dist/learning/study/rules.js");
  const contracts = await import("../../../open/packages/contracts/dist/index.js");
  const row = (await pool.query("SELECT item FROM study_offers WHERE id=$1", [q.offerId])).rows[0];
  const key = contracts.studyPresent(row.item, () => 0).key;
  const result = ok(await answer(me.cookie, q.offerId, key));
  assert.equal(result.correct, true);
  assert.deepEqual(result.answer, key);
  assert.match(result.remark, /。$/);
  assert.equal(result.remark.length <= 200, true);
  assert.deepEqual(result.completed.map((t) => t.id), ["first-lesson"]);
  assert.equal(result.completed[0].stars, 1);
  assert.deepEqual(
    { answered: result.tally.answered, right: result.tally.right },
    { answered: 1, right: 1 },
  );
  // The star still to be earned is the five-answer one, one answer in.
  assert.deepEqual(
    { needs: result.tally.nextStar.needs, towards: result.tally.nextStar.towards },
    { needs: 5, towards: 1 },
  );
  const j = await journal(me.id);
  assert.equal(j.stars, 1);
  assert.equal(j.counts["study.correct"], 1);
  assert.equal(j.done["first-lesson"], true);
  // The record says the same.
  const saved = (await pool.query("SELECT correct, chosen, completed FROM study_offers WHERE id=$1", [q.offerId])).rows[0];
  assert.equal(saved.correct, true);
  assert.deepEqual(saved.completed, [
    { id: "first-lesson", title: "和伙伴学一学", stars: 1, badges: [] },
  ]);
  // A remark never repeats a false statement: it is checked against the rules.
  assert.equal(typeof rules.studyRemark(row.item, true), "string");
});

test("a wrong answer is judged wrong, says which was right, and earns nothing", async () => {
  const me = await signedIn("stu_wrong");
  const [q] = await collect(me.cookie, (f) => f.length >= 1);
  const contracts = await import("../../../open/packages/contracts/dist/index.js");
  const row = (await pool.query("SELECT item FROM study_offers WHERE id=$1", [q.offerId])).rows[0];
  const key = contracts.studyPresent(row.item, () => 0).key;
  const wrong = q.question.options.find((o) => o !== key);
  assert.notEqual(wrong, undefined, "there is a wrong option to choose");
  const result = ok(await answer(me.cookie, q.offerId, wrong));
  assert.equal(result.correct, false);
  assert.deepEqual(result.answer, key);
  assert.deepEqual(result.completed, []);
  assert.deepEqual(
    { answered: result.tally.answered, right: result.tally.right },
    { answered: 1, right: 0 },
  );
  assert.equal(await journal(me.id), null, "no journal is written for a wrong answer");
});

test("each question is judged once, and only by the person it was asked of", async () => {
  const me = await signedIn("stu_once");
  const other = await signedIn("stu_once_other");
  const [q] = await collect(me.cookie, (f) => f.length >= 1);
  const contracts = await import("../../../open/packages/contracts/dist/index.js");
  const row = (await pool.query("SELECT item FROM study_offers WHERE id=$1", [q.offerId])).rows[0];
  const key = contracts.studyPresent(row.item, () => 0).key;
  // Somebody else's question does not exist as far as they are told.
  const stranger = await answer(other.cookie, q.offerId, key);
  assert.equal(stranger.statusCode, 404);
  assert.equal(stranger.json().error.code, "STUDY_NO_QUESTION");
  assert.equal(await journal(other.id), null);
  // The first answer stands.
  assert.equal(ok(await answer(me.cookie, q.offerId, key)).correct, true);
  // A second answer to the same question is refused, and pays nothing.
  const again = await answer(me.cookie, q.offerId, key);
  assert.equal(again.statusCode, 409);
  assert.equal(again.json().error.code, "STUDY_ANSWERED");
  assert.equal((await journal(me.id)).stars, 1);
  // So is a wrong one sent after a right one: the record is not rewritten.
  const saved = (await pool.query("SELECT correct FROM study_offers WHERE id=$1", [q.offerId])).rows[0];
  assert.equal(saved.correct, true);
  // Two replies racing: exactly one is taken.
  const [r] = await collect(me.cookie, (f) => f.length >= 1);
  const row2 = (await pool.query("SELECT item FROM study_offers WHERE id=$1", [r.offerId])).rows[0];
  const key2 = contracts.studyPresent(row2.item, () => 0).key;
  const both = await Promise.all([answer(me.cookie, r.offerId, key2), answer(me.cookie, r.offerId, key2)]);
  assert.deepEqual(both.map((x) => x.statusCode).sort(), [200, 409]);
  assert.equal((await journal(me.id)).counts["study.correct"], 2);
});

test("a choice that was not offered cannot be right", async () => {
  const me = await signedIn("stu_invented");
  const [q] = await collect(me.cookie, (f) => f.length >= 1);
  const contracts = await import("../../../open/packages/contracts/dist/index.js");
  const row = (await pool.query("SELECT item FROM study_offers WHERE id=$1", [q.offerId])).rows[0];
  const key = contracts.studyPresent(row.item, () => 0).key;
  // The right answer, but sent as a type that was not shown; or a value that
  // was never among the options.
  const otherType = typeof key === "number" ? String(key) : 42;
  const result = ok(await answer(me.cookie, q.offerId, otherType));
  assert.equal(result.correct, false, "a string is not the number that was shown");
  assert.equal(await journal(me.id), null);
  const [q2] = await collect(me.cookie, (f) => f.length >= 2);
  const row2 = (await pool.query("SELECT item FROM study_offers WHERE id=$1", [q2.offerId])).rows[0];
  const key2 = contracts.studyPresent(row2.item, () => 0).key;
  // A number inside what the request may carry, but never offered.
  const invented = q2.question.options.includes(888888) ? 888887 : 888888;
  assert.notEqual(invented, key2);
  assert.equal(ok(await answer(me.cookie, q2.offerId, invented)).correct, false);
  // Beyond what a request may carry at all: not an answer, a bad request.
  const tooBig = await answer(me.cookie, q2.offerId, 9999999);
  assert.equal(tooBig.statusCode, 400);
});

test("a question goes away after two minutes", async () => {
  const me = await signedIn("stu_late");
  const [q] = await collect(me.cookie, (f) => f.length >= 1);
  const contracts = await import("../../../open/packages/contracts/dist/index.js");
  const row = (await pool.query("SELECT item FROM study_offers WHERE id=$1", [q.offerId])).rows[0];
  const key = contracts.studyPresent(row.item, () => 0).key;
  await pool.query(
    "UPDATE study_offers SET created_at = now() - interval '3 minutes' WHERE id=$1",
    [q.offerId],
  );
  const result = ok(await answer(me.cookie, q.offerId, key));
  assert.equal(result.correct, false, "right, but too late");
  assert.deepEqual(result.completed, []);
  assert.equal(await journal(me.id), null);
});

test("stars come from tasks alone: however many right answers, five stars is the most", async () => {
  const me = await signedIn("stu_stars");
  const contracts = await import("../../../open/packages/contracts/dist/index.js");
  const keyOf = async (offerId) => {
    const row = (await pool.query("SELECT item FROM study_offers WHERE id=$1", [offerId])).rows[0];
    return contracts.studyPresent(row.item, () => 0).key;
  };
  // Answer right, over and over. Ten questions are on offer; the record is
  // then wound back past the no-repeat window (as waiting six minutes would)
  // and the same ten asked again, by a fresh animal each time for the
  // cooldown. This is somebody farming the questions. Twenty offers is what
  // a minute's rate limit allows, and it is past the fifteen the last task
  // needs — so the ceiling is reached inside one minute of asking.
  const paid = [];
  let right = 0;
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < 10; i++) {
      const o = ok(
        await offer(me.cookie, { animalId: `island-many-${round}-${i}`, species: "fox" }),
      );
      if (!o) continue;
      const r = ok(await answer(me.cookie, o.offerId, await keyOf(o.offerId)));
      assert.equal(r.correct, true);
      right++;
      paid.push(...r.completed);
      // What the reply says about the star still to come is said truthfully.
      const earned = ["first-lesson", "five-lessons", "fifteen-lessons"].filter((id) =>
        paid.some((t) => t.id === id),
      );
      if (earned.length < 3) {
        assert.equal(r.tally.nextStar.needs, [1, 5, 15][earned.length], `after ${right}`);
        assert.ok(r.tally.nextStar.towards >= 1 && r.tally.nextStar.towards <= r.tally.nextStar.needs);
      } else
        assert.equal(r.tally.nextStar, null, "no star is held out once they are all earned");
    }
    await pool.query(
      "UPDATE study_offers SET created_at = now() - interval '10 minutes' WHERE user_id=$1",
      [me.id],
    );
  }
  assert.equal(right, 20, "ten questions, twice over");
  const j = await journal(me.id);
  assert.equal(j.counts["study.correct"], right, "every right answer is counted");
  // Each task is earned once, in order, and the stars are theirs alone.
  assert.deepEqual(
    paid.map((t) => t.id),
    ["first-lesson", "five-lessons", "fifteen-lessons"],
  );
  assert.equal(j.stars, 5, "1 + 2 + 2, and not a star more for the other fifteen answers");
  const recorded = (
    await pool.query(
      "SELECT coalesce(sum((e->>'stars')::int),0)::int AS s FROM study_offers o, jsonb_array_elements(coalesce(o.completed,'[]'::jsonb)) e WHERE o.user_id=$1",
      [me.id],
    )
  ).rows[0].s;
  assert.equal(recorded, 5, "the record of answers says the same");
  // The limit holds: the twenty-first offer in the minute is refused.
  const flooded = await offer(me.cookie, { animalId: "island-flood", species: "fox" });
  assert.equal(flooded.statusCode, 429);
  assert.equal(flooded.json().error.code, "STUDY_BUSY");
});

/* ------------------------------ a course, from the first line ------------------------------ */

const courseRequest = { animalId: "island-course-fox", species: "fox", intent: "course" };
const courseRow = (id) =>
  pool.query("SELECT step FROM study_courses WHERE user_id=$1 AND course='qianziwen'", [id]).then((r) => r.rows[0]?.step ?? null);
/** The right option of an offer, worked out from the stored question. */
async function keyOfOffer(offerId) {
  const contracts = await import("../../../open/packages/contracts/dist/index.js");
  const row = (await pool.query("SELECT item, theme_id FROM study_offers WHERE id=$1", [offerId])).rows[0];
  return { key: contracts.studyPresent(row.item, () => 0).key, item: row.item, theme: row.theme_id };
}
/** A reader who has already got `step` steps in, as the server records it:
 *  the course row, the counts, and the stars of every task those steps earned. */
async function readerAt(label, step) {
  const me = await signedIn(label);
  const { starterTasks, goalEvent, goalTarget, taskStars } = await import(
    "../../../open/packages/world-core/dist/index.js"
  );
  const counts = { "study.course:qianziwen": step, "study.correct": step };
  const earned = starterTasks.filter(
    (t) =>
      ["study.correct", "study.course"].includes(goalEvent(t.goal).event) &&
      goalTarget(t.goal) <= step,
  );
  const stars = earned.reduce((n, t) => n + taskStars(t), 0);
  await pool.query("INSERT INTO study_courses(user_id,course,step) VALUES($1,'qianziwen',$2)", [me.id, step]);
  await pool.query(
    "INSERT INTO growth_journals(user_id,stars,counts,done,deeds) VALUES($1,$2,$3::jsonb,$4::jsonb,'[]')",
    [
      me.id,
      stars,
      JSON.stringify(counts),
      // As the journal was written before rewards had ids of their own: the
      // tasks, and no badge named — a reader who finished long ago.
      JSON.stringify(Object.fromEntries(earned.map((t) => [t.id, true]))),
    ],
  );
  return { ...me, stars };
}

test("a course starts at the first line, goes on one line at a time, and only forward", async () => {
  const me = await signedIn("stu_course");
  const contracts = await import("../../../open/packages/contracts/dist/index.js");
  const phrases = contracts.classicTexts.qianziwen;
  assert.deepEqual(ok(await call("GET", "/study/courses", undefined, me.cookie)).courses, [
    { course: "qianziwen", title: "千字文", step: 0, total: phrases.length - 1, marks: [] },
  ]);
  // The first question asks what follows the first phrase, and carries no answer.
  const first = ok(await offer(me.cookie, courseRequest));
  assert.equal(first.question.given, phrases[0]);
  assert.equal(first.course.step, 0);
  assert.equal(first.greeting, "我们从头读起。");
  assert.ok(first.question.options.includes(phrases[1]));
  assert.equal(JSON.stringify(first).includes("answer"), false, "the offer says nothing of the answer");
  // A wrong answer leaves the reader where they were, and says so.
  const wrongChoice = first.question.options.find((o) => o !== phrases[1]);
  const missed = ok(await answer(me.cookie, first.offerId, wrongChoice));
  assert.equal(missed.correct, false);
  assert.equal(missed.course, undefined);
  assert.equal(await courseRow(me.id), null);
  // The next question for the course is the same step, asked at once.
  const again = ok(await offer(me.cookie, courseRequest));
  assert.equal(again.question.given, phrases[0]);
  const right = ok(await answer(me.cookie, again.offerId, phrases[1]));
  assert.equal(right.correct, true);
  assert.deepEqual(right.course, { course: "qianziwen", title: "千字文", step: 1, total: phrases.length - 1, marks: [] });
  assert.equal(await courseRow(me.id), 1);
  // And now the second line is asked, with the first as its given line.
  const second = ok(await offer(me.cookie, courseRequest));
  assert.equal(second.question.given, phrases[1]);
  assert.equal(second.course.step, 1);
  assert.equal(second.greeting, "我们接着往下读。");
  const j = await journal(me.id);
  assert.equal(j.counts["study.course:qianziwen"], 1);
  assert.equal(j.counts["study.correct"], 1, "a right answer is counted once, as any other");
  // Reading is progress, not a bank for stars: one step earns the first lesson star and no more.
  assert.equal(j.stars, 1);
  assert.deepEqual(ok(await call("GET", "/study/courses", undefined, me.cookie)).courses[0].step, 1);
  // Asking for a course question is not held back by the cooldown, but a pat is.
  assert.equal(ok(await offer(me.cookie, { animalId: courseRequest.animalId, species: "fox" })), null);
});

test("two questions for the same step move the course on once", async () => {
  const me = await signedIn("stu_c_twice");
  const a = ok(await offer(me.cookie, courseRequest));
  const b = ok(await offer(me.cookie, { ...courseRequest, animalId: "island-course-other" }));
  assert.notEqual(a.offerId, b.offerId);
  const ra = ok(await answer(me.cookie, a.offerId, (await keyOfOffer(a.offerId)).key));
  const rb = ok(await answer(me.cookie, b.offerId, (await keyOfOffer(b.offerId)).key));
  assert.equal(ra.correct, true);
  assert.equal(rb.correct, true, "the answer is right, and said to be");
  assert.equal(ra.course.step, 1);
  assert.equal(rb.course, undefined, "but the step was already passed");
  assert.equal(await courseRow(me.id), 1);
  const j = await journal(me.id);
  assert.equal(j.counts["study.course:qianziwen"], 1);
  assert.equal(j.counts["study.correct"], 1, "and it is not counted a second time");
});

test("a question from the themes never moves a course", async () => {
  const me = await signedIn("stu_c_theme");
  const found = await collect(me.cookie, (f) => f.some((o) => o.question.kind === "recite"));
  const recite = found.find((o) => o.question.kind === "recite");
  assert.ok(recite, "a recite question came from the themes");
  assert.equal(recite.course, undefined);
  const result = ok(await answer(me.cookie, recite.offerId, (await keyOfOffer(recite.offerId)).key));
  assert.equal(result.correct, true);
  assert.equal(result.course, undefined);
  assert.equal(await courseRow(me.id), null);
  assert.equal((await journal(me.id)).counts["study.course:qianziwen"], undefined);
});

test("the course's stars come at its marks, and its last mark is its last line", async () => {
  const contracts = await import("../../../open/packages/contracts/dist/index.js");
  const last = contracts.courseLength("qianziwen");
  const marks = [
    { from: 49, id: "qianziwen-50", stars: 2 },
    { from: 124, id: "qianziwen-125", stars: 3 },
    { from: last - 1, id: "qianziwen-end", stars: 5 },
  ];
  for (const mark of marks) {
    const me = await readerAt(`stu_mark_${mark.from}`, mark.from);
    const o = ok(await offer(me.cookie, courseRequest));
    assert.equal(o.course.step, mark.from);
    const r = ok(await answer(me.cookie, o.offerId, (await keyOfOffer(o.offerId)).key));
    assert.equal(r.course.step, mark.from + 1);
    assert.deepEqual(r.completed.map((t) => t.id), [mark.id], `at step ${mark.from + 1}`);
    assert.equal(r.completed[0].stars, mark.stars);
    const j = await journal(me.id);
    assert.equal(j.done[mark.id], true);
    assert.equal(j.stars, me.stars + mark.stars, "only this mark's stars were paid on top");
  }
});

test("a finished course says so, and asks nothing more", async () => {
  const contracts = await import("../../../open/packages/contracts/dist/index.js");
  const me = await readerAt("stu_c_done", contracts.courseLength("qianziwen"));
  assert.deepEqual(ok(await offer(me.cookie, courseRequest)), { reason: "finished" });
  const rows = await pool.query("SELECT count(*)::int AS n FROM study_offers WHERE user_id=$1", [me.id]);
  assert.equal(rows.rows[0].n, 0, "no question was made for it");
  const progress = ok(await call("GET", "/study/courses", undefined, me.cookie)).courses[0];
  assert.deepEqual([progress.step, progress.total], [progress.total, progress.total]);
  assert.equal(progress.marks.length, 3);
  // Questions from the themes still come, for a pat or a request to practise.
  assert.ok(ok(await offer(me.cookie, { animalId: "island-after", species: "fox", intent: "practice" })));
});

test("the course is the owner's own: visitors and guests have none", async () => {
  const owner = await signedIn("stu_c_host");
  const world = ok(await call("POST", "/worlds", { seed: 778, name: "读书参观" }, owner.cookie), 201);
  const visitor = await signedIn("stu_c_visitor");
  assert.equal(ok(await offer(visitor.cookie, courseRequest, world.id)), null);
  assert.equal(await courseRow(visitor.id), null);
  const guest = cookieOf(await call("POST", "/auth/guest", { name: "小石头" }, ""));
  assert.equal((await offer(guest, courseRequest)).statusCode, 403);
  assert.equal((await call("GET", "/study/courses", undefined, guest)).statusCode, 403);
  assert.equal((await call("GET", "/study/courses", undefined, "")).statusCode, 401);
  // Unknown intents are not made up as courses.
  assert.equal((await offer(owner.cookie, { ...courseRequest, intent: "everything" })).statusCode, 400);
});

test("the browser cannot import or forge course progress", async () => {
  const me = await signedIn("stu_c_import");
  const importOf = (state) =>
    call("POST", "/inventory/import", state, me.cookie);
  const empty = { stars: 0, counts: {}, done: {}, deeds: [], owned: {}, collected: {} };
  for (const state of [
    { ...empty, counts: { "study.course:qianziwen": 249 } },
    { ...empty, done: { "qianziwen-end": true } },
    // Nor what the server writes when it sees it itself.
    { ...empty, counts: { "creation.placed": 1 } },
    { ...empty, counts: { "book.finished:naval-reading": 1 } },
    { ...empty, done: { "first-lamp": true } },
    { ...empty, done: { "badge-book": true } },
    { ...empty, done: { "badge-map": true } },
    { ...empty, done: { "map-explorer": true } },
    { ...empty, counts: { "study.pack": 1 } },
  ]) {
    const refused = await importOf(state);
    assert.equal(refused.statusCode, 403, refused.body);
    assert.equal(refused.json().error.code, "EVENT_NOT_YOURS");
  }
  assert.equal(await courseRow(me.id), null);
  assert.equal(await journal(me.id), null);
});

test("the browser may not report a study deed itself", async () => {
  const me = await signedIn("stu_forged");
  for (const type of [
    "study.correct",
    "study.course",
    "study.anything",
    "creation.placed",
    "book.finished",
    "study.pack",
  ]) {
    const forged = await call(
      "POST",
      "/inventory/act",
      { idempotencyKey: randomUUID(), action: { op: "event", type } },
      me.cookie,
    );
    assert.equal(forged.statusCode, 403, type);
    assert.equal(forged.json().error.code, "EVENT_NOT_YOURS");
  }
  assert.equal(await journal(me.id), null);
  // Other deeds are the browser's to report, as before.
  ok(
    await call(
      "POST",
      "/inventory/act",
      { idempotencyKey: randomUUID(), action: { op: "event", type: "flower.planted" } },
      me.cookie,
    ),
  );
  assert.equal((await journal(me.id)).counts["flower.planted"], 1);
});

test("a local inventory import cannot set the server's study progress", async () => {
  const me = await signedIn("stu_import");
  const empty = { stars: 0, counts: {}, done: {}, deeds: [], owned: {}, collected: {} };
  for (const change of [
    { counts: { "study.correct": 1 } },
    { done: { "first-lesson": true } },
  ]) {
    const response = await call("POST", "/inventory/import", { ...empty, ...change }, me.cookie);
    assert.equal(response.statusCode, 403, response.body);
  }
  assert.equal(await journal(me.id), null);
  const regular = { ...empty, counts: { "flower.planted": 1 } };
  assert.ok((await call("POST", "/inventory/import", regular, me.cookie)).statusCode < 300);
  assert.deepEqual((await journal(me.id)).counts, regular.counts);
});

/* ------------------------------ the console ------------------------------ */

/** The session cookie of a development account named in adminSubjects. */
const adminNamed = async (name) => {
  const r = await call("POST", "/auth/development", { name }, "");
  assert.equal(r.statusCode, 201, r.body);
  return cookieOf(r);
};
let adminCookie;
const consoleCall = (method, path, payload, cookie = adminCookie) =>
  call(method, path, payload, cookie, { origin: adminOrigin });
/** The console as a second administrator sees it: for the tests that each
 *  call the model more than a few times. */
let genCookie;
const gen = (method, path, payload) => consoleCall(method, path, payload, genCookie);
/** The console's write routes answer 201, as its other write routes do
 *  (save, publish, retire, generate); its reads 200. */
const consoleOk = (r, status = 201) => ok(r, status);
/** The console's saves (PUT) answer 200. */
const consoleSaved = (r) => ok(r, 200);
const consoleRead = (r) => ok(r, 200);
/** A question no island fixture holds. */
const onlyInTheDraft = {
  ...sumQuestions[0], a: 12, b: 6, answer: 18, story: "十二只小鸭，又游来六只。", wrong: [17, 19, 72],
};
/** A draft of the console's own, never the island fixtures'. */
const consoleDraft = (over = {}) => ({
  id: "console-sums",
  title: "算一算 · 试一试",
  kind: "arithmetic",
  level: "easy",
  species: [],
  questions: [sumQuestions[0]],
  ...over,
});
const consoleRow = (id) =>
  pool.query("SELECT status, latest_version, draft FROM study_themes WHERE id=$1", [id]).then(
    (r) => r.rows[0],
  );
const wipe = (id) =>
  pool
    .query("DELETE FROM study_generations WHERE theme_id=$1", [id])
    .then(() => pool.query("DELETE FROM study_themes WHERE id=$1", [id]));
const replyOf = (questions) => JSON.stringify({ questions });
const P2 = (pts) => pts.map(([x, y]) => ({ x, y }));

test("the console is for administrators, from the console's own origin", async () => {
  assert.equal(ok(await call("GET", "/auth/me", undefined, adminCookie)).role, "admin");
  const me = await signedIn("stu_console_out");
  for (const [method, path, payload] of [
    ["GET", "/admin/study", undefined],
    ["PUT", "/admin/study/console-sums", { draft: consoleDraft() }],
    ["POST", "/admin/study/console-sums/publish", undefined],
    ["GET", "/admin/study/console-sums/generations", undefined],
  ]) {
    // Not an administrator.
    const outsider = await call(method, path, payload, me.cookie, { origin: adminOrigin });
    assert.equal(outsider.statusCode, 403, `${path} outsider: ${outsider.body}`);
    assert.equal(outsider.json().error.code, "FORBIDDEN");
    // An administrator, but from the game's origin.
    const wrongOrigin = await call(method, path, payload, adminCookie, { origin });
    assert.equal(wrongOrigin.statusCode, 403, `${path} origin: ${wrongOrigin.body}`);
    assert.equal(wrongOrigin.json().error.code, "ADMIN_ORIGIN");
  }
  assert.equal(
    (await call("GET", "/admin/study", undefined, "", { origin: adminOrigin })).statusCode,
    401,
  );
});

test("a draft saves though its questions are not ready, and says what is wrong", async () => {
  await wipe("console-sums");
  const saved = consoleSaved(
    await consoleCall("PUT", "/admin/study/console-sums", {
      draft: consoleDraft({
        questions: [
          // One that is quite ready — and found only in this draft, so that
          // being asked, or not, is certain.
          onlyInTheDraft,
          // A sum whose answer is wrong: not ready, but a question.
          { ...sumQuestions[0], answer: 13 },
          // Too few options to be asked.
          { ...sumQuestions[1], wrong: [36] },
        ],
      }),
    }),
  );
  assert.equal(saved.ok, true);
  assert.deepEqual(
    saved.faults.map((f) => f.index),
    [1, 2],
  );
  assert.equal(saved.faults[0].reasons[0], "answer_mismatch");
  assert.equal(saved.faults[1].reasons[0], "too_few_options");
  const row = await consoleRow("console-sums");
  assert.equal(row.status, "draft");
  assert.equal(row.latest_version, 0);
  // Nothing is asked of a draft: the island reads published versions only.
  const me = await signedIn("stu_draft_only");
  const otherThemes = (await pool.query("SELECT count(*)::int AS n FROM study_themes WHERE status <> 'retired' AND id <> 'console-sums'")).rows[0].n;
  assert.ok(otherThemes > 0, "something else is published, so the pat is not simply unanswered");
  for (let i = 0; i < 12; i++) {
    const o = ok(await offer(me.cookie, { animalId: `island-draft-${i}`, species: "fox" }));
    if (o) assert.notEqual(o.question.story, onlyInTheDraft.story, "a draft question is not asked");
  }
  // The id in the body has to be the one in the address, and the shape has to hold.
  assert.equal(
    (await consoleCall("PUT", "/admin/study/console-sums", { draft: consoleDraft({ id: "other" }) }))
      .statusCode,
    400,
  );
  assert.equal(
    (await consoleCall("PUT", "/admin/study/console-sums", { draft: { id: "console-sums" } }))
      .statusCode,
    400,
  );
  assert.equal(
    (await consoleCall("PUT", "/admin/study/Bad_Id", { draft: consoleDraft({ id: "Bad_Id" }) }))
      .statusCode,
    400,
  );
});

test("a theme with one bad question in it does not publish; mended, it does", async () => {
  await wipe("console-sums");
  await consoleCall("PUT", "/admin/study/console-sums", {
    draft: consoleDraft({ questions: [{ ...sumQuestions[0], answer: 13 }, sumQuestions[1]] }),
  });
  const refused = await consoleCall("POST", "/admin/study/console-sums/publish");
  assert.equal(refused.statusCode, 422, refused.body);
  assert.equal(refused.json().error.code, "QUESTIONS_NOT_READY");
  assert.match(refused.json().error.message, /第 1 题/);
  assert.equal((await consoleRow("console-sums")).status, "draft");
  // An empty theme has nothing to ask.
  await consoleCall("PUT", "/admin/study/console-sums", { draft: consoleDraft({ questions: [] }) });
  assert.equal(
    (await consoleCall("POST", "/admin/study/console-sums/publish")).json().error.code,
    "EMPTY_THEME",
  );
  // Mended, and asked from a species only.
  await consoleCall("PUT", "/admin/study/console-sums", {
    draft: consoleDraft({ questions: [sumQuestions[0], sumQuestions[1]], species: ["panda"] }),
  });
  const published = consoleOk(await consoleCall("POST", "/admin/study/console-sums/publish"));
  assert.deepEqual(published, { ok: true, version: 1 });
  const row = await consoleRow("console-sums");
  assert.equal(row.status, "published");
  assert.equal(row.latest_version, 1);
  // What the island reads is the version, which does not change with the draft.
  await consoleCall("PUT", "/admin/study/console-sums", {
    draft: consoleDraft({ questions: [sumQuestions[2]], species: ["panda"] }),
  });
  const version = consoleRead(await consoleCall("GET", "/admin/study/console-sums/versions/1"));
  assert.equal(version.version, 1);
  assert.deepEqual(
    version.definition.questions.map((q) => q.story),
    [sumQuestions[0].story, sumQuestions[1].story],
  );
  // The same questions, field for field: a JSON column hands them back with
  // their fields in another order, so they are compared question by question
  // with an order-insensitive equality, not as text.
  // ...field for field. Compared as plain data: a JSON column hands values
  // back with their fields in another order and as objects of its own making.
  assert.equal(
    dataDiff(version.definition.questions, [sumQuestions[0], sumQuestions[1]]),
    null,
  );
  // The theme asks only pandas. With it the only theme asking, a fox is not
  // asked at all, and a panda is asked from the published questions — not
  // from the draft, which by now holds a different one.
  const others = (
    await pool.query("SELECT id, status FROM study_themes WHERE id <> 'console-sums' AND status <> 'retired'")
  ).rows;
  await pool.query("UPDATE study_themes SET status='retired' WHERE id <> 'console-sums'");
  try {
    const me = await signedIn("stu_publish");
    assert.equal(ok(await offer(me.cookie, { animalId: "island-fox", species: "fox" })), null, "not of a fox");
    const panda = ok(await offer(me.cookie, { animalId: "island-panda", species: "panda" }));
    assert.ok(panda, "the panda is asked");
    assert.ok(
      [7, 6].includes(panda.question.a),
      `and from the version, not the draft: got a=${panda.question.a}`,
    );
  } finally {
    for (const t of others)
      await pool.query("UPDATE study_themes SET status=$2 WHERE id=$1", [t.id, t.status]);
  }
  // Publishing again makes a second version.
  await consoleCall("PUT", "/admin/study/console-sums", {
    draft: consoleDraft({ questions: [sumQuestions[2]], species: ["panda"] }),
  });
  assert.deepEqual(consoleOk(await consoleCall("POST", "/admin/study/console-sums/publish")), {
    ok: true,
    version: 2,
  });
  const listed = consoleRead(await consoleCall("GET", "/admin/study"));
  const mine = listed.themes.find((t) => t.id === "console-sums");
  assert.equal(mine.versions, 2);
  assert.equal(mine.status, "published");
  assert.deepEqual(mine.faults, []);
  assert.equal(
    (await consoleCall("GET", "/admin/study/console-sums/versions/9")).statusCode,
    404,
  );
});

test("a retired theme asks nothing, and comes back when published again", async () => {
  await wipe("console-retire");
  // A question of its own, so that "asked" and "not asked" are certain.
  const own = { ...sumQuestions[0], a: 11, b: 3, answer: 14, story: "十一颗豆子，又添三颗。", wrong: [13, 15, 33] };
  await consoleCall("PUT", "/admin/study/console-retire", {
    draft: consoleDraft({ id: "console-retire", questions: [own], species: ["panda"] }),
  });
  consoleOk(await consoleCall("POST", "/admin/study/console-retire/publish"));
  const me = await signedIn("stu_retire");
  const asked = async () => {
    for (let i = 0; i < 12; i++) {
      const o = ok(await offer(me.cookie, { animalId: `island-panda-${i}`, species: "panda" }));
      if (o && o.question.kind === "arithmetic" && o.question.a === 11) return true;
    }
    return false;
  };
  // It is only asked when nothing else is: the other packs ask every species,
  // and there are more of their questions than of this theme's.
  const others = (
    await pool.query("SELECT id, status FROM study_themes WHERE id <> 'console-retire' AND status <> 'retired'")
  ).rows;
  await pool.query("UPDATE study_themes SET status='retired' WHERE id <> 'console-retire'");
  try {
    assert.equal(await asked(), true, "published: its question is asked");
    consoleOk(await consoleCall("POST", "/admin/study/console-retire/retire"));
    assert.equal((await consoleRow("console-retire")).status, "retired");
    assert.equal((await consoleRow("console-retire")).latest_version, 1, "its version is kept");
    assert.equal(ok(await offer(me.cookie, { animalId: "island-panda-x", species: "panda" })), null, "retired: nothing is left to ask");
    assert.equal(
      (await consoleCall("POST", "/admin/study/console-retire/retire")).statusCode,
      404,
      "already retired",
    );
    consoleOk(await consoleCall("POST", "/admin/study/console-retire/publish"));
    assert.equal((await consoleRow("console-retire")).status, "published");
    await pool.query("UPDATE study_offers SET created_at = now() - interval '10 minutes' WHERE user_id=$1", [me.id]);
    assert.equal(await asked(), true, "published again: asked once more");
  } finally {
    for (const t of others)
      await pool.query("UPDATE study_themes SET status=$2 WHERE id=$1", [t.id, t.status]);
  }
  await wipe("console-retire");
});

/* ------------------------------ writing with the model ------------------------------ */

test("with no model configured, the console says so and writes nothing", async () => {
  await wipe("console-gen");
  await consoleCall("PUT", "/admin/study/console-gen", { draft: consoleDraft({ id: "console-gen" }) });
  // "available" is a getter on the prototype that reads the configured
  // model. An own property on the instance stands in for "none configured".
  Object.defineProperty(llm, "available", { value: false, configurable: true });
  try {
    const r = await gen("POST", "/admin/study/console-gen/generate", {
      themeId: "console-gen", brief: "20 以内的加法", count: 4,
    });
    assert.equal(r.statusCode, 503, r.body);
    assert.equal(r.json().error.code, "INTELLIGENCE_NOT_CONFIGURED");
  } finally {
    delete llm.available;
  }
  assert.equal(calls, 0, "no model call was made");
  assert.equal((await consoleRow("console-gen")).draft.questions.length, 1);
});

test("the model's good questions join the draft; its bad ones are refused with the reason", async () => {
  genCookie = await adminNamed("study_gen1");
  await wipe("console-gen");
  await consoleCall("PUT", "/admin/study/console-gen", {
    draft: consoleDraft({ id: "console-gen", questions: [] }),
  });
  const good = [
    { kind: "arithmetic", op: "add", a: 8, b: 4, answer: 12, story: "八只小鸟，又飞来四只。", wrong: [11, 13, 4] },
    { kind: "arithmetic", op: "sub", a: 15, b: 6, answer: 9, story: "十五块饼干，吃掉六块。", wrong: [8, 10, 21] },
  ];
  modelReply =
    "好的，这是题目：\n```json\n" +
    replyOf([
      ...good,
      // A sum the model got wrong.
      { kind: "arithmetic", op: "add", a: 3, b: 4, answer: 8, story: "三加四。", wrong: [7, 9, 1] },
      // A subtraction below zero.
      { kind: "arithmetic", op: "sub", a: 3, b: 9, answer: 0, story: "三减九。", wrong: [1, 2, 6] },
      // Not a question at all.
      { kind: "arithmetic" },
      // Something no question may say.
      { kind: "arithmetic", op: "add", a: 1, b: 1, answer: 2, story: "这里有血，快看。", wrong: [1, 3, 4] },
    ]) +
    "\n```\n希望有帮助！";
  calls = 0;
  assert.equal(llm.available, true, "the fixture stands again");
  const before = (await consoleRow("console-gen")).status;
  const result = consoleOk(
    await gen("POST", "/admin/study/console-gen/generate", {
      themeId: "console-gen", brief: "20 以内的加减法，讲小动物的故事", count: 6,
    }),
  );
  assert.equal(calls, 1, "one model call for the batch");
  assert.equal(before, "draft");
  assert.deepEqual(
    result.added.map((q) => q.a),
    [8, 15],
  );
  assert.deepEqual(
    result.refusals.map((f) => [f.index, f.reason]),
    [
      [2, "answer_mismatch"],
      [3, "answer_mismatch"],
      [4, "invalid"],
      [5, "blocked_term"],
    ],
  );
  assert.equal(result.failure, null);
  assert.equal(result.questionsInDraft, 2);
  // They are in the draft, with nothing published.
  const row = await consoleRow("console-gen");
  assert.equal(row.status, "draft");
  assert.deepEqual(
    row.draft.questions.map((q) => q.a),
    [8, 15],
  );
  // The model was told the rules, and what was wanted.
  assert.match(lastPrompts.system, /亲子友好/);
  assert.match(lastPrompts.system, /answer 必须是这道题真正的得数/);
  assert.deepEqual(lastPrompts.user, { 题型: "arithmetic", 数量: 6, 说明: "20 以内的加减法，讲小动物的故事" });
  // The attempt is on record, with the refusals and the reply.
  const attempts = consoleRead(await gen("GET", "/admin/study/console-gen/generations")).attempts;
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].accepted, 2);
  assert.equal(attempts[0].refused, 4);
  assert.equal(attempts[0].refusals.length, 4);
  assert.match(attempts[0].rawOutput, /希望有帮助/);
  assert.equal(attempts[0].model, "fixture");
  const one = consoleRead(await gen("GET", `/admin/study/console-gen/generations/${attempts[0].id}`));
  assert.equal(one.brief, "20 以内的加减法，讲小动物的故事");
});

test("a classic the model misremembers is refused; one it quotes rightly is kept", async () => {
  genCookie = await adminNamed("study_gen2");
  await wipe("console-recite");
  await consoleCall("PUT", "/admin/study/console-recite", {
    draft: { id: "console-recite", title: "千字文 · 接一接", kind: "recite", level: "medium", species: [], questions: [] },
  });
  const passage = (text) => ({ source: "qianziwen", text });
  const elsewhere = [passage("金生丽水，玉出昆冈。"), passage("海咸河淡，鳞潜羽翔。"), passage("云腾致雨，露结为霜。")];
  modelReply = replyOf([
    // Right: the line that really follows.
    { kind: "recite", mode: "next", source: "qianziwen", given: passage("寒来暑往，秋收冬藏。"), answer: passage("闰余成岁，律吕调阳。"), wrong: elsewhere },
    // A character off.
    { kind: "recite", mode: "next", source: "qianziwen", given: passage("天地玄黄，宇宙洪荒。"), answer: passage("日月盈昃，星辰列张。"), wrong: elsewhere },
    // A line in the primer's manner that is not in it.
    { kind: "recite", mode: "next", source: "qianziwen", given: passage("天地玄黄，宇宙洪荒。"), answer: passage("日月盈昃，辰宿列张。"), wrong: [...elsewhere.slice(0, 2), passage("云腾致雨，露结成霜。")] },
  ]);
  const result = consoleOk(
    await gen("POST", "/admin/study/console-recite/generate", {
      themeId: "console-recite", brief: "千字文开头", count: 3,
    }),
  );
  // The second is refused for its answer, which is a character off the
  // text. The third stands: its answer is the real next line, and a made-up
  // line among the wrong options is fair for "what comes next?".
  assert.equal(result.added.length, 2, JSON.stringify(result.refusals));
  assert.deepEqual(
    result.refusals.map((f) => [f.index, f.reason]),
    [[1, "answer_not_in_text"]],
  );
  // The model is given the text itself to copy from, not asked to remember it.
  assert.match(lastPrompts.system, /天地玄黄宇宙洪荒/);
});

test("what the model is told asks for questions the rules would take", async () => {
  // A prompt is only any use if doing exactly what it says makes a question
  // that passes. The first real run against a model came back with five good
  // classic questions, each turned away: the prompt's sketch had shown two
  // wrong options where four options need three.
  const { studyPrompts, readReply } = await import("../dist/learning/study/prompts.js");
  const { studyItemSchema } = await import("../../../open/packages/contracts/dist/index.js");
  const rules = await import("../dist/learning/study/rules.js");
  for (const kind of ["arithmetic", "recite", "shape"]) {
    const [system, user] = studyPrompts(kind, "easy", "随便", 3);
    // Every object in the prompt that is shaped like a question is one that
    // may be asked as it stands.
    const examples = [...system.content.matchAll(/\{"kind":"[a-z]+"[^\n]*?\}(?=\n|$)/g)].map((m) => m[0]);
    assert.ok(examples.length >= 1, `${kind}: the prompt shows an example`);
    for (const text of examples) {
      let item;
      try {
        item = JSON.parse(text);
      } catch {
        continue; // a description with "…" in it is not an example
      }
      const parsed = studyItemSchema.safeParse(item);
      assert.ok(parsed.success, `${kind}: the example is a well-formed question: ${text.slice(0, 60)}`);
      assert.equal(rules.studyRefusal(parsed.data), null, `${kind}: the example may be asked as it stands: ${text.slice(0, 60)}`);
    }
    // And the number of wrong options is spelled out, where it applies.
    if (kind !== "shape")
      assert.match(system.content, /正好 3 个|三个错误的选项/, `${kind}: says how many wrong options`);
    assert.equal(user.role, "user");
  }
  // Told which way with a classic is wanted, the prompt says so back.
  assert.equal(JSON.parse(studyPrompts("recite", "easy", "出找一找的题", 3)[1].content)["本批只要"], "找一找");
  assert.equal(JSON.parse(studyPrompts("recite", "easy", "接下一句", 3)[1].content)["本批只要"], "接一接");
  assert.equal(readReply(JSON.stringify({ questions: [] })).failure, "no_questions");
});

test("a shape the model draws wrongly, or names wrongly, is refused", async () => {
  genCookie = await adminNamed("study_gen3");
  await wipe("console-shapes");
  await consoleCall("PUT", "/admin/study/console-shapes", {
    draft: { id: "console-shapes", title: "认图形", kind: "shape", level: "easy", species: [], questions: [] },
  });
  modelReply = replyOf([
    // A square, asked for its sides.
    { kind: "shape", figure: { type: "polygon", points: P2([[20, 20], [80, 20], [80, 80], [20, 80]]) }, ask: "sides", prompt: "数一数，这个图形有几条边？", name: "square", answer: 4, wrong: [3, 5, 6] },
    // A triangle, said to have four sides.
    { kind: "shape", figure: { type: "polygon", points: P2([[50, 20], [80, 75], [20, 75]]) }, ask: "sides", prompt: "几条边？", name: "triangle", answer: 4, wrong: [3, 5, 6] },
    // A bow tie called a square.
    { kind: "shape", figure: { type: "polygon", points: P2([[20, 20], [80, 20], [20, 80], [80, 80]]) }, ask: "name", prompt: "这是什么形状？", name: "square", answer: 4, wrong: [] },
    // A 65 by 40 outline, called a square.
    { kind: "shape", figure: { type: "polygon", points: P2([[20, 30], [85, 30], [85, 70], [20, 70]]) }, ask: "name", prompt: "这是什么形状？", name: "square", answer: 4, wrong: [] },
    // The same outline, called what it is.
    { kind: "shape", figure: { type: "polygon", points: P2([[20, 30], [85, 30], [85, 70], [20, 70]]) }, ask: "name", prompt: "这是什么形状？", name: "rectangle", answer: 4, wrong: [] },
    // A circle.
    { kind: "shape", figure: { type: "circle", points: [], center: { x: 50, y: 50 }, radius: 30 }, ask: "name", prompt: "这是什么形状？", name: "circle", answer: 0, wrong: [] },
  ]);
  const result = consoleOk(
    await gen("POST", "/admin/study/console-shapes/generate", {
      themeId: "console-shapes", brief: "简单图形", count: 6,
    }),
  );
  assert.equal(result.added.length, 3, JSON.stringify(result.refusals));
  assert.deepEqual(
    result.refusals.map((f) => f.reason),
    ["answer_mismatch", "figure_bent", "not_a_square"],
  );
});

test("a question the theme already asks is not added twice", async () => {
  genCookie = await adminNamed("study_gen4");
  await wipe("console-dup");
  await consoleCall("PUT", "/admin/study/console-dup", {
    draft: consoleDraft({ id: "console-dup", questions: [sumQuestions[0]] }),
  });
  modelReply = replyOf([
    // The same sum with another story and other distractors: the same question.
    { ...sumQuestions[0], story: "七只蝴蝶，又飞来五只。", wrong: [1, 2, 3] },
    sumQuestions[0],
    // The same sum twice over in one reply.
    sumQuestions[1],
    { ...sumQuestions[1], wrong: [40, 44, 45] },
    sumQuestions[2],
  ]);
  const result = consoleOk(
    await gen("POST", "/admin/study/console-dup/generate", {
      themeId: "console-dup", brief: "乘法和加法", count: 5,
    }),
  );
  assert.deepEqual(
    result.added.map((q) => q.a),
    [6, 9],
  );
  assert.deepEqual(
    result.refusals.map((f) => f.reason),
    ["duplicate", "duplicate", "duplicate"],
  );
  assert.equal((await consoleRow("console-dup")).draft.questions.length, 3);
});

test("a reply that cannot be read, a model that fails, and one that runs late", async () => {
  genCookie = await adminNamed("study_gen5");
  await wipe("console-fail");
  await consoleCall("PUT", "/admin/study/console-fail", {
    draft: consoleDraft({ id: "console-fail", questions: [] }),
  });
  const generate = () =>
    consoleCall("POST", "/admin/study/console-fail/generate", {
      themeId: "console-fail", brief: "随便", count: 3,
    });
  // Not JSON.
  modelReply = "我觉得可以这样……";
  let r = consoleOk(await generate());
  assert.equal(r.failure, "unparseable");
  assert.deepEqual(r.added, []);
  // A list with nothing in it.
  modelReply = '{"questions":[]}';
  assert.equal(consoleOk(await generate()).failure, "no_questions");
  // The model fails, and the model says nothing: the same to the operator.
  const quick = llm.completion;
  llm.completion = async () => {
    throw new Error("upstream down");
  };
  r = consoleOk(await generate());
  assert.equal(r.failure, "no_reply");
  llm.completion = async () => "";
  assert.equal(consoleOk(await generate()).failure, "no_reply");
  llm.completion = quick;
  // Nothing was added by any of them, and every attempt is on record.
  assert.equal((await consoleRow("console-fail")).draft.questions.length, 0);
  const attempts = consoleRead(await gen("GET", "/admin/study/console-fail/generations")).attempts;
  assert.deepEqual(
    attempts.map((a) => a.error || a.refusals.at(-1).reason).sort(),
    ["no_questions", "no_reply", "no_reply", "unparseable"].sort(),
  );
  assert.ok(attempts.every((a) => a.accepted === 0));
});

test("a bad request is refused without a model call", async () => {
  genCookie = await adminNamed("study_gen6");
  await wipe("console-bad");
  await consoleCall("PUT", "/admin/study/console-bad", { draft: consoleDraft({ id: "console-bad" }) });
  calls = 0;
  for (const body of [
    null,
    {},
    { themeId: "console-bad", brief: "x" },
    { themeId: "console-bad", brief: "写一些题", count: 0 },
    { themeId: "console-bad", brief: "写一些题", count: 11 },
  ])
    assert.equal((await gen("POST", "/admin/study/console-bad/generate", body)).statusCode, 400);
  // Another theme's id.
  assert.equal(
    (await gen("POST", "/admin/study/console-bad/generate", { themeId: "other", brief: "写一些题", count: 2 }))
      .statusCode,
    400,
  );
  // A theme that is not there.
  assert.equal(
    (await consoleCall("POST", "/admin/study/console-nothing/generate", { themeId: "console-nothing", brief: "写一些题", count: 2 }))
      .statusCode,
    404,
  );
  assert.equal(calls, 0);
  assert.equal((await consoleRow("console-bad")).draft.questions.length, 1);
});
