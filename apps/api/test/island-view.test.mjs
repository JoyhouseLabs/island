import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { createApplication } from "../dist/app.js";
import { LlmService } from "../dist/core/llm.js";
import { migrateTestDatabase } from "../../../scripts/migrate-test-database.mjs";

test("island guide follows its chosen window, recovers the latest view and pins each question", async () => {
  const databaseUrl = process.env.TEST_DATABASE_URL;
  if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
    throw Error("test DB required");
  const pool = new pg.Pool({ connectionString: databaseUrl }),
    users = [],
    world = randomUUID();
  let app;
  try {
    await migrateTestDatabase(pool);
    const origin = "http://localhost:5178";
    app = await createApplication({
      databaseUrl,
      origin,
      origins: [origin],
      adminOrigins: [origin],
      adminSubjects: [],
      production: false,
      devAuth: true,
    });
    const http = app.getHttpAdapter().getInstance();
    const call = (method, url, headers = {}, payload) =>
      http.inject({ method, url, headers: { origin, ...headers }, payload });
    const ok = async (promise) => {
      const r = await promise;
      assert.ok([200, 201].includes(r.statusCode), r.body);
      return r.json();
    };
    const login = async (name) => {
      const r = await call("POST", "/api/auth/development", {}, { name });
      assert.equal(r.statusCode, 201, r.body);
      users.push(r.json().id);
      return { cookie: r.headers["set-cookie"].split(";")[0] };
    };
    const name = "guide-" + world.slice(0, 8),
      owner = await login(name),
      other = await login(name + "2");
    const second = await login(name);
    await pool.query(
      "INSERT INTO worlds(id,owner_id,revision,snapshot) VALUES($1,$2,1,'{}')",
      [world, users[0]],
    );
    const base = "/api/guided/island",
      path = base + "/" + world;
    const pair = await ok(call("POST", "/api/guided/devices"));
    const glasses = { authorization: "Bearer " + pair.token };
    const snapshot = () => ok(call("GET", base + "/device", glasses));
    assert.equal((await snapshot()).paired, false);
    assert.equal(
      (await call("POST", path + "/follow", other, { code: pair.code }))
        .statusCode,
      403,
    );
    const { producer } = await ok(
      call("POST", path + "/follow", owner, { code: pair.code }),
    );
    const pet = { id: "p1", name: "水伊布" },
      bird = { id: "p2", name: "闪电鸟" };
    const view = { area: "flowerbed", facing: bird, nearby: pet };
    const publish = (key, sequence, view, headers = owner) =>
      call("PUT", path + "/events", headers, { producer: key, sequence, view });
    const first = await ok(publish(producer, 1, view));
    assert.deepEqual(first.events, [
      "areaChanged",
      "facingChanged",
      "nearbyChanged",
    ]);
    assert.deepEqual((await snapshot()).observation, {
      kind: "island",
      objectId: world,
      source: "主岛",
      title: "花圃旁",
      view,
    });
    assert.deepEqual(await ok(publish(producer, 2, view)), {
      events: [],
      revision: first.revision,
    });
    const turn = await ok(publish(producer, 4, { ...view, facing: pet }));
    assert.deepEqual(turn.events, ["facingChanged"]);
    await ok(publish(producer, 3, view));
    assert.deepEqual((await snapshot()).observation.view.facing, pet);
    assert.equal((await publish(producer, 5, view, other)).statusCode, 403);
    const ask = () =>
      call("POST", base + "/question", glasses, {
        world,
        revision: turn.revision,
        question: "面前是谁？",
      });
    const model = app.get(LlmService);
    model.completion = async (opts) => {
      assert.ok(opts.messages[1].content.includes("水伊布"));
      return "镜头对着水伊布。";
    };
    for (let i = 0; i < 8; i++) assert.equal((await ok(ask())).answer, "镜头对着水伊布。");
    model.completion = async () => {
      await ok(publish(producer, 5, { ...view, area: "garden" }));
      return "旧视野回答";
    };
    assert.equal((await ask()).statusCode, 409);
    const stacked={area:"place",placeId:"pm-stacked",name:"同一个地点",spot:"观察台",hint:"看一看。",facing:null,nearby:null};
    const under=await ok(publish(producer,6,{...stacked,surface:"ground",anchorId:"below"}));
    model.completion=async()=>{
      await ok(publish(producer,7,{...stacked,surface:"deck",anchorId:"above"}));
      return "来自下层的迟到回答";
    };
    assert.equal((await call("POST",base+"/question",glasses,{world,revision:under.revision,question:"我在哪一层？"})).statusCode,409);
    assert.ok((await snapshot()).revision>under.revision);
    await ok(publish(producer,8,null));
    assert.equal((await snapshot()).observation,null);
    const { producer: newKey } = await ok(
      call("POST", path + "/follow", second, {}),
    );
    assert.equal((await publish(producer, 6, view)).statusCode, 409);
    assert.equal((await snapshot()).observation, null);
    await ok(publish(newKey, 1, view, second));
    await pool.query(
      "UPDATE companion_island_links SET updated_at=now()-interval '30 seconds' WHERE world_id=$1",
      [world],
    );
    assert.equal((await snapshot()).observation, null);
    await ok(publish(newKey, 2, view, second));
    assert.deepEqual((await snapshot()).observation, {
      kind: "island",
      objectId: world,
      source: "主岛",
      title: "花圃旁",
      view,
    });
    const room = {
      area: "room",
      room: "library",
      spot: "阅读角",
      hint: "看看桌上的书",
      facing: null,
      nearby: null,
    };
    const entered = await ok(publish(newKey, 3, room, second));
    assert.equal((await snapshot()).observation.title, "林间书屋 · 阅读角");
    assert.deepEqual(await ok(publish(newKey, 4, room, second)), {
      revision: entered.revision,
      events: [],
    });
    assert.equal(
      (await publish(newKey, 5, { ...room, room: "unknown" }, second))
        .statusCode,
      400,
    );
    const moved = await ok(
      publish(newKey, 6, { ...room, room: "garden", spot: "温室旁" }, second),
    );
    assert.ok(moved.revision > entered.revision);
    await ok(publish(newKey, 5, room, second));
    assert.equal((await snapshot()).observation.title, "私家花园 · 温室旁");
    const { GuidedVoice } = await import("../dist/reading/guided-voice.js");
    const { AgoraGateway } = await import("../dist/reading/agora.js");
    const { ContentService } = await import("../dist/content/content.js");
    const provider = [];
    let history = [
      { role: "user", content: "挂断" },
      { role: "assistant", content: "结束通话" },
      { role: "user", content: "私人问题，怎么挂断？" },
      { role: "assistant", content: "试着对比两页。" },
    ];
    app.get(GuidedVoice).gateway = new AgoraGateway(
      {
        appId: "a".repeat(32),
        certificate: "b".repeat(32),
        pipelineId: "studio",
        whipOrigin: "https://whip.example.test",
      },
      async (url, init) => {
        provider.push({ url, body: init.body, method: init.method });
        if (url.endsWith("/history"))
          return Response.json({
            contents: history,
          });
        return Response.json(
          url.endsWith("/join") ? { agent_id: "test-agent" } : {},
        );
      },
    );
    app.get(ContentService).bookEdition = async (user, book) => {
      assert.equal(user, users[0]);
      assert.equal(book, "test-book");
      return {
        book: {
          title: "例书",
          chapters: [{ lines: ["第一句"] }, { lines: ["第二句"] }],
        },
      };
    };
    const voice = base + "/voice";
    assert.equal(
      (await call("POST", voice + "/glasses", owner, {})).statusCode,
      401,
    );
    const reservation = await ok(call("POST", voice + "/glasses", glasses, {}));
    assert.ok(reservation.whip.token);
    const pathVoice = voice + "/" + reservation.id;
    assert.equal(
      (await call("POST", voice + "/glasses", glasses, {})).statusCode,
      409,
    );
    const start = () => call("POST", pathVoice + "/glasses-start", glasses, {});
    const started = await ok(start());
    assert.equal(started.agent, undefined);
    assert.equal(started.seconds, undefined);
    await pool.query(
      "UPDATE guided_voice_sessions SET started_at=now()-interval '7 minutes',expires_at=now()+interval '45 seconds' WHERE id=$1",
      [reservation.id],
    );
    assert.equal((await start()).statusCode, 409);
    assert.match(provider[0].body, /温室旁/);
    const waitFor = async (predicate) => {
      for (let i = 0; i < 60; i++) {
        if (await predicate()) return;
        await new Promise((done) => setTimeout(done, 100));
      }
      assert.fail("guide did not sync");
    };
    await ok(
      publish(
        newKey,
        7,
        { ...room, reading: { book: "test-book", page: 1 } },
        second,
      ),
    );
    await waitFor(() =>
      provider.some(
        (p) => p.url.endsWith("/update") && p.body.includes("第一句"),
      ),
    );
    await waitFor(
      async () => (await snapshot()).voice.caption?.text === "试着对比两页。",
    );
    assert.ok(!JSON.stringify(await snapshot()).includes("私人问题"));
    await ok(
      publish(
        newKey,
        8,
        { ...room, reading: { book: "test-book", page: 2 } },
        second,
      ),
    );
    assert.equal((await snapshot()).voice.caption, undefined);
    await waitFor(() =>
      provider.some(
        (p) => p.url.endsWith("/update") && p.body.includes("第二句"),
      ),
    );
    assert.equal(provider.filter((p) => p.url.endsWith("/join")).length, 1);
    assert.equal(provider.filter((p) => p.url.endsWith("/update")).length, 2);
    assert.ok(
      provider.some((p) => p.url.endsWith("/history") && p.method === "GET"),
    );
    // A standalone command in the last user turn also works without a wake word.
    // The assistant response may already be present by the time we poll.
    history = [
      { role: "user", content: "乐奇，挂断。" },
      { role: "assistant", content: "好的。" },
    ];
    await waitFor(() => provider.some((p) => p.url.endsWith("/leave")));
    assert.equal((await snapshot()).voice.id, undefined);
    await ok(call("DELETE", pathVoice, glasses));
    assert.equal(provider.filter((p) => p.url.endsWith("/leave")).length, 1);
    history = [];
    const renewed = await pool.query(
      "SELECT expires_at>now()+interval '3 minutes' AS renewed FROM guided_voice_sessions WHERE id=$1",
      [reservation.id],
    );
    assert.equal(renewed.rows[0].renewed, true);
    // Exercise both the former per-minute and rolling account limits.
    for (let i = 0; i < 13; i++) {
      const again = await ok(call("POST", voice + "/glasses", glasses, {}));
      const path = voice + "/" + again.id;
      await ok(call("POST", path + "/glasses-start", glasses, {}));
      await ok(call("DELETE", path, glasses));
    }
    await ok(publish(newKey, 9, null, second));
    assert.equal(
      (await call("POST", voice + "/glasses", glasses, {})).statusCode,
      409,
    );
    assert.equal((await snapshot()).observation, null);
  } finally {
    await app?.close();
    await pool.query("DELETE FROM worlds WHERE id=$1", [world]);
    for (const id of new Set(users)) {
      await pool.query("DELETE FROM sessions WHERE user_id=$1", [id]);
      await pool.query("DELETE FROM auth_identities WHERE user_id=$1", [id]);
      await pool.query("DELETE FROM users WHERE id=$1", [id]);
    }
    await pool.end();
  }
});
