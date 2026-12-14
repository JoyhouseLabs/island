import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { createApplication } from "../dist/app.js";
import {
  buildArchive,
  inspectBytes,
  readDirectory,
} from "@island/pack-tools/archive";
import { migrateTestDatabase } from "../../../scripts/migrate-test-database.mjs";
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("explicit *_test database required");
const pool = new pg.Pool({ connectionString: databaseUrl });
const suffix = randomUUID().slice(0, 8),
  origin = "http://localhost:5178",
  consoleOrigin = "http://localhost:5179";
let app, http, admin, editor, alice, bob;
function req(who, method, path, payload, headers = {}) {
  return http.inject({
    method,
    url: "/api" + path,
    headers: {
      origin: who?.origin ?? origin,
      ...(who ? { cookie: who.cookie } : {}),
      ...headers,
    },
    payload,
  });
}
async function login(role) {
  const r = await req(null, "POST", "/auth/development", {
    name: `pack_${role}_${suffix}`,
  });
  assert.equal(r.statusCode, 201);
  return {
    origin: ["admin", "editor"].includes(role) ? consoleOrigin : origin,
    cookie: r.headers["set-cookie"].split(";")[0],
    id: r.json().id,
  };
}
before(async () => {
  await migrateTestDatabase(pool);
  process.env.LEARNING_ENABLED = "true";
  app = await createApplication({
    databaseUrl,
    origin,
    origins: [origin, consoleOrigin],
    adminOrigins: [consoleOrigin],
    adminSubjects: ["pack_admin_" + suffix],
    production: false,
    devAuth: true,
    host: "127.0.0.1",
    port: 0,
    websiteId: "",
    websiteSecret: "",
    h5Id: "",
    h5Secret: "",
    platformId: "",
  });
  http = app.getHttpAdapter().getInstance();
  admin = await login("admin");
  editor = await login("editor");
  alice = await login("alice");
  bob = await login("bob");
  await pool.query("UPDATE users SET role='editor' WHERE id=$1", [editor.id]);
});
after(async () => {
  await app?.close();
  await pool.end();
});
const name = "school-" + suffix;
const source = {
  publisher: name,
  author: "本地测试",
  license: "仅限测试",
  version: 1,
};
const exportFile = (who) =>
  req(who, "POST", "/admin/packs/lessons/cat-shape-lab/export", source);
function upload(bytes, user = admin) {
  const boundary = "test-" + randomUUID();
  return req(
    user,
    "POST",
    "/admin/packs/import",
    Buffer.concat([
      Buffer.from(
        "--" +
          boundary +
          '\r\nContent-Disposition: form-data; name="pack"; filename="test.islandpack"\r\nContent-Type: application/octet-stream\r\n\r\n',
      ),
      bytes,
      Buffer.from("\r\n--" + boundary + "--\r\n"),
    ]),
    { "content-type": "multipart/form-data; boundary=" + boundary },
  );
}
const change = (who, id, action, revision, operation = randomUUID()) =>
  req(
    who,
    "POST",
    (who.origin === consoleOrigin ? "/admin" : "/learning") +
      "/packs/" +
      id +
      "/change",
    { action, revision, operation },
  );
const offers = async (who) =>
  (await req(who, "GET", "/learning/packs"))
    .json()
    .filter((o) => o.name.startsWith(name + "/"));
const catalog = async (who) =>
  (await req(who, "GET", "/learning/catalog")).json();
const start = (who, item) =>
  req(who, "POST", "/learning/lessons/" + item + "/start", {
    returnContext: {},
  });
const ok = (r) => {
  assert.equal(r.statusCode, 201, r.body);
  return r.json();
};
test("console source, upload limits, multiple scenes and immutable import", async () => {
  assert.equal((await exportFile(editor)).statusCode, 403);
  assert.equal(
    (await req(admin, "GET", "/admin/packs", undefined, { origin })).statusCode,
    403,
  );
  const file = await exportFile(admin);
  assert.equal(file.statusCode, 201);
  const bytes = file.rawPayload;
  const { pack } = await inspectBytes(bytes);
  assert.equal(pack.manifest.id, name + "/cat-shape-lab");
  assert.equal((await upload(bytes, editor)).statusCode, 403);
  assert.equal((await upload(bytes.subarray(0, -2))).statusCode, 400);
  assert.equal(
    (await upload(Buffer.alloc(8 * 1024 * 1024 + 1))).statusCode,
    400,
  );

  const [one, two] = await Promise.all([upload(bytes), upload(bytes)]);
  const { id } = ok(one);
  assert.equal(ok(two).id, id);
  assert.notEqual(ok(two).duplicate, ok(one).duplicate);
  assert.deepEqual(await offers(alice), []);
  assert.equal(
    (await req(editor, "GET", "/admin/packs/" + id + "/archive")).statusCode,
    403,
  );
  assert.deepEqual(
    (await req(admin, "GET", "/admin/packs/" + id + "/archive")).rawPayload,
    bytes,
  );
  const preview = await req(editor, "GET", "/admin/packs/" + id + "/preview");
  assert.equal(preview.statusCode, 200);
  assert.ok(!preview.body.includes("correctIndex"));
  assert.equal((await change(editor, id, "publish", 0)).statusCode, 403);
  pack.manifest.title = "冲突";
  assert.equal((await upload(buildArchive(pack))).statusCode, 409);
});
test("pin versions, guard legacy routes, retire or disable without losing learning evidence", async () => {
  const bytes = (await exportFile(admin)).rawPayload;
  const { id } = ok(await upload(bytes));
  const op = randomUUID();
  const publish = ok(await change(admin, id, "publish", 0, op));
  assert.deepEqual(ok(await change(admin, id, "publish", 0, op)), publish);
  assert.equal((await change(admin, id, "retire", 0)).statusCode, 409);
  assert.equal((await offers(alice))[0].lessonId, null);
  ok(await change(alice, id, "add", 0));
  const item = (await offers(alice))[0].lessonId;
  assert.notEqual(item, "cat-shape-lab");
  assert.equal((await start(bob, item)).statusCode, 404);
  assert.ok(!(await catalog(bob)).lessons.some((x) => x.lesson.id === item));
  const attempt = ok(await start(alice, item));
  assert.ok(!JSON.stringify(attempt).includes("correctIndex"));
  const url = "/learning/sessions/" + attempt.id;
  const submit = () =>
    req(alice, "PUT", url + "/steps/observe", {
      response: true,
      revision: attempt.revision,
      complete: true,
    });
  const { pack } = await inspectBytes(bytes);
  assert.equal(
    (
      await req(admin, "PUT", "/admin/lessons/" + item, {
        definition: { ...pack.lessons[0], id: item },
      })
    ).statusCode,
    409,
  );
  assert.equal(
    (
      await req(admin, "POST", "/admin/users/" + bob.id + "/installs", {
        itemId: item,
      })
    ).statusCode,
    409,
  );
  pack.manifest.version = "1.1.0";
  pack.lessons[0].title = "新版小猫";
  const next = ok(await upload(buildArchive(pack))).id;
  ok(await change(admin, next, "publish", 1));
  assert.equal((await offers(alice))[0].id, id);
  assert.equal((await offers(bob))[0].id, next);
  ok(await change(bob, next, "add", 0));
  assert.equal((await offers(bob))[0].lessonId, item);
  assert.equal(ok(await start(bob, item)).lesson.title, "新版小猫");
  assert.equal(
    (await catalog(alice)).lessons.find((x) => x.lesson.id === item).version,
    1,
  );
  const result = await submit();
  assert.equal(result.statusCode, 200, result.body);
  assert.equal((await req(bob, "GET", url)).statusCode, 404);
  ok(await change(alice, id, "remove", 1));
  assert.equal((await req(alice, "GET", url)).statusCode, 404);
  assert.equal((await start(alice, item)).statusCode, 404);
  assert.ok(!(await catalog(alice)).sessions.some((x) => x.id === attempt.id));
  ok(await change(alice, id, "add", 2));
  assert.deepEqual((await req(alice, "GET", url)).json().completedSteps, [
    "observe",
  ]);
  ok(await change(admin, next, "retire", 2));
  const late = await login("late");
  assert.deepEqual(await offers(late), []);
  assert.equal((await change(late, next, "add", 0)).statusCode, 404);
  assert.equal(ok(await start(bob, item)).version, 2);
  const retry = () =>
    req(alice, "PUT", url + "/steps/count", {
      response: 2,
      revision: result.json().revision,
      complete: true,
    });
  const [stop, write] = await Promise.all([
    change(admin, id, "disable", 3),
    retry(),
  ]);
  ok(stop);
  assert.ok([200, 404].includes(write.statusCode));
  assert.equal((await retry()).statusCode, 404);
  assert.equal((await req(alice, "GET", url)).statusCode, 404);
  assert.ok(!(await catalog(alice)).lessons.some((x) => x.lesson.id === item));
  assert.equal((await start(alice, item)).statusCode, 404);
  ok(await change(admin, id, "restore", 4));
  assert.equal(
    (await req(alice, "GET", url)).json().completedSteps.length,
    write.statusCode === 200 ? 2 : 1,
  );
  ok(await change(admin, id, "publish", 5));
  assert.equal((await offers(late))[0].id, id);
  assert.equal((await offers(bob))[0].id, next);
});

test("two packs with the same local lesson id have independent sessions and a pinned guide hint", async () => {
  const { pack } = await inspectBytes((await exportFile(admin)).rawPayload);
  pack.manifest.id = name + "/second";
  pack.manifest.hints = [
    { lesson: pack.lessons[0].id, fallback: "看看耳朵的形状。" },
  ];
  const { id } = ok(await upload(buildArchive(pack)));
  ok(await change(admin, id, "publish", 0));
  const operation = randomUUID();
  const add = ok(await change(alice, id, "add", 0, operation));
  assert.deepEqual(ok(await change(alice, id, "add", 0, operation)), add);
  const pair = await offers(alice);
  const original = pair.find((r) => r.id !== id),
    second = pair.find((r) => r.id === id);
  assert.notEqual(original.lessonId, second.lessonId);
  const session = ok(await start(alice, second.lessonId));
  assert.equal(session.guideHint, "看看耳朵的形状。");
  assert.equal(session.fromPack, true);
  assert.deepEqual(session.completedSteps, []);
  assert.equal(
    (await catalog(alice)).sessions.filter((s) => s.fromPack).length,
    2,
  );
  assert.equal(
    (await change(alice, id, "remove", 1, operation)).statusCode,
    409,
  );
});

test("flat map membership, prerequisite and return are pinned to the learner and release", async () => {
  const pack = await readDirectory(
    new URL("../../../open/examples/forest-study/", import.meta.url).pathname,
  );
  pack.manifest.id = name + "/forest";
  const invalid = structuredClone(pack);
  invalid.scenes[0].props.push({ kind: "pond", x: 0, z: 12, scale: 1 });
  const rejected = await upload(buildArchive(invalid));
  assert.equal(rejected.statusCode, 400, rejected.body);
  assert.match(rejected.body, /trail.*出生点/);
  const { id } = ok(await upload(buildArchive(pack)));
  ok(await change(admin, id, "publish", 0));
  const user = await login("hiker");
  const offer = async () => (await offers(user)).find((o) => o.id === id);
  assert.equal((await offer()).mapEntry, null);
  ok(await change(user, id, "add", 0));
  const { mapEntry, lessonIds, lessonId } = await offer();
  assert.equal(lessonId, null);
  assert.equal(lessonIds.length, 2);
  const place = (key, who = user) =>
    req(who, "GET", "/learning/packs/" + id + "/places/" + key);
  assert.equal((await place(mapEntry, bob)).statusCode, 404);
  const trail = (await place(mapEntry)).json();
  assert.equal(trail.config.name, "叶子小径");
  assert.equal(trail.homeGate, true);
  assert.equal(trail.lessons[0].hint, pack.manifest.hints[0].fallback);
  assert.ok(!JSON.stringify(trail).includes("correctIndex"));
  const pondId = trail.exits[0].id;
  const pond = (await place(pondId)).json();
  assert.equal(pond.homeGate, false);
  assert.equal(pond.exits[0].id, mapEntry);
  assert.equal(pond.lessons[0].locked, true);
  assert.equal(pond.lessons[0].prerequisite, trail.lessons[0].title);
  const open = (item, key) =>
    req(user, "POST", "/learning/lessons/" + item + "/start", {
      returnContext: {},
      packOrigin: { releaseId: id, placeId: key },
    });
  const item = trail.lessons[0].id;
  assert.equal((await open(item, pondId)).statusCode, 404);
  assert.equal((await open(pond.lessons[0].id, pondId)).statusCode, 409);
  let session = ok(await open(item, mapEntry));
  const url = "/learning/sessions/" + session.id;
  for (const [key, response] of [
    ["look", true],
    ["compare", 1],
  ]) {
    const result = await req(user, "PUT", url + "/steps/" + key, {
      response,
      revision: session.revision,
      complete: true,
    });
    assert.equal(result.statusCode, 200, result.body);
    session = result.json();
  }
  assert.equal(session.status, "completed");
  assert.deepEqual(ok(await start(user, item)).packReturn, {
    releaseId: id,
    placeId: mapEntry,
    name: trail.config.name,
  });
  assert.equal((await place(pondId)).json().lessons[0].locked, false);
  const last = ok(await open(pond.lessons[0].id, pondId));
  assert.equal(last.packReturn.placeId, pondId);
  const claim = () => req(user, "POST", "/learning/packs/" + id + "/claim", {});
  assert.equal((await claim()).statusCode, 404);
  const counts = Object.fromEntries(
    Array.from({ length: 200 }, (_, i) => ["old" + i, 1]),
  );
  await pool.query(
    "INSERT INTO growth_journals(user_id,counts,stars) VALUES($1,$2,9)",
    [user.id, counts],
  );
  const finish = () =>
    req(user, "PUT", "/learning/sessions/" + last.id + "/steps/fold", {
      response: true,
      complete: true,
      revision: last.revision,
    });
  const both = await Promise.all([finish(), finish()]);
  for (const r of both) assert.equal(r.json().status, "completed", r.body);
  assert.equal((await offer()).completion, "pending");
  assert.equal(ok(await claim()).granted, false);
  await pool.query(
    "UPDATE growth_journals SET counts=counts-'old0' WHERE user_id=$1",
    [user.id],
  );
  for (const r of await Promise.all([claim(), claim()]))
    assert.equal(ok(r).granted, true);
  assert.equal((await offer()).completion, "granted");
  const growth = (
    await pool.query("SELECT * FROM growth_journals WHERE user_id=$1", [
      user.id,
    ])
  ).rows[0];
  assert.equal(growth.stars, 9);
  assert.equal(growth.done["badge-map"], true);
  assert.equal(growth.counts["study.pack"], 1);
  assert.equal(
    growth.deeds.filter((d) => d.rewards?.includes("badge-map")).length,
    1,
  );
  const other = structuredClone(pack);
  other.manifest.id = name + "/forest-copy";
  const copy = ok(await upload(buildArchive(other))).id;
  ok(await change(admin, copy, "publish", 0));
  ok(await change(user, copy, "add", 0));
  const duplicate = (await offers(user)).find((o) => o.id === copy);
  assert.notEqual(duplicate.mapEntry, mapEntry);
  assert.ok(!duplicate.lessonIds.some((i) => lessonIds.includes(i)));
  assert.equal((await place(duplicate.mapEntry)).statusCode, 404);
  assert.equal(
    (
      await req(
        user,
        "GET",
        "/learning/packs/" + copy + "/places/" + duplicate.mapEntry,
      )
    ).json().lessons[0].completed,
    false,
  );
  ok(await change(user, id, "remove", 1));
  assert.equal((await place(mapEntry)).statusCode, 404);
  ok(await change(user, id, "add", 2));
  ok(await change(admin, id, "retire", 1));
  assert.equal((await place(mapEntry)).json().lessons[0].completed, true);
  ok(await change(admin, id, "disable", 2));
  assert.equal((await place(pondId)).statusCode, 404);
  assert.equal((await req(user, "GET", url)).statusCode, 404);
  assert.deepEqual((await offer()).lessonIds, []);
});

test("spatial courses restore trusted anchors across floors and scenes; old clients cannot misread a floor", async () => {
  const pack = await readDirectory(
    new URL("../../../open/examples/geometry-kingdom/", import.meta.url)
      .pathname,
  );
  pack.manifest.id = name + "/geometry";
  const id = ok(await upload(buildArchive(pack))).id;
  ok(await change(admin, id, "publish", 0));
  const student = await login("geom");
  ok(await change(student, id, "add", 0));
  const offer = async () => (await offers(student)).find((o) => o.id === id);
  const { mapEntry } = await offer();
  const url = "/learning/packs/" + id + "/places/";
  assert.equal((await req(student, "GET", url + mapEntry)).statusCode, 409);
  const get = async (place) =>
    (await req(student, "GET", url + place + "?surfaces=1")).json();
  const castle = await get(mapEntry);
  const lab = await get(castle.exits[0].id);
  assert.equal(lab.exits[0].id, mapEntry);
  const [shadow, solids, view] = castle.lessons;
  assert.equal(lab.lessons[0].id, solids.id);
  const enter = (item, anchorId, placeId = mapEntry) =>
    req(student, "POST", "/learning/lessons/" + item.id + "/start", {
      returnContext: {},
      packOrigin: { releaseId: id, placeId, anchorId },
    });
  assert.equal((await start(student, shadow.id)).statusCode, 409);
  assert.equal((await enter(shadow, "above")).statusCode, 404);
  assert.equal((await enter(shadow, undefined)).statusCode, 404);
  assert.equal((await enter(solids, "above")).statusCode, 409);
  const complete = async (s, key, response) => {
    const r = await req(
      student,
      "PUT",
      "/learning/sessions/" + s.id + "/steps/" + key,
      { response, complete: true, revision: s.revision },
    );
    assert.equal(r.statusCode, 200, r.body);
    return r.json();
  };
  const lower = ok(await enter(shadow, "below"));
  assert.equal((await complete(lower, "look", 0)).packReturn.anchorId, "below");
  const top = ok(await enter(solids, "above"));
  assert.equal(top.packReturn.anchorId, "above");
  const same = ok(await enter(solids, "desk", lab.config.id));
  assert.equal(same.id, top.id);
  assert.equal(same.packReturn.placeId, lab.config.id);
  assert.equal(same.packReturn.anchorId, "desk");
  await complete(same, "turn", {
    type: "geometry",
    solid: "cone",
    height: 2,
    size: 1.3,
    observed: ["triangular-pyramid", "square-pyramid", "cylinder", "cone"],
    note: "圆锥和圆柱都有圆形底面。",
  });
  assert.equal((await offer()).completion, null);
  const loft = ok(await enter(view, "terrace"));
  assert.equal(
    (await complete(loft, "draw", true)).packReturn.anchorId,
    "terrace",
  );
  assert.equal((await offer()).completion, "granted");
});

test("compose from revision-locked drafts, compare versions, discard only unused pending archives", async () => {
  const pack = await readDirectory(
    new URL("../../../open/examples/forest-study/", import.meta.url).pathname,
  );
  const scene = { ...pack.scenes[0], id: "room-" + suffix };
  const input = () =>
    req(admin, "PUT", "/admin/places/" + scene.id, { definition: scene });
  const created = await input();
  assert.equal(created.statusCode, 200, created.body);
  const list = async (kind) =>
    (await req(admin, "GET", "/admin/" + kind)).json();
  const course = (await list("lessons")).find((c) => c.id === "cat-shape-lab");
  const room = async () =>
    (await list("places")).find((p) => p.id === scene.id);
  const ref = ({ id, revision }) => ({ id, revision });
  const manifest = {
    ...pack.manifest,
    id: name + "/composed",
    lessons: [course.id],
    hints: [],
    map: {
      entry: scene.id,
      scenes: [{ id: scene.id, lessons: [course.id], exits: ["island"] }],
    },
  };
  const plan = {
    manifest,
    prerequisites: [],
    sources: [ref(course), ref(await room())],
    rightsConfirmed: false,
  };
  const compose = (who = admin) =>
    req(who, "POST", "/admin/packs/compose", plan);
  assert.equal((await compose()).statusCode, 400);
  plan.rightsConfirmed = true;
  assert.equal((await compose(editor)).statusCode, 403);
  const first = ok(await compose()).id;
  const original = await req(
    admin,
    "GET",
    "/admin/packs/" + first + "/archive",
  );
  const { pack: exported } = await inspectBytes(original.rawPayload);
  assert.equal(exported.scenes[0].id, scene.id);
  assert.equal(exported.lessons[0].id, course.id);
  assert.ok(!JSON.stringify(exported).includes("updated_at"));
  scene.name = "林中小屋";
  await input();
  manifest.version = "1.1.0";
  assert.equal((await compose()).statusCode, 409);
  plan.sources = [ref(course), ref(await room())];
  const second = ok(await compose()).id;
  const diff = (
    await req(editor, "GET", "/admin/packs/" + second + "/compare/" + first)
  ).json();
  assert.deepEqual(diff.changed, [
    "manifest.json",
    "scenes/" + scene.id + ".json",
  ]);
  const discard = randomUUID();
  ok(await change(admin, first, "discard", 0, discard));
  ok(await change(admin, first, "discard", 0, discard));
  assert.equal(
    (await req(admin, "GET", "/admin/packs/" + first + "/archive")).statusCode,
    404,
  );
  assert.equal((await change(admin, first, "publish", 1)).statusCode, 404);
  ok(await change(admin, second, "publish", 1));
  assert.equal((await change(admin, second, "discard", 2)).statusCode, 409);
  assert.equal(ok(await upload(original.rawPayload)).id, first);
  const row = (await req(admin, "GET", "/admin/packs"))
    .json()
    .find((r) => r.id === first);
  assert.equal(row.references, 0);
  assert.equal(row.bytes, original.rawPayload.length);
});

test("a simulated storage failure rolls back bytes and metadata, concurrent publishers serialize, corrupt releases fail closed", async () => {
  const { Database } = await import("../dist/core/database.js");
  const { PackService } = await import("../dist/content/packs/service.js");
  const service = app.get(PackService),
    db = app.get(Database);
  const failing = new PackService({
    transaction: (run) =>
      db.transaction((c) =>
        run({
          query: async (sql, args) => {
            if (sql.includes("INSERT INTO pack_events"))
              throw Object.assign(Error("simulated disk full"), {
                code: "53100",
              });
            return c.query(sql, args);
          },
        }),
      ),
  });
  const pack = await readDirectory(
    new URL("../../../open/examples/forest-study/", import.meta.url).pathname,
  );
  pack.manifest.id = name + "/disk";
  const bytes = buildArchive(pack);
  await assert.rejects(failing.import(admin.id, bytes), { code: "53100" });
  assert.equal(
    (
      await pool.query("SELECT id FROM course_packs WHERE name=$1", [
        pack.manifest.id,
      ])
    ).rowCount,
    0,
  );
  const first = ok(await upload(bytes)).id;
  pack.manifest.version = "2.0.0";
  const second = ok(await upload(buildArchive(pack))).id;
  const statuses = await Promise.all([
    change(admin, first, "publish", 0),
    change(admin, second, "publish", 0),
  ]);
  assert.deepEqual(statuses.map((r) => r.statusCode).sort(), [201, 409]);
  const pending = [first, second][
    statuses.findIndex((r) => r.statusCode === 409)
  ];
  const fresh = (await service.read(pending)).bytes;
  try {
    await pool.query("UPDATE pack_releases SET archive=$2 WHERE id=$1", [
      pending,
      fresh.subarray(0, -3),
    ]);
    assert.equal((await change(admin, pending, "publish", 1)).statusCode, 400);
    assert.equal(
      (
        await pool.query(
          "SELECT 1 FROM pack_release_lessons WHERE release_id=$1",
          [pending],
        )
      ).rowCount,
      0,
    );
  } finally {
    await pool.query("UPDATE pack_releases SET archive=$2 WHERE id=$1", [
      pending,
      fresh,
    ]);
  }
});

test("independent signed hubs, publisher review, reports, offline access and revoked version protection", async (t) => {
  const { initialize, createHub } = await import("../../hub/server.mjs");
  const { mkdtemp, readFile, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const dir = await mkdtemp(join(tmpdir(), "island-hubs-"));
  const previous = process.env.ISLAND_CONTENT_SOURCES;
  const servers = [];
  t.after(async () => {
    if (previous === undefined) delete process.env.ISLAND_CONTENT_SOURCES;
    else process.env.ISLAND_CONTENT_SOURCES = previous;
    for (const server of servers)
      if (server.listening)
        await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const bytes = (await exportFile(admin)).rawPayload;
  const { hash } = await inspectBytes(bytes);
  async function hub(id) {
    const folder = join(dir, id);
    initialize(folder, id, name);
    const cfg = JSON.parse(await readFile(join(folder, "credentials.json")));
    const [source] = JSON.parse(await readFile(join(folder, "site.json")));
    const server = createHub(folder);
    servers.push(server);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    source.url = "http://127.0.0.1:" + server.address().port;
    const post = (path, token, body) =>
      fetch(source.url + "/v1/" + path, {
        method: "POST",
        body,
        headers: {
          authorization: "Bearer " + token,
          "x-release-note": "first",
          "x-rights-confirmed": "true",
        },
      });
    const author = cfg.publishers[name];
    const review = (state) =>
      post(
        "review",
        cfg.reviewer,
        JSON.stringify({ hash, state, reason: "checked" }),
      );
    assert.equal((await post("submit", cfg.reviewer, bytes)).status, 403);
    assert.equal((await post("submit", author, bytes)).status, 201);
    assert.equal((await post("submit", author, bytes)).status, 409);
    assert.equal(
      (
        await post(
          "review",
          author,
          JSON.stringify({ hash, state: "published", reason: "bad" }),
        )
      ).status,
      403,
    );
    const publicList = async () =>
      JSON.parse(
        (await (await fetch(source.url + "/v1/catalog")).json()).payload,
      ).entries;
    assert.deepEqual(await publicList(), []);
    assert.equal((await review("published")).status, 200);
    assert.equal((await publicList())[0].hash, hash);
    assert.equal((await fetch(source.url + "/v1/packs/" + hash)).status, 404);
    assert.equal(
      (
        await post(
          "report",
          author,
          JSON.stringify({ hash, reason: "example" }),
        )
      ).status,
      200,
    );
    return { source, review, server };
  }
  const a = await hub("first-" + suffix),
    b = await hub("second-" + suffix);
  const set = (...entries) =>
    (process.env.ISLAND_CONTENT_SOURCES = JSON.stringify(entries));
  const path = "/admin/packs/market/";
  const refresh = (h) => req(admin, "POST", path + h.source.id + "/refresh");
  const acquire = (h, user = admin) =>
    req(user, "POST", path + h.source.id + "/acquire/" + hash);
  set({ ...a.source, keys: b.source.keys });
  assert.equal((await refresh(a)).statusCode, 409);
  set({ ...a.source, publishers: ["unrelated"] });
  assert.equal((await acquire(a)).statusCode, 409);
  set(a.source, b.source);
  assert.equal((await acquire(a, editor)).statusCode, 403);
  const listing = ok(await refresh(a));
  assert.equal(listing[0].entries[0].hash, hash);
  assert.ok(!JSON.stringify(listing).includes(a.source.token));
  const first = ok(await acquire(a)),
    second = ok(await acquire(b));
  assert.equal(ok(await acquire(a)).duplicate, true);
  assert.notEqual(first.id, second.id);
  assert.notEqual(first.id, ok(await upload(bytes)).id);
  assert.equal(
    (await offers(bob)).some((x) => x.id === first.id),
    false,
  );
  ok(await change(admin, first.id, "publish", 0));
  ok(await change(bob, first.id, "add", 0));
  const item = (await offers(bob)).find((x) => x.id === first.id).lessonId;
  const snapshot = async () =>
    await (await fetch(b.source.url + "/v1/snapshot")).text();
  const sendSnapshot = (bytes) =>
    req(
      admin,
      "POST",
      path + b.source.id + "/snapshot",
      Buffer.from(
        '--abc123\r\nContent-Disposition: form-data; name="snapshot"; filename="snapshot.json"\r\nContent-Type: application/json\r\n\r\n' +
          bytes +
          "\r\n--abc123--\r\n",
      ),
      { "content-type": "multipart/form-data; boundary=abc123" },
    );
  const old = await snapshot();
  assert.equal(
    (await sendSnapshot(old.replace("first", "fake!"))).statusCode,
    409,
  );
  assert.equal((await b.review("revoked")).status, 200);
  const restored = ok(await sendSnapshot(await snapshot()));
  assert.ok(restored[1].offline);
  assert.equal(restored[1].entries[0].state, "revoked");
  assert.equal((await sendSnapshot(old)).statusCode, 409);
  ok(await refresh(b));
  assert.equal((await acquire(b)).statusCode, 409);
  assert.equal((await change(admin, second.id, "publish", 0)).statusCode, 409);
  await new Promise((resolve) => a.server.close(resolve));
  assert.equal((await refresh(a)).statusCode, 502);
  assert.equal(
    (await req(admin, "GET", "/admin/packs/market")).json()[0].entries[0].hash,
    hash,
  );
  assert.ok(ok(await start(bob, item)).id);
});

test("visual editor protects originals; reviewed activity gates new starts but preserves evidence", async (t) => {
  const prior = process.env.ISLAND_ACTIVITY_PLUGINS;
  t.after(() => {
    if (prior === undefined) delete process.env.ISLAND_ACTIVITY_PLUGINS;
    else process.env.ISLAND_ACTIVITY_PLUGINS = prior;
  });
  delete process.env.ISLAND_ACTIVITY_PLUGINS;
  const pack = await readDirectory(
    new URL("../../../open/examples/forest-study/", import.meta.url).pathname,
  );
  pack.manifest.id = name + "/editor";
  const id = ok(await upload(buildArchive(pack))).id;
  const path = "/admin/packs/" + id + "/design";
  assert.equal((await req(editor, "GET", path)).statusCode, 403);
  const save = () => req(admin, "POST", path, { pack, rightsConfirmed: true });
  assert.equal((await save()).statusCode, 409);
  pack.manifest.version = "1.0.1";
  pack.scenes[0].name = "观察松果";
  const result = ok(await save());
  assert.notEqual(result.id, id);
  assert.equal(
    (await req(admin, "GET", path)).json().manifest.version,
    "1.0.0",
  );
  pack.manifest.version = "1.0.2";
  pack.scenes[0].props.push({ kind: "tree", x: 0, z: 12, scale: 1 });
  assert.equal((await save()).statusCode, 400);

  const lab = await readDirectory(
    new URL("../../../open/examples/balance-lab/", import.meta.url).pathname,
  );
  lab.manifest.id = name + "/lever";
  const bytes = buildArchive(lab);
  assert.deepEqual(ok(await upload(bytes)).missing, ["balance-lab@1"]);
  process.env.ISLAND_ACTIVITY_PLUGINS = "balance-lab@1";
  const lessonId = ok(await upload(bytes)).id;
  ok(await change(admin, lessonId, "publish", 0));
  const student = await login("lever");
  ok(await change(student, lessonId, "add", 0));
  const item = (await offers(student)).find((o) => o.id === lessonId).lessonId;
  const attempt = ok(await start(student, item));
  const session = "/learning/sessions/" + attempt.id;
  const submit = (response) =>
    req(student, "PUT", session + "/steps/first", {
      revision: attempt.revision,
      complete: true,
      response,
    });
  assert.equal(
    (await submit({ type: "balance", mass: 1, arm: 1, correct: true }))
      .statusCode,
    400,
  );
  assert.equal(
    (await submit({ type: "balance", mass: 1, arm: 1 })).statusCode,
    422,
  );
  assert.equal(
    (await submit({ type: "balance", mass: 2, arm: 3 })).statusCode,
    200,
  );
  delete process.env.ISLAND_ACTIVITY_PLUGINS;
  assert.equal((await req(student, "GET", session)).statusCode, 200);
  assert.equal((await change(alice, lessonId, "add", 0)).statusCode, 409);
});

test("standalone world creation requires an admin, rights, and a valid map, and never publishes", async () => {
  const path = "/admin/packs/design";
  const pack = await readDirectory(
    new URL("../../../open/examples/geometry-kingdom/", import.meta.url)
      .pathname,
  );
  pack.manifest.id = name + "/new-world";
  const data = { pack, rightsConfirmed: true };
  assert.equal((await req(editor, "POST", path, data)).statusCode, 403);
  assert.equal((await req(admin, "POST", path, { pack })).statusCode, 400);
  const result = ok(await req(admin, "POST", path, data));
  assert.ok(result.accepted);
  assert.equal(
    (await offers(bob)).some((o) => o.id === result.id),
    false,
  );
  assert.equal(ok(await req(admin, "POST", path, data)).duplicate, true);
  pack.manifest.version = "1.0.1";
  pack.manifest.map.scenes[0].exits = ["island"];
  assert.equal((await req(admin, "POST", path, data)).statusCode, 400);
});

test("map wishes are admin-only and off without explicit model activation", async () => {
  const before = (await req(admin, "GET", "/admin/packs")).json().length;
  assert.equal((await req(editor, "GET", "/admin/packs/wish")).statusCode, 403);
  const ask = (who) =>
    req(who, "POST", "/admin/packs/wish", { wish: "观察倒影", spatial: false });
  assert.equal((await ask(editor)).statusCode, 403);
  assert.equal((await ask(admin)).statusCode, 503);
  assert.equal((await req(admin, "GET", "/admin/packs")).json().length, before);
});

test("staged production distribution blocks new versions and additions, preserves existing bindings", async (t) => {
  const old = { ...process.env };
  t.after(() => {
    for (const k of ["ISLAND_PACK_ROLLOUT", "ISLAND_PACK_IMPORT_ENABLED"]) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
  });
  const course = async (sample) => {
    const pack = await readDirectory(
      new URL("../../../open/examples/" + sample + "/", import.meta.url)
        .pathname,
    );
    pack.manifest.id = name + "/pilot-" + sample;
    return buildArchive(pack);
  };
  const bytes = await course("geometry-kingdom");
  process.env.ISLAND_PACK_IMPORT_ENABLED = "false";
  assert.equal((await upload(bytes)).statusCode, 403);
  process.env.ISLAND_PACK_IMPORT_ENABLED = "true";
  process.env.ISLAND_PACK_ROLLOUT = "flat";
  const id = ok(await upload(bytes)).id;
  assert.equal((await change(admin, id, "publish", 0)).statusCode, 403);
  assert.ok(
    (await req(admin, "GET", "/admin/packs")).json().find((x) => x.id === id)
      .publishBlocked,
  );
  const flat = ok(await upload(await course("forest-study"))).id;
  process.env.ISLAND_PACK_IMPORT_ENABLED = "false";
  ok(await change(admin, flat, "publish", 0));
  ok(await change(alice, flat, "add", 0));
  process.env.ISLAND_PACK_ROLLOUT = "all";
  ok(await change(admin, id, "publish", 0));
  process.env.ISLAND_PACK_ROLLOUT = "flat";
  assert.equal((await change(bob, id, "add", 0)).statusCode, 403);
  assert.equal(
    (await offers(bob)).some((x) => x.id === id),
    false,
  );
  process.env.ISLAND_PACK_ROLLOUT = "review";
  assert.equal((await change(bob, flat, "add", 0)).statusCode, 403);
  assert.ok((await offers(alice)).find((x) => x.id === flat).added);
  ok(await change(alice, flat, "remove", 1));
  ok(await change(alice, flat, "add", 2));
});
