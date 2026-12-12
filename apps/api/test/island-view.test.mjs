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
    assert.equal((await ok(ask())).answer, "镜头对着水伊布。");
    model.completion = async () => {
      await ok(publish(producer, 5, { ...view, area: "garden" }));
      return "旧视野回答";
    };
    assert.equal((await ask()).statusCode, 409);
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
    await ok(publish(newKey, 7, null, second));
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
