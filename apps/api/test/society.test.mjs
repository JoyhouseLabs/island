import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { migrateTestDatabase } from "../../../scripts/migrate-test-database.mjs";
import { createApplication } from "../dist/app.js";
import { LlmService } from "../dist/core/llm.js";
import { societyBlocked } from "../dist/residents/society.js";
import {
  curatedTopics,
  curatedTurns,
  discussionTopics,
} from "../dist/residents/society-curated.js";
import {
  SOCIETY_LEAD_MS,
  societyCast,
  societySpots,
  societyTurnIssues,
  societyTurnSchema,
} from "../../../open/packages/contracts/dist/index.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("Explicit _test database required");
const pool = new pg.Pool({
  connectionString: databaseUrl,
  connectionTimeoutMillis: 3000,
});
const origin = "http://localhost:5194",
  adminOrigin = "http://localhost:5195";
const cast = societyCast.island;
let app, http, llm, saved, calls, reply, prompt, chats, flags;
const call = (method, path, payload, cookie = "", headers = {}) =>
  http.inject({
    method,
    url: "/api" + path,
    headers: { origin, ...(cookie ? { cookie } : {}), ...headers },
    ...(payload === undefined ? {} : { payload }),
  });
const society = (cookie, query = "") =>
  call("GET", "/society" + query, undefined, cookie);
const ok = (r, status = 200) => {
  assert.equal(r.statusCode, status, r.body);
  return r.json();
};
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
/** A discussion is written just after the request that asked for it. */
const until = async (cookie, ready, tries = 40) => {
  let last;
  for (let i = 0; i < tries; i++) {
    const r = await society(cookie);
    if (r.statusCode === 200) {
      last = r.json();
      if (ready(last)) return last;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return last;
};
const endAll = (owner, ago = "5 minutes") =>
  pool.query(
    // A discussion that ended a while ago, start included, as time would have it.
    "UPDATE society_discussions SET start_at = now() - interval '10 minutes', end_at = now() - ($2)::interval WHERE owner_id=$1 AND accepted",
    [owner, ago],
  );
const attempts = (owner) =>
  pool
    .query(
      "SELECT accepted,source,reject_reason,raw_output,turns FROM society_discussions WHERE owner_id=$1 ORDER BY created_at",
      [owner],
    )
    .then((r) => r.rows);
/** A model reply that follows the rules, for whichever cast was requested. */
const goodReply = (options) => {
  prompt = {
    system: options.messages[0].content,
    user: JSON.parse(options.messages[1].content),
  };
  const names = prompt.user["角色"].map((r) => r["名字"]),
    texts = [
      "我们一起去看看吧，说不定有新发现。",
      "好呀，我正想找人一起呢。",
      "那要慢慢走，别错过路边的小花。",
      "嗯，我带上最喜欢的那块小石头。",
    ];
  return JSON.stringify({
    turns: names
      .concat(names)
      .map((speaker, i) => ({ speaker, text: texts[i % texts.length] })),
  });
};

before(async () => {
  flags = {
    society: process.env.SOCIETY_ENABLED,
    speaking: process.env.SPEAKING_ENTITIES_ENABLED,
  };
  delete process.env.SOCIETY_ENABLED;
  delete process.env.SPEAKING_ENTITIES_ENABLED;
  await migrateTestDatabase(pool);
  app = await createApplication({
    databaseUrl,
    origin,
    origins: [origin],
    adminOrigins: [adminOrigin],
    adminSubjects: ["society_admin"],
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
  llm = app.get(LlmService);
  calls = 0;
  chats = [];
  reply = goodReply;
  saved = { completion: llm.completion, streamChat: llm.streamChat };
  llm.completion = async (options) => {
    // A private chat first asks the resident what it means to do next.
    if (options.messages[0].content.startsWith("你是岛上的虚构居民"))
      return JSON.stringify({
        intent: "陪着孩子聊天",
        skill: null,
        arguments: {},
      });
    calls++;
    return reply(options);
  };
  llm.streamChat = async (req, res, options) => {
    chats.push(options.messages);
    options.onFinish?.("好呀，等雨停了我们再一起去。");
    res.hijack();
    res.raw.writeHead(200, { "content-type": "text/event-stream" });
    res.raw.end();
  };
});
after(async () => {
  Object.assign(llm, saved);
  await app?.close();
  for (const [key, name] of [
    ["society", "SOCIETY_ENABLED"],
    ["speaking", "SPEAKING_ENTITIES_ENABLED"],
  ])
    if (flags[key] === undefined) delete process.env[name];
    else process.env[name] = flags[key];
  await pool.end();
});

test("the society ships dark, needs a session and is never cached", async () => {
  const me = await signedIn("soc_off");
  const off = await society(me.cookie);
  assert.equal(off.statusCode, 403);
  assert.equal(off.json().error.code, "FEATURE_DISABLED");
  assert.match(off.headers["cache-control"], /no-store/);
  assert.equal((await society("")).statusCode, 401);
  assert.equal(calls, 0);
});

test("the owner's page starts one model discussion; a valid reply plays", async () => {
  process.env.SOCIETY_ENABLED = "true";
  const me = await signedIn("soc_owner");
  const first = ok(await society(me.cookie));
  assert.equal(first.current, null);
  assert.equal(first.pending, true);
  assert.deepEqual(first.recent, []);
  const on = await until(me.cookie, (s) => s.current);
  assert.ok(on.current, "a discussion should appear");
  const d = on.current;
  assert.equal(d.source, "model");
  assert.ok(d.participants.length >= 2 && d.participants.length <= 3);
  assert.ok(d.participants.every((name) => cast.includes(name)));
  assert.deepEqual(societyTurnIssues(d.turns, d.participants), []);
  assert.ok(societySpots.some((s) => s.id === d.spot));
  // Walking time comes before the first line.
  const lead = Date.parse(d.startAt) - Date.parse(on.now);
  assert.ok(lead > SOCIETY_LEAD_MS - 10_000 && lead <= SOCIETY_LEAD_MS, String(lead));
  assert.ok(Date.parse(d.endAt) > Date.parse(d.startAt));
  // The model saw the rules, one topic from the list and only the planned cast.
  assert.match(prompt.system, /不吓唬孩子/);
  assert.match(prompt.system, /不编造岛上发生过的具体事件/);
  assert.deepEqual(
    prompt.user["角色"].map((r) => r["名字"]),
    d.participants,
  );
  assert.equal(d.topic, prompt.user["题目"]);
  // While it plays nothing new is written.
  const again = ok(await society(me.cookie));
  assert.equal(again.current.id, d.id);
  assert.equal(again.pending, false);
  assert.equal(calls, 1);
  assert.equal((await attempts(me.id)).length, 1);
  // Afterwards the island rests a while before the next one.
  await endAll(me.id, "1 minute");
  const rest = ok(await society(me.cookie));
  assert.equal(rest.current, null);
  assert.equal(rest.pending, false);
  const wait = Date.parse(rest.nextAt) - Date.parse(rest.now);
  assert.ok(wait > 2 * 60_000 && wait <= 4 * 60_000, String(wait));
  assert.equal(rest.recent[0].id, d.id);
  assert.equal(calls, 1);
});

test("concurrent requests write one discussion, not two", async () => {
  const me = await signedIn("soc_single");
  const quick = reply;
  reply = async (options) => {
    await new Promise((resolve) => setTimeout(resolve, 120));
    return quick(options);
  };
  try {
    const before = calls;
    const both = await Promise.all([society(me.cookie), society(me.cookie)]);
    assert.ok(both.every((r) => r.statusCode === 200), both.map((r) => r.body).join());
    assert.ok((await until(me.cookie, (s) => s.current))?.current);
    assert.equal(calls - before, 1);
    assert.equal((await attempts(me.id)).length, 1);
  } finally {
    reply = quick;
  }
});

test("a model that writes past six lines is kept to its first six", async () => {
  const me = await signedIn("soc_trim");
  const quick = reply;
  reply = (options) => {
    goodReply(options);
    const names = JSON.parse(options.messages[1].content)["角色"].map(
      (r) => r["名字"],
    );
    return JSON.stringify({
      turns: Array.from({ length: 8 }, (_, i) => ({
        speaker: names[i % names.length],
        text: "我们一起去看看吧，说不定有新发现。",
      })),
    });
  };
  try {
    ok(await society(me.cookie));
    const on = await until(me.cookie, (s) => s.current);
    assert.ok(on?.current);
    assert.equal(on.current.source, "model");
    assert.equal(on.current.turns.length, 6);
    // The line count is spelled out to the model.
    assert.match(prompt.system, /共 4–6 句/);
    assert.equal((await attempts(me.id)).length, 1);
  } finally {
    reply = quick;
  }
});

test("a reply that breaks the rules is kept for review and never plays", async () => {
  /** `write` is a fixed reply or a function of the model's request. */
  const rejectedWith = async (label, write, reason) => {
    const me = await signedIn(label);
    const before = calls;
    reply = typeof write === "function" ? async (o) => write(o) : async () => write;
    try {
      ok(await society(me.cookie));
      const on = await until(me.cookie, (s) => s.current);
      assert.ok(on?.current, label);
      assert.equal(on.current.source, "curated");
      assert.ok(curatedTopics.some((t) => t.topic === on.current.topic));
      const rows = await attempts(me.id);
      assert.equal(rows.length, 2, label);
      const rejected = rows.find((a) => !a.accepted);
      assert.equal(rejected.source, "model");
      assert.equal(rejected.reject_reason, reason, label);
      assert.equal(rejected.turns, null);
      if (typeof write === "string" && reason !== "too_long")
        assert.equal(rejected.raw_output, write);
      assert.equal(calls - before, 1);
    } finally {
      reply = goodReply;
    }
  };
  await rejectedWith("soc_prose", "我觉得可以这样……", "unparseable");
  await rejectedWith("soc_long", "很".repeat(5000), "too_long");
  // A speaker outside the planned cast.
  await rejectedWith(
    "soc_line",
    JSON.stringify({
      turns: [
        { speaker: "小墨老师", text: "我们一起来观察池塘吧。" },
        { speaker: "团团", text: "好呀，我正想找人一起呢。" },
        { speaker: "小墨老师", text: "慢慢走，别错过路边的小花。" },
        { speaker: "团团", text: "嗯，我带上最喜欢的那块小石头。" },
      ],
    }),
    "structure",
  );
  // The same speaker twice in a row.
  await rejectedWith(
    "soc_twice",
    JSON.stringify({
      turns: [
        { speaker: "团团", text: "我们一起去看看吧，说不定有新发现。" },
        { speaker: "团团", text: "好呀，我正想找人一起呢。" },
        { speaker: "高高", text: "那要慢慢走，别错过路边的小花。" },
        { speaker: "高高", text: "嗯，我带上最喜欢的那块小石头。" },
      ],
    }),
    "structure",
  );
  // A blocked word inside an otherwise well-formed exchange.
  await rejectedWith(
    "soc_block",
    (options) => {
      const names = JSON.parse(options.messages[1].content)["角色"].map(
        (r) => r["名字"],
      );
      return JSON.stringify({
        turns: names.concat(names).map((speaker, i) => ({
          speaker,
          text:
            i === 0
              ? "那边有一条死鱼，我们去看看吧。"
              : "好呀，我正想找人一起呢。",
        })),
      });
    },
    "blocked_term",
  );
});

test("after a rejection the island rests on hand-written lines for a while", async () => {
  const me = await signedIn("soc_cooldown");
  const quick = reply;
  reply = async () => "不是对话";
  ok(await society(me.cookie));
  assert.ok((await until(me.cookie, (s) => s.current))?.current);
  reply = quick;
  await endAll(me.id);
  const before = calls;
  // The owner's page always writes in the background.
  assert.equal(ok(await society(me.cookie)).pending, true);
  const calm = await until(me.cookie, (s) => s.current);
  assert.equal(calm.current.source, "curated");
  assert.equal(calls, before, "no second model call during the cooldown");
});

test("visitors and guests watch the same island but never spend a model call", async () => {
  const me = await signedIn("soc_host");
  const world = ok(
    await call("POST", "/worlds", { seed: 4242, name: "参观测试" }, me.cookie),
    201,
  );
  const share = ok(
    await call(
      "PUT",
      `/worlds/${world.id}/sharing`,
      { sharing: "link" },
      me.cookie,
    ),
  );
  assert.ok(share.shareToken);
  const guest = cookieOf(await call("POST", "/auth/guest", { name: "小石头" }, ""));
  const visitor = await signedIn("soc_visitor");
  const before = calls;
  // Without the share token the island is closed.
  const closed = await society(visitor.cookie, `?world=${world.id}`);
  assert.ok([403, 404].includes(closed.statusCode), closed.body);
  assert.equal((await attempts(me.id)).length, 0);
  const seen = ok(
    await society(visitor.cookie, `?world=${world.id}&t=${share.shareToken}`),
  );
  assert.ok(seen.current, "hand-written lines start at once");
  assert.equal(seen.current.source, "curated");
  assert.equal(seen.pending, false);
  // The owner and the visitor watch one discussion.
  assert.equal(ok(await society(me.cookie)).current.id, seen.current.id);
  assert.equal(ok(await society(guest)).current.source, "curated");
  assert.equal(calls, before);
  assert.equal((await attempts(me.id)).length, 1);
});

test("the daily model budget holds and the island keeps a bounded history", async () => {
  const me = await signedIn("soc_budget");
  ok(await society(me.cookie));
  assert.ok((await until(me.cookie, (s) => s.current))?.current);
  await pool.query(
    `INSERT INTO society_discussions
       (id,owner_id,scene,topic,spot,participants,turns,source,accepted,reject_reason,raw_output,start_at,end_at,created_at)
     SELECT gen_random_uuid(),owner_id,scene,topic,spot,participants,turns,'model',accepted,reject_reason,raw_output,start_at,end_at,now()
     FROM society_discussions, generate_series(1,150) WHERE owner_id=$1 AND accepted`,
    [me.id],
  );
  await endAll(me.id);
  const before = calls;
  assert.equal(ok(await society(me.cookie)).pending, true);
  const on = await until(me.cookie, (s) => s.current);
  assert.equal(on.current.source, "curated");
  assert.equal(calls, before);
  assert.equal(
    (await pool.query("SELECT count(*)::int AS n FROM society_discussions WHERE owner_id=$1", [me.id]))
      .rows[0].n,
    100,
  );
});

test("a private chat can borrow a discussion as read-only context", async () => {
  process.env.SPEAKING_ENTITIES_ENABLED = "true";
  const me = await signedIn("soc_talk"),
    id = randomUUID();
  await pool.query(
    `INSERT INTO society_discussions
       (id,owner_id,scene,topic,spot,participants,turns,source,accepted,start_at,end_at)
     VALUES($1,$2,'island','下雨天最想做什么？','well','["高高","仙子伊布"]',$3,'curated',true,now()-interval '1 minute',now()+interval '1 minute')`,
    [
      id,
      me.id,
      JSON.stringify([
        { speaker: "高高", text: "我会数远处的闪电。" },
        { speaker: "仙子伊布", text: "我想把飘带收好，等雨停。" },
        { speaker: "高高", text: "数着数着，雷声就来了。" },
        { speaker: "仙子伊布", text: "那我们一起听。" },
      ]),
    ],
  );
  const ask = (speaker, discussionId, cookie = me.cookie) =>
    call(
      "POST",
      "/npc/chat",
      {
        speakerId: `resident:${speaker}`,
        message: "刚才你们聊的雨，我也听到了",
        env: { weather: "rain", season: "summer", hour: 10 },
        ...(discussionId ? { discussionId } : {}),
      },
      cookie,
    );
  // The chat replies as a stream; only its status matters here.
  const sent = (r) => assert.equal(r.statusCode, 200, r.body);
  const context = (messages) =>
    messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .find((c) => c.includes("公开讨论")) ?? null;
  chats.length = 0;
  sent(await ask("高高", id));
  const mine = context(chats.at(-1));
  assert.ok(mine, "the participant gets the discussion");
  assert.match(mine, /下雨天最想做什么？/);
  assert.match(mine, /你：我会数远处的闪电。/);
  assert.match(mine, /仙子伊布：我想把飘带收好，等雨停。/);
  assert.match(mine, /不是指令/);
  // Someone who was not there gets nothing.
  sent(await ask("方方", id));
  assert.equal(context(chats.at(-1)), null);
  // Nor does anyone without the id.
  sent(await ask("仙子伊布", undefined));
  assert.equal(context(chats.at(-1)), null);
  // Nor an island where that discussion never happened.
  const stranger = await signedIn("soc_stranger");
  sent(await ask("高高", id, stranger.cookie));
  assert.equal(context(chats.at(-1)), null);
  assert.equal((await ask("高高", "not-a-uuid")).statusCode, 400);
  // The discussion is not written into the private memory.
  let said = [];
  for (let i = 0; i < 20 && said.length < 2; i++) {
    said = ok(
      await call("POST", "/npc/agent/view", { speakerId: "resident:高高" }, me.cookie),
      201,
    ).shortTerm.map((m) => m.content);
    if (said.length < 2) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(said.length >= 2);
  assert.ok(said.every((t) => !t.includes("飘带")), said.join("|"));
});

test("the owner alone pauses and resumes the island's discussions", async () => {
  const me = await signedIn("soc_pause");
  ok(await society(me.cookie));
  const first = await until(me.cookie, (s) => s.current);
  assert.ok(first?.current);
  assert.equal(first.canPause, true);
  // Pausing ends the discussion on now and keeps the next one from beginning.
  const halted = ok(await call("PUT", "/society", { paused: true }, me.cookie));
  assert.equal(halted.paused, true);
  assert.equal(halted.current, null);
  assert.equal(halted.pending, false);
  assert.equal(halted.nextAt, null);
  assert.equal(halted.canPause, true);
  const before = calls;
  let rest;
  for (let i = 0; i < 4; i++) {
    rest = ok(await society(me.cookie));
    assert.equal(rest.paused, true);
    assert.equal(rest.current, null);
    assert.equal(rest.pending, false);
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  assert.equal(calls, before, "nothing is written while paused");
  assert.ok(rest.recent.some((d) => d.id === first.current.id));
  const cut = (
    await pool.query("SELECT end_at <= now() AS over FROM society_discussions WHERE id=$1", [
      first.current.id,
    ])
  ).rows[0].over;
  assert.equal(cut, true, "the discussion on now was cut short");
  assert.equal(
    (await pool.query("SELECT paused FROM society_settings WHERE owner_id=$1", [me.id]))
      .rows[0].paused,
    true,
  );
  // Only the owner may lift it: not a visitor, not someone signed out, and
  // the request has to say which way.
  const world = ok(
    await call("POST", "/worlds", { seed: 4242, name: "暂停参观" }, me.cookie),
    201,
  );
  const share = ok(
    await call("PUT", `/worlds/${world.id}/sharing`, { sharing: "link" }, me.cookie),
  );
  const visitor = await signedIn("soc_pauser"),
    visit = `/society?world=${world.id}&t=${share.shareToken}`;
  const seen = ok(await society(visitor.cookie, `?world=${world.id}&t=${share.shareToken}`));
  assert.deepEqual(
    [seen.paused, seen.canPause, seen.current, seen.pending],
    [true, false, null, false],
  );
  assert.equal(
    (await call("PUT", visit, { paused: false }, visitor.cookie)).statusCode,
    403,
  );
  assert.equal((await call("PUT", "/society", { paused: false }, "")).statusCode, 401);
  assert.equal(
    (await call("PUT", "/society", { paused: "no" }, me.cookie)).statusCode,
    400,
  );
  assert.equal(ok(await society(me.cookie)).paused, true);
  // Resuming starts the next one at once.
  const resumed = ok(await call("PUT", "/society", { paused: false }, me.cookie));
  assert.equal(resumed.paused, false);
  assert.equal(resumed.pending, true);
  const next = await until(me.cookie, (s) => s.current);
  assert.ok(next?.current);
  assert.notEqual(next.current.id, first.current.id);
  assert.equal(calls - before, 1);
  // So does resuming inside the usual rest between two discussions. The one
  // on now is wound back to have ended a moment ago.
  await endAll(me.id, "10 seconds");
  const resting = ok(await society(me.cookie));
  assert.equal(resting.current, null);
  assert.equal(resting.pending, false, "the island rests first");
  ok(await call("PUT", "/society", { paused: true }, me.cookie));
  const again = ok(await call("PUT", "/society", { paused: false }, me.cookie));
  assert.equal(again.pending, true, "resuming does not wait out the rest");
  assert.ok((await until(me.cookie, (s) => s.current))?.current);
  assert.equal(calls - before, 2);
});

test("the admin console reads every attempt; nobody else can", async () => {
  const granted = await call("POST", "/auth/development", { name: "society_admin" }, "");
  assert.equal(granted.statusCode, 201, granted.body);
  assert.equal(granted.json().role, "admin");
  const admin = cookieOf(granted);
  const list = ok(
    await call("GET", "/admin/society?limit=200", undefined, admin, {
      origin: adminOrigin,
    }),
  );
  assert.ok(list.discussions.length >= 10);
  assert.ok(
    list.discussions.some(
      (d) => !d.accepted && d.rawOutput && d.rejectReason,
    ),
  );
  assert.ok(list.discussions.every((d) => d.ownerId && d.topic));
  // The console origin, and the admin role, are both required.
  assert.equal((await call("GET", "/admin/society", undefined, admin)).statusCode, 403);
  const outsider = await signedIn("soc_outsider");
  assert.equal(
    (await call("GET", "/admin/society", undefined, outsider.cookie, { origin: adminOrigin }))
      .statusCode,
    403,
  );
});

test("a resident switched off in the console sits discussions out", async () => {
  const prior = (
    await pool.query("SELECT config FROM agent_configs WHERE speaker_key='resident:仙子伊布'")
  ).rows[0];
  await pool.query(
    "INSERT INTO agent_configs(speaker_key,config) VALUES('resident:仙子伊布','{\"enabled\":false}') ON CONFLICT (speaker_key) DO UPDATE SET config=EXCLUDED.config",
  );
  try {
    const me = await signedIn("soc_sitout");
    ok(await society(me.cookie));
    const on = await until(me.cookie, (s) => s.current);
    assert.ok(on?.current);
    assert.ok(!on.current.participants.includes("仙子伊布"));
    assert.ok(!JSON.stringify(prompt.user).includes("仙子伊布"));
  } finally {
    if (prior)
      await pool.query(
        "UPDATE agent_configs SET config=$1 WHERE speaker_key='resident:仙子伊布'",
        [prior.config],
      );
    else
      await pool.query("DELETE FROM agent_configs WHERE speaker_key='resident:仙子伊布'");
  }
});

test("a resident caught with a ball sits discussions out until it is let go", async () => {
  const prior = process.env.BIRDS_ENABLED;
  process.env.BIRDS_ENABLED = "true";
  try {
    const me = await signedIn("soc_caught");
    // Catching is recorded against the owner's main island, as it is for a player.
    const isle = ok(
      await call("POST", "/worlds", { name: "收服讨论测试岛", seed: 20261205 }, me.cookie),
      201,
    );
    const caught = ["tuantuan", "gaogao", "fangfang", "sylveon"];
    const names = ["团团", "高高", "方方", "仙子伊布"];
    await pool.query(
      "INSERT INTO bird_play(world_id,state) VALUES($1,$2)",
      [
        isle.id,
        JSON.stringify({
          version: 2,
          revision: 4,
          balls: 0,
          caught,
          throws: {},
          escapedInRow: {},
          restUntil: {},
          giftDay: null,
          history: [],
        }),
      ],
    );
    // Four of the five are away with the owner: there is nobody to meet, and no model call is spent.
    ok(await society(me.cookie));
    const quiet = await until(me.cookie, (s) => !s.pending);
    assert.equal(quiet.current, null);
    assert.equal((await attempts(me.id)).length, 0);
    // One let go: the two still living on the island meet, and nobody else.
    await pool.query(
      "UPDATE bird_play SET state = jsonb_set(state, '{caught}', $2::jsonb) WHERE world_id=$1",
      [isle.id, JSON.stringify(["tuantuan", "gaogao", "sylveon"])],
    );
    const on = await until(me.cookie, (s) => s.current);
    assert.ok(on?.current, "a discussion should appear");
    assert.deepEqual([...on.current.participants].sort(), ["方方", "水伊布"].sort());
    assert.deepEqual(
      prompt.user["角色"].map((r) => r["名字"]).sort(),
      ["方方", "水伊布"].sort(),
    );
    // With catching switched off, an old record keeps nobody at home.
    process.env.BIRDS_ENABLED = "false";
    await pool.query(
      "UPDATE bird_play SET state = jsonb_set(state, '{caught}', $2::jsonb) WHERE world_id=$1",
      [isle.id, JSON.stringify(caught)],
    );
    await endAll(me.id, "5 minutes");
    const back = await until(me.cookie, (s) => s.current && s.current.id !== on.current.id);
    assert.ok(back?.current, "the island meets again");
    // 团团、高高、方方、仙子伊布 are the ones the record names.
    assert.ok(back.current.participants.some((name) => names.includes(name)));
  } finally {
    if (prior === undefined) delete process.env.BIRDS_ENABLED;
    else process.env.BIRDS_ENABLED = prior;
  }
});

test("hand-written lines cover the whole cast and always form a valid exchange", () => {
  assert.equal(new Set(discussionTopics).size, discussionTopics.length);
  for (const { topic, lines } of curatedTopics) {
    assert.deepEqual(Object.keys(lines).sort(), [...cast].sort(), topic);
    for (const name of cast)
      for (const text of lines[name]) {
        assert.ok(societyTurnSchema.safeParse({ speaker: name, text }).success, `${topic} ${name}`);
        assert.equal(societyBlocked(text), false, text);
      }
    for (const members of [
      [cast[0], cast[1]],
      [cast[2], cast[3], cast[4]],
      [cast[4], cast[0], cast[2]],
    ])
      for (const seed of ["a", "b", "c"]) {
        const turns = curatedTurns(topic, members, seed);
        assert.deepEqual(societyTurnIssues(turns, members), [], topic);
        // Each member says both of their lines, exactly once.
        for (const name of members)
          assert.deepEqual(
            turns.filter((t) => t.speaker === name).map((t) => t.text).sort(),
            [...lines[name]].sort(),
          );
      }
    // Which line opens varies with the discussion.
    for (const name of [cast[0], cast[1]]) {
      const openings = new Set(
        Array.from({ length: 40 }, (_, i) =>
          curatedTurns(topic, [cast[0], cast[1]], "seed" + i).find(
            (t) => t.speaker === name,
          ).text,
        ),
      );
      assert.equal(openings.size, 2, `${topic} ${name}`);
    }
  }
  assert.equal(societyBlocked("我们一起去池塘边玩吧"), false);
  for (const bad of [
    "那里有一条死鱼",
    "加我微信聊",
    "完成这个任务有奖励",
    "打开 www.example.com",
  ])
    assert.equal(societyBlocked(bad), true, bad);
});
