import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { createApplication } from "../dist/app.js";
import { AgentRuntime } from "../dist/residents/agents/runtime.js";
import { ResidentChainService } from "../dist/residents/agents/chain-status.js";
import { LlmService } from "../dist/core/llm.js";
import { Database } from "../dist/core/database.js";
import { McpConnection } from "../dist/residents/agents/mcp.js";
import { agentConfigSchema } from "../../../open/packages/contracts/dist/index.js";
import { migrateTestDatabase } from "../../../scripts/migrate-test-database.mjs";
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("Explicit _test database required");
const pool = new pg.Pool({ connectionString: databaseUrl });
const origin = "http://localhost:5178",
  adminOrigin = "http://localhost:5179";
let app, http, runtime, llm, owner, other, admin, ownerId, otherId, world;
const suffix = randomUUID().slice(0, 8),
  adminName = "agent_admin_" + suffix;
const req = (method, url, payload, cookie = owner, from = origin) =>
  http.inject({
    method,
    url: "/api" + url,
    headers: { origin: from, ...(cookie ? { cookie } : {}) },
    ...(payload ? { payload } : {}),
  });
const login = async (name) => {
  const r = await req("POST", "/auth/development", { name }, "");
  assert.equal(r.statusCode, 201);
  return r.headers["set-cookie"].split(";")[0];
};
const fresh = () => ({ userId: ownerId, ownerId, key: "test:" + randomUUID() });
before(async () => {
  process.env.SPEAKING_ENTITIES_ENABLED = "true";
  await migrateTestDatabase(pool);
  app = await createApplication({
    databaseUrl,
    origin,
    origins: [origin, adminOrigin],
    adminOrigins: [adminOrigin],
    adminSubjects: [adminName],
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
  runtime = app.get(AgentRuntime);
  llm = app.get(LlmService);
  owner = await login("agent_owner_" + suffix);
  other = await login("agent_other_" + suffix);
  admin = await login(adminName);
  ownerId = (await req("GET", "/auth/me")).json().id;
  otherId = (await req("GET", "/auth/me", null, other)).json().id;
  world = (
    await req("POST", "/worlds", { seed: 123, name: "居民隔离测试" })
  ).json();
});
after(async () => {
  await app?.close();
  await pool.end();
});
test("public chain status exposes no account data and explicitly forbids HTTP caching", async () => {
  const chain = app.get(ResidentChainService);
  const original = chain.status;
  chain.status = async () => ({ integration: "contracts_only", verification: "unavailable", block: null });
  try {
    const result = await req("GET", "/residents/chain", null, "");
    assert.equal(result.statusCode, 200);
    assert.equal(result.headers["cache-control"], "no-store");
    assert.deepEqual(result.json(), { integration: "contracts_only", verification: "unavailable", block: null });
  } finally { chain.status = original; }
});
test("memory endpoints authenticate and reject another account private island", async () => {
  assert.equal(
    (await req("POST", "/npc/agent/view", { speakerId: "resident:水伊布" }, ""))
      .statusCode,
    401,
  );
  assert.equal(
    (
      await req(
        "POST",
        "/npc/agent/view",
        { speakerId: "resident:水伊布", world: world.id },
        other,
      )
    ).statusCode,
    403,
  );
  const v = await req("POST", "/npc/agent/view", {
    speakerId: "resident:水伊布",
  });
  assert.equal(v.statusCode, 201);
  assert.ok(v.json().config.memory);
});
test("admin settings require admin and admin origin; unknown grants fail", async () => {
  assert.equal(
    (await req("GET", "/admin/agents", null, owner, adminOrigin)).statusCode,
    403,
  );
  assert.equal(
    (await req("GET", "/admin/agents", null, admin, origin)).statusCode,
    403,
  );
  const list = await req("GET", "/admin/agents", null, admin, adminOrigin);
  assert.equal(list.statusCode, 200);
  assert.ok(list.json().characters.some((c) => c.key === "resident:水伊布"));
  assert.equal(
    (
      await req(
        "PUT",
        "/admin/agents/profiles/resident%3A水伊布",
        { skills: ["not.registered"] },
        admin,
        adminOrigin,
      )
    ).statusCode,
    400,
  );
});
test("short and long memory survive new service instances but isolate actor, user and island owner", async () => {
  const t = fresh(),
    cfg = agentConfigSchema.parse({});
  const c = await runtime.context(t, cfg);
  await runtime.remember(t, c.epoch, "喜欢画蓝色的花", "user");
  await runtime.exchange(t, c.epoch, "你好", "你好呀", cfg);
  const reboot = new AgentRuntime(app.get(Database), llm);
  const view = await reboot.view(t);
  assert.equal(view.longTerm[0].content, "喜欢画蓝色的花");
  assert.equal(view.shortTerm.length, 2);
  for (const isolated of [
    { ...t, key: t.key + "-other" },
    { ...t, userId: otherId },
    { ...t, ownerId: otherId },
  ]) {
    const v = await reboot.view(isolated);
    assert.equal(v.longTerm.length, 0);
    assert.equal(v.shortTerm.length, 0);
  }
});
test("short term respects time window and retention count", async () => {
  const t = fresh(),
    cfg = agentConfigSchema.parse({
      memory: { shortTermHours: 1, recentMessages: 2 },
    });
  const c = await runtime.context(t, cfg);
  await runtime.exchange(t, c.epoch, "旧消息", "旧回复", cfg);
  await pool.query(
    "UPDATE agent_events SET created_at=now()-interval '2 hours' WHERE speaker_key=$1",
    [t.key],
  );
  assert.equal((await runtime.context(t, cfg)).shortTerm.length, 0);
  await runtime.exchange(t, c.epoch, "新消息", "新回复", cfg);
  assert.equal((await runtime.context(t, cfg)).shortTerm.length, 2);
});
test("forget invalidates in-flight writes and also clears derived context", async () => {
  const t = fresh(),
    cfg = agentConfigSchema.parse({});
  const c = await runtime.context(t, cfg);
  await runtime.remember(t, c.epoch, "要遗忘的事", "user");
  await runtime.exchange(t, c.epoch, "旧上下文", "旧回复", cfg);
  await runtime.forget(t);
  await runtime.exchange(t, c.epoch, "迟到的问题", "迟到的回复", cfg);
  await runtime.remember(t, c.epoch, "迟到的记事", "agent");
  const v = await runtime.view(t);
  assert.equal(v.shortTerm.length, 0);
  assert.equal(v.longTerm.length, 0);
  assert.equal(v.summary, "");
  await assert.rejects(() => runtime.assertEpoch(t, c.epoch));
});
test("long-term compaction includes previous summary and cannot resurrect deleted memory", async () => {
  const t = fresh(),
    cfg = agentConfigSchema.parse({});
  const c = await runtime.context(t, cfg);
  await pool.query(
    "UPDATE agent_threads SET summary=$4 WHERE user_id=$1 AND owner_id=$2 AND speaker_key=$3",
    [t.userId, t.ownerId, t.key, "很早以前喜欢画画"],
  );
  let captured = "";
  llm.completion = async (options) => {
    captured = JSON.stringify(options.messages);
    return "保留旧喜好，并添加新约定";
  };
  for (let i = 0; i < 6; i++)
    await runtime.exchange(t, c.epoch, "问题" + i, "回答" + i, cfg);
  assert.ok(captured.includes("很早以前喜欢画画"));
  assert.equal((await runtime.view(t)).summary, "保留旧喜好，并添加新约定");
});
test("autonomous decision executes only granted builtin and enforces cooldown, idempotency, daily budget", async () => {
  const t = fresh(),
    cfg = agentConfigSchema.parse({
      autonomy: { enabled: true, intervalSeconds: 60, dailyDecisions: 1 },
      skills: ["island.remember"],
    });
  await pool.query(
    "INSERT INTO agent_configs(speaker_key,config) VALUES($1,$2)",
    [t.key, JSON.stringify(cfg)],
  );
  llm.completion = async () =>
    JSON.stringify({
      intent: "记住我的计划",
      skill: "island.remember",
      arguments: { content: "今天想看花" },
    });
  const profile = {
    key: t.key,
    name: "伙伴",
    role: "animal",
    appearance: "小动物",
    persona: { temperament: "温和", speechStyle: "简短", likes: "花" },
  };
  const id = randomUUID();
  assert.equal(
    (await runtime.decide(t, profile, {}, "tick", true, id)).status,
    "completed",
  );
  assert.equal((await runtime.view(t)).longTerm[0].source, "agent");
  assert.equal(
    (await runtime.decide(t, profile, {}, "tick", true, id)).status,
    "limited",
  );
  await pool.query(
    "UPDATE agent_threads SET last_decision_at='-infinity' WHERE speaker_key=$1",
    [t.key],
  );
  assert.equal(
    (await runtime.decide(t, profile, {}, "tick", true, randomUUID())).status,
    "limited",
  );
});
test("revoking a role grant while model is thinking prevents skill execution", async () => {
  const t = fresh(),
    cfg = agentConfigSchema.parse({
      autonomy: { enabled: true },
      skills: ["island.remember"],
    });
  await pool.query(
    "INSERT INTO agent_configs(speaker_key,config) VALUES($1,$2)",
    [t.key, JSON.stringify(cfg)],
  );
  llm.completion = async () => {
    await pool.query(
      "UPDATE agent_configs SET config=$2 WHERE speaker_key=$1",
      [t.key, JSON.stringify({ ...cfg, skills: [] })],
    );
    return JSON.stringify({
      intent: "记事",
      skill: "island.remember",
      arguments: { content: "不应保存" },
    });
  };
  const p = {
    key: t.key,
    name: "伙伴",
    role: "animal",
    appearance: "小动物",
    persona: { temperament: "", speechStyle: "", likes: "" },
  };
  assert.equal(
    (await runtime.decide(t, p, {}, "tick", true, randomUUID())).status,
    "failed",
  );
  assert.equal((await runtime.view(t)).longTerm.length, 0);
});
test("MCP skill requires explicit autonomous grant and dispatches validated arguments", async () => {
  const t = fresh(),
    skill = "test-" + randomUUID(),
    config = {
      id: skill,
      label: "天气",
      endpoint: "https://example.com/mcp",
      tokenEnv: "",
      tool: "weather",
      enabled: true,
      autonomousAllowed: false,
      ownerIds: [ownerId],
    };
  const tool = {
    name: "weather",
    inputSchema: {
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"],
      additionalProperties: false,
    },
  };
  await pool.query(
    "INSERT INTO agent_skills(id,config,tool_schema) VALUES($1,$2,$3)",
    [skill, JSON.stringify(config), JSON.stringify(tool)],
  );
  const cfg = agentConfigSchema.parse({
    autonomy: { enabled: true },
    skills: [skill],
  });
  await pool.query(
    "INSERT INTO agent_configs(speaker_key,config) VALUES($1,$2)",
    [t.key, JSON.stringify(cfg)],
  );
  assert.equal((await runtime.skills(cfg, true, ownerId)).length, 0);
  assert.equal((await runtime.skills(cfg, false, otherId)).length, 0);
  await pool.query(
    "UPDATE agent_skills SET config=$2,revision=revision+1 WHERE id=$1",
    [skill, JSON.stringify({ ...config, autonomousAllowed: true })],
  );
  const original = {
    connect: McpConnection.prototype.connect,
    tools: McpConnection.prototype.tools,
    call: McpConnection.prototype.call,
  };
  let called = 0;
  McpConnection.prototype.connect = async () => {};
  McpConnection.prototype.tools = async () => [tool];
  McpConnection.prototype.call = async (name, args) => {
    assert.equal(name, "weather");
    assert.deepEqual(args, { city: "杭州" });
    called++;
    return "晴天";
  };
  llm.completion = async () =>
    JSON.stringify({ intent: "看看天气", skill, arguments: { city: "杭州" } });
  try {
    assert.equal(
      (
        await runtime.decide(
          t,
          {
            key: t.key,
            name: "伙伴",
            role: "animal",
            appearance: "小动物",
            persona: {},
          },
          {},
          "tick",
          true,
          randomUUID(),
        )
      ).status,
      "completed",
    );
    assert.equal(called, 1);
  } finally {
    Object.assign(McpConnection.prototype, original);
  }
});
test("disabled MCP skill can be turned off without contacting its unavailable server", async () => {
  const id = "offline-" + randomUUID();
  const config = {
    id,
    label: "离线工具",
    endpoint: "https://example.com/mcp",
    tool: "tool",
    tokenEnv: "",
    enabled: true,
    autonomousAllowed: true,
  };
  await pool.query(
    "INSERT INTO agent_skills(id,config,tool_schema) VALUES($1,$2,$3)",
    [id, JSON.stringify(config), "{}"],
  );
  const result = await req(
    "PUT",
    "/admin/agents/skills/" + id,
    { ...config, enabled: false },
    admin,
    adminOrigin,
  );
  assert.equal(result.statusCode, 200);
  assert.equal(
    (await pool.query("SELECT config FROM agent_skills WHERE id=$1", [id]))
      .rows[0].config.enabled,
    false,
  );
});
test("concurrent autonomous requests share a database lease and call the model once", async () => {
  const t = fresh(),
    cfg = agentConfigSchema.parse({ autonomy: { enabled: true }, skills: [] });
  await pool.query(
    "INSERT INTO agent_configs(speaker_key,config) VALUES($1,$2)",
    [t.key, JSON.stringify(cfg)],
  );
  let release, started;
  const ready = new Promise((r) => (started = r));
  let calls = 0;
  llm.completion = async () => {
    calls++;
    started();
    await new Promise((r) => (release = r));
    return '{"intent":"看看周围","skill":null,"arguments":{}}';
  };
  const profile = {
    key: t.key,
    name: "伙伴",
    role: "animal",
    appearance: "小动物",
    persona: {},
  };
  const first = runtime.decide(t, profile, {}, "tick", true, randomUUID());
  await ready;
  assert.equal(
    (await runtime.decide(t, profile, {}, "tick", true, randomUUID())).status,
    "limited",
  );
  release();
  assert.equal((await first).status, "completed");
  assert.equal(calls, 1);
});
test("forget during planning cancels the decision and prevents old events from returning", async () => {
  const t = fresh(),
    cfg = agentConfigSchema.parse({
      autonomy: { enabled: true },
      skills: ["island.remember"],
    });
  await pool.query(
    "INSERT INTO agent_configs(speaker_key,config) VALUES($1,$2)",
    [t.key, JSON.stringify(cfg)],
  );
  llm.completion = async () => {
    await runtime.forget(t);
    return '{"intent":"旧记事","skill":"island.remember","arguments":{"content":"不要恢复"}}';
  };
  await runtime.decide(
    t,
    {
      key: t.key,
      name: "伙伴",
      role: "animal",
      appearance: "小动物",
      persona: {},
    },
    {},
    "tick",
    true,
    randomUUID(),
  );
  const view = await runtime.view(t);
  assert.equal(view.longTerm.length, 0);
  assert.equal(view.shortTerm.length, 0);
  assert.ok(view.runs.every((r) => r.status === "cancelled"));
});
test("changing display name keeps the same memory identity", async () => {
  const t = fresh(),
    cfg = agentConfigSchema.parse({ name: "旧名字" });
  await pool.query(
    "INSERT INTO agent_configs(speaker_key,config) VALUES($1,$2)",
    [t.key, JSON.stringify(cfg)],
  );
  const c = await runtime.context(t, cfg);
  await runtime.remember(t, c.epoch, "一起看过花", "user");
  await pool.query("UPDATE agent_configs SET config=$2 WHERE speaker_key=$1", [
    t.key,
    JSON.stringify({ ...cfg, name: "新名字" }),
  ]);
  const v = await runtime.view(t);
  assert.equal(v.config.name, "新名字");
  assert.equal(v.longTerm[0].content, "一起看过花");
});
