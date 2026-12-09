import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { createApplication } from "../dist/app.js";
import { migrateTestDatabase } from "../../../scripts/migrate-test-database.mjs";
// Who may use the console: an admin for everything, a content editor for
// content and its drafts, nobody else. The learner's side only ever sees what
// an admin published.
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("explicit *_test database required");
const pool = new pg.Pool({ connectionString: databaseUrl });
const origin = "http://localhost:5178",
  adminOrigin = "http://localhost:5179";
const suffix = randomUUID().slice(0, 8),
  lessonId = `role-${suffix}`,
  themeId = `role-${suffix}`;
let app, http, learner, plain, editor, admin, lesson;
const request = (method, path, payload, cookie = learner.cookie, from = origin) =>
  http.inject({
    method,
    url: `/api${path}`,
    headers: { origin: from, ...(cookie ? { cookie } : {}) },
    ...(payload === undefined ? {} : { payload }),
  });
// A development account is listed under the name the server gives it
// (`旅人 · <subject>`), which is what the grant script looks people up by.
async function login(subject) {
  const r = await request("POST", "/auth/development", { name: subject }, "");
  assert.equal(r.statusCode, 201);
  const user = r.json();
  assert.equal(user.provider, "development");
  return { cookie: r.headers["set-cookie"].split(";")[0], id: user.id, name: user.name };
}
const asEditor = (method, path, payload, from = adminOrigin) =>
  request(method, path, payload, editor.cookie, from);
const asAdmin = (method, path, payload) =>
  request(method, path, payload, admin.cookie, adminOrigin);
const grant = (...args) =>
  spawnSync(process.execPath, ["--env-file-if-exists=.env", fileURLToPath(new URL("../../../scripts/grant-editor.mjs", import.meta.url)), ...args], {
    env: { ...process.env, DATABASE_URL: databaseUrl },
    encoding: "utf8",
  });
const roleOf = async (name) =>
  (await pool.query("SELECT role FROM users WHERE id=$1", [name])).rows[0].role;
before(async () => {
  await migrateTestDatabase(pool);
  process.env.LEARNING_ENABLED = "true";
  process.env.STUDY_ENABLED = "true";
  app = await createApplication({
    databaseUrl,
    origin,
    origins: [origin, adminOrigin],
    adminOrigins: [adminOrigin],
    adminSubjects: [`role_admin_${suffix}`],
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
  learner = await login(`role_learner_${suffix}`);
  plain = await login(`role_plain_${suffix}`);
  editor = await login(`role_editor_${suffix}`);
  admin = await login(`role_admin_${suffix}`);
  lesson = {
    ...(await pool.query(
      "SELECT definition FROM content_versions WHERE item_id='cat-shape-lab' AND version=1",
    )).rows[0].definition,
    id: lessonId,
  };
});
after(async () => {
  await app?.close();
  await pool.end();
});

test("the grant script makes a content editor, and takes it back again", async () => {
  const first = grant(editor.name);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /已授予内容编辑/);
  assert.equal(await roleOf(editor.id), "editor");
  const audit = await pool.query(
    "SELECT action FROM admin_audit WHERE subject=$1 ORDER BY id",
    [editor.id],
  );
  assert.deepEqual(audit.rows.map((r) => r.action), ["grant-editor"]);
  // Saying it again changes nothing, and an admin is left an admin.
  assert.match(grant(editor.name).stdout, /已经是内容编辑/);
  assert.match(grant(admin.name).stdout, /管理员/);
  assert.equal(await roleOf(admin.id), "admin");
  // An unknown name is an error, as is saying nothing.
  assert.notEqual(grant("nobody-here-xyz").status, 0);
  assert.equal(grant().status, 1);
});

test("a content editor edits content and drafts from the console, and nothing more", async () => {
  assert.equal((await asEditor("GET", "/admin/lessons")).statusCode, 200);
  assert.equal((await asEditor("GET", "/admin/overview")).statusCode, 200);
  // The asset list feeds the editors' pickers; uploading stays with admins.
  assert.equal((await asEditor("GET", "/admin/assets")).statusCode, 200);
  assert.equal(
    (await asEditor("PUT", `/admin/lessons/${lessonId}`, { definition: lesson })).statusCode,
    200,
  );
  assert.equal(
    (await asEditor("PUT", `/admin/study/${themeId}`, {
      draft: {
        id: themeId,
        title: "算一算 · 试一试",
        kind: "arithmetic",
        level: "easy",
        species: [],
        questions: [],
      },
    })).statusCode,
    200,
  );
  assert.equal((await asEditor("GET", "/admin/study")).statusCode, 200);
  for (const [method, path, payload] of [
    ["POST", `/admin/lessons/${lessonId}/publish`, undefined],
    ["POST", `/admin/lessons/${lessonId}/retire`, undefined],
    ["POST", `/admin/study/${themeId}/publish`, undefined],
    ["POST", `/admin/study/${themeId}/retire`, undefined],
    ["POST", `/admin/study/${themeId}/generate`, { brief: "两道加法", count: 2 }],
    ["POST", "/admin/assets", undefined],
    ["DELETE", "/admin/assets/00000000-0000-4000-8000-000000000000", undefined],
    ["GET", "/admin/users?q=a", undefined],
    ["GET", `/admin/users/${learner.id}/installs`, undefined],
    ["POST", `/admin/users/${learner.id}/installs`, { itemId: lessonId }],
  ]) {
    const refused = await asEditor(method, path, payload);
    assert.equal(refused.statusCode, 403, `${method} ${path}`);
    assert.equal(refused.json().error.code, "FORBIDDEN", `${method} ${path}`);
  }
  // Console requests only count from the console's own origin.
  const fromGame = await asEditor("GET", "/admin/lessons", undefined, origin);
  assert.equal(fromGame.statusCode, 403);
  assert.equal(fromGame.json().error.code, "ADMIN_ORIGIN");
  // Nothing the editor wrote is live.
  assert.equal(
    (await pool.query("SELECT latest_version FROM content_items WHERE id=$1", [lessonId])).rows[0]
      .latest_version,
    0,
  );
});

test("an account without a console role stays out of the console", async () => {
  for (const [method, path, payload] of [
    ["GET", "/admin/lessons", undefined],
    ["PUT", `/admin/lessons/${lessonId}`, { definition: lesson }],
    ["GET", "/admin/study", undefined],
    ["GET", "/admin/assets", undefined],
    ["GET", "/admin/users?q=a", undefined],
  ]) {
    const refused = await request(method, path, payload, plain.cookie, adminOrigin);
    assert.equal(refused.statusCode, 403, `${method} ${path}`);
    assert.equal(refused.json().error.code, "FORBIDDEN", `${method} ${path}`);
  }
});

test("a visitor has no place in the console, whatever is written next to its name", async () => {
  const guestName = `客人${suffix.slice(0, 6)}`;
  const entered = await request("POST", "/auth/guest", { name: guestName }, "");
  assert.equal(entered.statusCode, 201);
  const session = entered.headers["set-cookie"]
    .map((c) => c.split(";")[0])
    .find((c) => c.startsWith("island_session="));
  // The script will not make a visitor an editor in the first place.
  assert.notEqual(grant(guestName).status, 0);
  const guest = (await pool.query("SELECT id, role FROM users WHERE name=$1", [guestName])).rows[0];
  assert.equal(guest.role, "user");
  // And were a role written by hand, the console still would not let one in.
  await pool.query("UPDATE users SET role='editor' WHERE id=$1", [guest.id]);
  const refused = await request("GET", "/admin/lessons", undefined, session, adminOrigin);
  assert.equal(refused.statusCode, 403);
  assert.equal(refused.json().error.code, "FORBIDDEN");
  await pool.query("UPDATE users SET role='user' WHERE id=$1", [guest.id]);
});

test("what an editor wrote stays a draft until an admin publishes it", async () => {
  assert.equal(
    (await request("POST", `/learning/lessons/${lessonId}/start`, {
      returnContext: { worldId: null, scene: "island", position: null },
    })).statusCode,
    404,
  );
  assert.equal((await asAdmin("POST", `/admin/lessons/${lessonId}/publish`)).json().version, 1);
  const catalog = (await request("GET", "/learning/catalog")).json();
  assert.equal(catalog.lessons.find((l) => l.lesson.id === lessonId).version, 1);
  // Taking it down is the admin's as well.
  assert.equal((await asAdmin("POST", `/admin/lessons/${lessonId}/retire`)).statusCode, 201);
});

test("adult practice editors save private drafts; only revision-matched administrator releases reach players", async () => {
  const { adultPracticeSchema, renderPracticeStory, practiceSheetRows } = await import("@island/contracts");
  const feed = async () => (await request("GET", "/content/adult-practices", undefined, "")).json();
  const initial = await feed();
  for (const slug of ["order","garden","family","rain","music","bench"]) {
    assert.ok(adultPracticeSchema.parse(initial.find(item => item.id === "practice-"+slug)));
  }
  const order = initial.find(item=>item.id==="practice-order");
  assert.deepEqual(practiceSheetRows(order.sheets.gift).at(-1), ["扣除材料和工时后", "-14 枚"]);
  const id = "practice-test-"+suffix, path="/admin/adult-practices/"+id;
  const draft={...order,id,topic:"新主题",goals:["新意图"]};
  draft.sheets.saturday.bill.rate=5;
  assert.match(renderPracticeStory(draft).nodes.find(n=>n.id==="offer").text, /每小时 5 枚/);
  const write=(expectedRevision,definition=draft)=>({expectedRevision,definition});
  assert.equal((await asEditor("PUT",path,write(null),origin)).statusCode,403);
  assert.equal((await request("GET","/admin/adult-practices",undefined,"",adminOrigin)).statusCode,401);
  const saved=await asEditor("PUT",path,write(null));assert.equal(saved.statusCode,200);
  const rev=saved.json().revision;
  assert.ok(!(await feed()).some(x=>x.id===id));
  assert.equal((await asEditor("POST",path+"/publish",write(rev))).statusCode,403);
  const broken=structuredClone(draft);broken.story.nodes[0].choices[0].next="absent";
  assert.equal((await asAdmin("POST",path+"/publish",write(rev,broken))).statusCode,400);
  const revisions=await Promise.all([asAdmin("POST",path+"/publish",write(rev)), asAdmin("POST",path+"/publish",write(rev))]);
  assert.deepEqual(revisions.map(r=>r.statusCode).sort(), [201,409]);
  const v1=revisions.find(r=>r.statusCode===201).json();
  assert.equal(v1.latest_version,1);
  assert.deepEqual((await feed()).find(x=>x.id===id),draft);
  const changed={...draft,topic:"修改尚待发布"};
  const pending=(await asEditor("PUT",path,write(v1.revision,changed))).json();
  assert.equal((await feed()).find(x=>x.id===id).topic,"新主题");
  assert.equal((await asAdmin("POST",path+"/retire",write(v1.revision))).statusCode,409);
  assert.equal((await asEditor("POST",path+"/retire",write(pending.revision))).statusCode,403);
  assert.equal((await asAdmin("POST",path+"/retire",write(pending.revision))).statusCode,201);
  assert.ok(!(await feed()).some(x=>x.id===id));
});

test("the shared shelf reads published editions and keeps island installs private", async () => {
  const id = `book-${suffix}`;
  const path = `/admin/books/${id}`;
  const definition = {
    id, title: "共读检验", author: "岛屿", note: "",
    chapters: [{ id: "opening", title: "开篇", lines: ["第一版"] }],
  };
  const shelf = async (cookie = "") => {
    const reply = await request("GET", "/content/books", undefined, cookie);
    assert.equal(reply.statusCode, 200, reply.body);
    return reply.json().books;
  };
  const ready = await shelf();
  for (const bookId of ["qianziwen", "tangshi-siji", "shijing-caomu", "zhuangzi-yuyan", "mengxi-zaowu"])
    assert.ok(ready.some(book => book.id === bookId));
  assert.equal((await asEditor("PUT", path, { definition })).statusCode, 200);
  assert.equal((await asAdmin("POST", path + "/publish")).statusCode, 201);
  assert.equal((await asAdmin("POST", `/admin/users/${learner.id}/installs`, { itemId: id })).statusCode, 201);
  assert.ok(!(await shelf()).some(book => book.id === id));
  assert.ok((await shelf(learner.cookie)).some(book => book.id === id));
  const shared = { ...definition, title: "新版共读检验", sharedOnShelf: true };
  assert.equal((await asEditor("PUT", path, { definition: shared })).statusCode, 200);
  assert.equal((await asEditor("POST", path + "/publish")).statusCode, 403);
  assert.ok(!(await shelf()).some(book => book.id === id));
  assert.equal((await asAdmin("POST", path + "/publish")).statusCode, 201);
  const published = { ...definition, title: shared.title };
  assert.deepEqual((await shelf()).find(book => book.id === id), published);
  assert.deepEqual((await shelf(learner.cookie)).find(book => book.id === id), published);
  const notesPath = `/books/${id}/notes`;
  assert.equal((await request("GET", notesPath, undefined, "")).statusCode, 200);
  const note = await request("POST", notesPath, { page: 1, text: "第二版的笔记" });
  assert.equal(note.statusCode, 201, note.body);
  assert.equal(note.json().bookVersion, 2);
  assert.equal((await asAdmin("POST", path + "/retire")).statusCode, 201);
  assert.ok(!(await shelf()).some(book => book.id === id));
  assert.ok(!(await shelf(learner.cookie)).some(book => book.id === id));
  assert.equal((await request("GET", notesPath, undefined, "")).statusCode, 403);
  assert.equal((await pool.query("SELECT count(*) FROM book_notes WHERE book_id=$1", [id])).rows[0].count, "1");
});

test("revoking returns the account to the learner's side of the console", async () => {
  const back = grant("--revoke", editor.name);
  assert.equal(back.status, 0, back.stderr);
  assert.match(back.stdout, /已取消内容编辑/);
  assert.equal(await roleOf(editor.id), "user");
  assert.equal((await asEditor("GET", "/admin/lessons")).statusCode, 403);
  assert.match(grant("--revoke", admin.name).stderr, /管理员/);
  assert.equal(await roleOf(admin.id), "admin");
});
