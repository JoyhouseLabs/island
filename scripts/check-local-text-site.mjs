// Real local text endpoint, synthetic accounts, no actual glasses or audio.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { createApplication } from "../apps/api/dist/app.js";
import { localTextConfig } from "../apps/api/dist/core/config.js";
import { withLocalDatabases } from "./local-test-databases.mjs";

const llm = localTextConfig(process.env);
const upstream = globalThis.fetch;
const requests = [];
let signal;
globalThis.fetch = (url, options) => {
  requests.push(String(url));
  assert.equal(String(url), llm.baseUrl + "/chat/completions");
  assert.equal(options.redirect, "error");
  assert.equal(JSON.parse(options.body).model, llm.model);
  const pending = upstream(url, options);
  signal?.();
  return pending;
};
process.env.SPEAKING_ENTITIES_ENABLED = "true";
await withLocalDatabases(async (databaseUrl) => {
  const origin = "http://localhost:5178";
  const app = await createApplication({
    databaseUrl,
    origin,
    origins: [origin],
    adminOrigins: [],
    adminSubjects: [],
    production: false,
    devAuth: true,
    llm,
  });
  const db = new pg.Pool({ connectionString: databaseUrl });
  try {
    const http = app.getHttpAdapter().getInstance();
    const request = (method, path, payload, headers = {}) =>
      http.inject({
        method,
        url: "/api/" + path,
        payload,
        headers: { origin, ...headers },
      });
    const ok = async (promise) => {
      const r = await promise;
      assert.ok(
        [200, 201].includes(r.statusCode),
        "unexpected HTTP " + r.statusCode,
      );
      return r.json();
    };
    const status = await ok(request("GET", "intelligence/status"));
    assert.ok(status.tutor && status.npc && !status.speech && !status.asr);
    const world = randomUUID();
    const account = await request("POST", "auth/development", {
      name: "pilot-" + world.slice(0, 8),
    });
    const owner = { cookie: account.headers["set-cookie"].split(";")[0] };
    await db.query(
      "INSERT INTO worlds(id,owner_id,revision,snapshot) VALUES($1,$2,1,'{}')",
      [world, account.json().id],
    );
    for (const [path, payload] of [
      [
        "tutor/chat",
        {
          bookId: "qianziwen",
          chapterId: "qian-p1",
          lineIndex: 0,
          question: "用一句话解释天地玄黄。",
        },
      ],
      [
        "npc/chat",
        {
          speakerId: "species:fox",
          message: "请用一句话告诉我怎样观察一片树叶。",
        },
      ],
    ]) {
      const r = await request("POST", path, payload, owner);
      assert.equal(r.statusCode, 200, path);
      assert.match(r.body, /event: delta/);
      assert.match(r.body, /event: done/);
      console.log("PASS", path, "real local stream");
    }
    const pair = await ok(request("POST", "guided/devices"));
    const device = { authorization: "Bearer " + pair.token };
    const path = "guided/island/" + world;
    const { producer } = await ok(
      request("POST", path + "/follow", { code: pair.code }, owner),
    );
    const publish = (sequence, area) =>
      ok(
        request(
          "PUT",
          path + "/events",
          { producer, sequence, view: { area, facing: null, nearby: null } },
          owner,
        ),
      );
    const { revision } = await publish(1, "flowerbed");
    const ask = () =>
      request(
        "POST",
        "guided/island/question",
        { world, revision, question: "这里可以观察什么？" },
        device,
      );
    assert.ok((await ok(ask())).answer.trim());
    const started = new Promise((resolve) => {
      signal = resolve;
    });
    const pending = ask();
    await Promise.race([
      started,
      pending.then(() => {
        throw Error("No local request");
      }),
    ]);
    await publish(2, "garden");
    assert.equal((await pending).statusCode, 409);
    assert.ok(requests.length >= 4);
    console.log(
      "PASS real text reply, outdated reply rejected, no ASR/TTS,",
      requests.length,
      "local model requests",
    );
  } finally {
    await db.end();
    await app.close();
  }
});
