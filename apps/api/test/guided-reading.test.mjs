import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { createApplication } from "../dist/app.js";
import { migrateTestDatabase } from "../../../scripts/migrate-test-database.mjs";

test("draft, publish, phone/device handoff, private excerpt, notes, revision conflict and revocation", async () => {
  const databaseUrl = process.env.TEST_DATABASE_URL;
  if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
    throw Error("test DB required");
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const admin = "http://localhost:5179",
    game = "http://localhost:5178";
  const suffix = randomUUID().slice(0, 8),
    name = "guide-" + suffix,
    bookId = "book-" + suffix;
  let app;
  const users = [];
  try {
    await migrateTestDatabase(pool);
    app = await createApplication({
      databaseUrl,
      origin: game,
      origins: [game, admin],
      adminOrigins: [admin],
      adminSubjects: [name],
      production: false,
      devAuth: true,
    });
    const http = app.getHttpAdapter().getInstance();
    const call = async (method, url, headers = {}, payload) =>
      http.inject({ method, url, headers, ...(payload ? { payload } : {}) });
    const ok = async (promise) => {
      const r = await promise;
      assert.ok([200, 201].includes(r.statusCode), r.body);
      return r.json();
    };
    async function login(name) {
      const r = await call(
        "POST",
        "/api/auth/development",
        { origin: admin },
        { name },
      );
      assert.equal(r.statusCode, 201, r.body);
      users.push(r.json().id);
      return { cookie: r.headers["set-cookie"].split(";")[0], origin: admin };
    }
    const editor = await login(name),
      phone = { ...editor, origin: game },
      other = await login(name + "-2");
    const base = "/api/guided/books/" + bookId;
    const sample = (
      await pool.query(
        "SELECT definition FROM content_items WHERE id='naval-reading'",
      )
    ).rows[0].definition;
    const book = { ...sample, id: bookId };
    const [first, second] = book.passages;
    const save = () =>
      ok(
        call("PUT", "/api/admin/books/" + bookId, editor, { definition: book }),
      );
    const publish = () =>
      ok(call("POST", "/api/admin/books/" + bookId + "/publish", editor));
    await save();
    assert.equal((await call("GET", base, phone)).statusCode, 404);
    await publish();
    const initial = await ok(call("GET", base, phone));
    assert.equal(initial.passageId, first.id);
    const pair = await ok(call("POST", "/api/guided/devices"));
    const glasses = { authorization: "Bearer " + pair.token };
    assert.deepEqual(await ok(call("GET", "/api/guided/device", glasses)), {
      paired: false,
    });
    await ok(call("POST", base + "/pair", phone, { code: pair.code }));
    assert.equal(
      (await call("POST", base + "/pair", other, { code: pair.code }))
        .statusCode,
      404,
    );
    const target = { version: 1, passageId: second.id };
    const move = () =>
      call("PUT", base + "/position", glasses, { ...target, revision: 0 });
    const raced = await Promise.all([move(), move()]);
    assert.deepEqual(raced.map((r) => r.statusCode).sort(), [200, 409]);
    assert.equal((await ok(call("GET", base, phone))).passageId, second.id);
    await ok(
      call("PUT", base + "/excerpt", phone, {
        ...target,
        text: "本次配对的摘选",
      }),
    );
    const seen = await ok(call("GET", "/api/guided/device", glasses));
    assert.equal(seen.excerpt, "本次配对的摘选");
    assert.equal(seen.passage.id, second.id);
    assert.equal(
      (
        await call("PUT", "/api/guided/books/another/position", glasses, {
          ...target,
          revision: 1,
        })
      ).statusCode,
      401,
    );
    const note = { ...target, id: randomUUID(), text: "私人感想" };
    await ok(call("POST", base + "/notes", glasses, note));
    await ok(call("POST", base + "/notes", glasses, note));
    assert.equal((await ok(call("GET", base, phone))).notes.length, 1);
    assert.deepEqual((await ok(call("GET", base, other))).notes, []);
    assert.equal((await ok(call("GET", base, other))).revision, 0);
    assert.equal((await call("GET", base, glasses)).statusCode, 401);
    book.passages[1] = { ...second, title: "修改中的标题" };
    await save();
    assert.equal(
      (await ok(call("GET", "/api/guided/device", glasses))).passage.title,
      second.title,
    );
    await publish();
    assert.equal(
      (await call("POST", base + "/notes", glasses, note)).statusCode,
      409,
    );
    assert.equal(
      (await ok(call("GET", "/api/guided/device", glasses))).excerpt,
      null,
    );
    await ok(call("DELETE", base + "/devices", phone));
    assert.equal(
      (await call("GET", "/api/guided/device", glasses)).statusCode,
      401,
    );
    await ok(call("POST", "/api/admin/books/" + bookId + "/retire", editor));
    assert.equal((await call("GET", base, phone)).statusCode, 404);
  } finally {
    await app?.close();
    await pool.query("DELETE FROM content_versions WHERE item_id=$1", [bookId]);
    await pool.query("DELETE FROM content_items WHERE id=$1", [bookId]);
    for (const id of users) {
      await pool.query("DELETE FROM sessions WHERE user_id=$1", [id]);
      await pool.query("DELETE FROM auth_identities WHERE user_id=$1", [id]);
      await pool.query("DELETE FROM users WHERE id=$1", [id]);
    }
    await pool.end();
  }
});
