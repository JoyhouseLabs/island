import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { migrateTestDatabase } from "../../../scripts/migrate-test-database.mjs";
import pg from "pg";
import { createApplication } from "../dist/app.js";
import { BUILDING_CAPABILITIES } from "../../../open/packages/contracts/dist/index.js";
import {
  doorOperations, readCells,
  cellKey,
  packCells,
  diffWorld,
  removalError,
} from "../../../open/packages/world-core/dist/index.js";
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("Explicit _test database required");
const pool = new pg.Pool({ connectionString: databaseUrl });
process.env.BUILDING_ENABLED = "true";
const origin = "http://localhost:5193";
let app, http, owner, other, userId;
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
const stone = {
  definitionId: "island:stone",
  definitionVersion: 1,
  rotation: 0,
};
let device = randomUUID();
async function setup() {
  const parent = ok(
    await req("POST", "/worlds", { name: "建造测试", seed: 20261017 }),
    201,
  );
  let w = ok(await req("POST", `/worlds/${parent.id}/scenes/library`, {}), 201);
  const lease = ok(
    await req("POST", `/worlds/${w.id}/lease`, { deviceId: device }),
    201,
  );
  const ops = w.snapshot.entities
    .filter(
      (e) =>
        e.x > 9 &&
        e.x < 33 &&
        e.z > -25 &&
        e.z < -1 &&
        !removalError(w.snapshot, e.id),
    )
    .map((e) => ({ op: "remove", id: e.id }));
  if (ops.length) w = ok(await save(w, ops, lease.token));
  return { parent, w, lease };
}
const save = (w, operations, leaseToken, key = randomUUID(), caps = true) =>
  req("PUT", `/worlds/${w.id}`, {
    baseRevision: w.revision,
    deviceId: device,
    idempotencyKey: key,
    ...(caps ? { capabilities: [...BUILDING_CAPABILITIES] } : {}),
    ...(leaseToken ? { leaseToken } : {}),
    operations,
  });
const block = (x, y, z, value = stone, expected = null) => ({
  op: "block.set",
  cell: { x, y, z },
  value,
  expected,
});
const command = (world, commands, key = randomUUID(), cookie = owner) =>
  req(
    "POST",
    `/worlds/${world}/content/commands`,
    { deviceId: device, idempotencyKey: key, commands },
    cookie,
  );
const shelf = (x = 17, z = -10) => ({
  id: randomUUID(),
  definitionId: "island:bookshelf",
  definitionVersion: 1,
  dataVersion: 1,
  placement: {
    state: "placed",
    x,
    y: 0,
    z,
    rotation: 0,
    support: { type: "ground" },
  },
  payload: { kind: "bookshelf", collectionId: randomUUID() },
});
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
  });
  http = app.getHttpAdapter().getInstance();
  for (const role of ["owner", "other"]) {
    const r = await req(
      "POST",
      "/auth/development",
      { name: `build_${role}_${randomUUID().slice(0, 8)}` },
      "",
    );
    ok(r, 201);
    const cookie = r.headers["set-cookie"].split(";")[0];
    if (role === "owner") owner = cookie;
    else other = cookie;
  }
  userId = ok(await req("GET", "/auth/me")).id;
});
after(async () => {
  await app?.close();
  await pool.end();
});
test("layout: independent cells merge, ABA conflicts, receipts survive checkpoint pruning, legacy writes rejected", async () => {
  const { w, lease } = await setup();
  const key = randomUUID(),
    a = block(1, 0, 1);
  let next = ok(await save(w, [a], undefined, key));
  const merged = ok(await save(w, [block(2, 0, 1)]));
  assert.equal(readCells(merged.snapshot.construction).size, 2);
  assert.equal((await save(w, [a])).statusCode, 409);
  next = ok(await save(merged, [block(1, 0, 1, null, stone)]));
  assert.equal((await save(w, [a])).statusCode, 409);
  assert.equal(
    (
      await save(
        next,
        [{ op: "rename", name: "old" }],
        undefined,
        randomUUID(),
        false,
      )
    ).json().error.code,
    "CLIENT_UPGRADE_REQUIRED",
  );
  for (let i = 0; i < 35; i++)
    next = ok(await save(next, [{ op: "rename", name: `版本 ${i}` }]));
  const replay = ok(await save(w, [a], undefined, key));
  assert.equal(replay.receipt.appliedRevision, w.revision + 1);
  assert.equal(replay.revision, next.revision);
  assert.equal(readCells(replay.snapshot.construction).size, 1);
  const many = Array.from({ length: 9 }, (_, i) => block(i, 0, 4));
  assert.equal((await save(next, many)).json().error.code, "LEASE_LOST");
  next = ok(await save(next, many, lease.token));
  const bad = await save(next, [block(18, 0, 0)]);
  assert.equal(bad.statusCode, 422);
  assert.equal(ok(await req("GET", `/worlds/${w.id}`)).revision, next.revision);
});
test("same transaction creates shelf collection, support removal stores shelf and rejects support loss under ordinary furniture", async () => {
  let { w, lease } = await setup();
  const floor = [];
  for (let x = 0; x < 6; x++)
    for (let z = 0; z < 6; z++) floor.push(block(x, 0, z));
  w = ok(await save(w, floor, lease.token));
  const d = shelf(14, -20);
  d.placement = {
    state: "placed",
    x: 14,
    y: 1,
    z: -20,
    rotation: 0,
    support: { type: "blockTop", x: 1, y: 0, z: 1 },
  };
  w = ok(await save(w, [{ op: "device.put", expected: null, device: d }]));
  assert.equal(
    ok(await req("GET", `/worlds/${w.id}/content/state`)).collections.length,
    1,
  );
  const overlapping = {
    ...d,
    id: randomUUID(),
    payload: { kind: "bookshelf", collectionId: randomUUID() },
  };
  assert.equal(
    (await save(w, [{ op: "device.put", expected: null, device: overlapping }]))
      .statusCode,
    422,
  );
  w = ok(await save(w, [block(1, 0, 1, null, stone)]));
  assert.equal(w.snapshot.devices[0].placement.state, "stored");
  assert.equal(
    ok(await req("GET", `/worlds/${w.id}/content/state`)).collections.length,
    1,
  );
  const id = randomUUID();
  w = ok(
    await save(w, [
      {
        op: "place",
        entity: {
          id,
          kind: "bench",
          x: 15,
          y: undefined,
          z: -18,
          seed: 1,
          growth: 1,
        },
      },
      {
        op: "entity.support",
        id,
        value: {
          entityId: id,
          y: 1,
          support: { type: "blockTop", x: 3, y: 0, z: 4 },
        },
      },
    ]),
  );
  assert.equal((await save(w, [block(3, 0, 4, null, stone)])).statusCode, 422);
});
test("101 works and long notebooks paginate, editing separate entries merges, same entry conflicts, replay never duplicates", async () => {
  let { w } = await setup();
  const d = shelf();
  w = ok(await save(w, [{ op: "device.put", expected: null, device: d }]));
  const docs = [];
  const entries = [];
  for (let i = 0; i < 101; i++) {
    const id = randomUUID(),
      entryId = randomUUID();
    docs.push(id);
    entries.push(entryId);
  }
  for (let i = 0; i < 101; i += 10) {
    const commands = docs.slice(i, i + 10).flatMap((id, n) => [
      { op: "document.create", id, kind: "notebook", title: `作品 ${i + n}` },
      {
        op: "entry.add",
        id: entries[i + n],
        documentId: id,
        expectedRevision: 1,
        text: `正文 ${i + n}`,
      },
    ]);
    ok(await command(w.id, commands), 201);
  }
  let colRevision = 1;
  for (let i = 0; i < 101; i += 20)
    ok(
      await command(
        w.id,
        docs.slice(i, i + 20).map((id) => ({
          op: "document.shelve",
          id,
          collectionId: d.payload.collectionId,
          expectedRevision: colRevision++,
        })),
      ),
      201,
    );
  let cursor = null,
    seen = [];
  do {
    const page = ok(
      await req(
        "GET",
        `/worlds/${w.id}/documents?collection=${d.payload.collectionId}&limit=20${cursor ? "&cursor=" + cursor : ""}`,
      ),
    );
    seen.push(...page.items.map((d) => d.id));
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(new Set(seen).size, 101);
  assert.ok(seen.includes(docs[0]));
  const change = {
      op: "entry.edit",
      id: entries[0],
      expectedRevision: 1,
      text: "第一位修改",
    },
    key = randomUUID();
  ok(await command(w.id, [change], key), 201);
  ok(await command(w.id, [change], key), 201);
  assert.equal(
    (await command(w.id, [{ ...change, text: "另一位修改" }])).statusCode,
    409,
  );
  ok(
    await command(w.id, [
      {
        op: "entry.edit",
        id: entries[1],
        expectedRevision: 1,
        text: "独立条目",
      },
    ]),
    201,
  );
  assert.equal(
    (
      await command(
        w.id,
        [
          {
            op: "document.title",
            id: docs[0],
            expectedRevision: 2,
            title: "侵入",
          },
        ],
        randomUUID(),
        other,
      )
    ).statusCode,
    404,
  );
  const addId = randomUUID();
  const add = {
    op: "entry.add",
    id: addId,
    documentId: docs[0],
    expectedRevision: 2,
    text: "第二章",
  };
  ok(await command(w.id, [add]), 201);
  assert.equal(
    ok(await req("GET", `/worlds/${w.id}/documents/${docs[0]}/entries`)).items
      .length,
    2,
  );
});
test("visitor cannot discover drafts, stored shelf text or mutate; removing/recovering document unpublishes", async () => {
  let { parent, w } = await setup();
  const d = shelf(),
    doc = randomUUID(),
    entryId = randomUUID();
  w = ok(await save(w, [{ op: "device.put", expected: null, device: d }]));
  ok(
    await command(w.id, [
      { op: "document.create", id: doc, kind: "note", title: "私密短笺" },
      {
        op: "entry.add",
        id: entryId,
        documentId: doc,
        expectedRevision: 1,
        text: "我的文字",
      },
    ]),
    201,
  );
  const sharing = ok(
    await req("PUT", `/worlds/${parent.id}/sharing`, { sharing: "link" }),
  );
  const token = sharing.shareToken;
  assert.ok(token, JSON.stringify(sharing));
  const suffix = "?t=" + token;
  assert.equal(
    (
      await req(
        "GET",
        `/worlds/${w.id}/documents/${doc}/entries${suffix}`,
        undefined,
        other,
      )
    ).statusCode,
    403,
  );
  ok(
    await command(w.id, [
      {
        op: "document.shelve",
        id: doc,
        collectionId: d.payload.collectionId,
        expectedRevision: 1,
      },
    ]),
    201,
  );
  assert.equal(
    ok(
      await req(
        "GET",
        `/worlds/${w.id}/documents/${doc}/entries${suffix}`,
        undefined,
        other,
      ),
    ).items[0].text,
    "我的文字",
  );
  w = ok(
    await save(w, [
      {
        op: "device.put",
        expected: d,
        device: { ...d, placement: { state: "stored" } },
      },
    ]),
  );
  assert.equal(
    (
      await req(
        "GET",
        `/worlds/${w.id}/documents/${doc}/entries${suffix}`,
        undefined,
        other,
      )
    ).statusCode,
    403,
  );
  const v = ok(
    await req(
      "GET",
      `/worlds/${parent.id}/visit/library${suffix}`,
      undefined,
      other,
    ),
  );
  assert.equal(v.snapshot.devices.length, 0);
  ok(
    await command(w.id, [
      { op: "document.archive", id: doc, expectedRevision: 2 },
      { op: "document.restore", id: doc, expectedRevision: 3 },
    ]),
    201,
  );
  const own = ok(
    await req("GET", `/worlds/${w.id}/documents?filter=unshelved`),
  );
  assert.equal(own.items[0].id, doc);
});
test("display references require inventory ownership and never mutate quantity", async () => {
  let { w } = await setup();
  const d = {
    ...shelf(),
    definitionId: "island:display-case",
    payload: {
      kind: "displayCase",
      itemRef: { itemId: "forage:test-display" },
    },
  };
  assert.equal(
    (await save(w, [{ op: "device.put", expected: null, device: d }])).json()
      .error.code,
    "ITEM_NOT_OWNED",
  );
  await pool.query(
    "INSERT INTO inventory_items(user_id,item_id,quantity) VALUES($1,$2,3)",
    [userId, "forage:test-display"],
  );
  const key = randomUUID();
  const prior = w;
  w = ok(
    await save(
      w,
      [{ op: "device.put", expected: null, device: d }],
      undefined,
      key,
    ),
  );
  ok(
    await save(
      prior,
      [{ op: "device.put", expected: null, device: d }],
      undefined,
      key,
    ),
  );
  w = ok(
    await save(w, [
      {
        op: "device.put",
        expected: d,
        device: { ...d, placement: { state: "stored" } },
      },
    ]),
  );
  assert.equal(
    (
      await pool.query(
        "SELECT quantity FROM inventory_items WHERE user_id=$1 AND item_id=$2",
        [userId, "forage:test-display"],
      )
    ).rows[0].quantity,
    3,
  );
});
test("consistent complete export and atomic import remap every reference, reject damaged bundles without changing source", async () => {
  let { w } = await setup();
  const d = shelf(),
    doc = randomUUID(),
    e = randomUUID();
  w = ok(await save(w, [{ op: "device.put", expected: null, device: d }]));
  ok(
    await command(w.id, [
      { op: "document.create", id: doc, kind: "notebook", title: "备份作品" },
      {
        op: "entry.add",
        id: e,
        documentId: doc,
        expectedRevision: 1,
        text: "不能丢",
      },
    ]),
    201,
  );
  const exp = ok(await req("POST", `/worlds/${w.id}/exports`, {}), 201);
  const bundle = ok(await req("GET", `/worlds/${w.id}/exports/${exp.id}`));
  assert.equal(bundle.documentEntries[0].text, "不能丢");
  assert.equal(bundle.completeness.trash, true);
  const { SceneContentService } = await import("../dist/worlds/scene-content.js");
  const service = app.get(SceneContentService);
  const bad = structuredClone(bundle);
  bad.documentEntries[0].documentId = randomUUID();
  await assert.rejects(() => service.stage(w.id, userId, bad));
  assert.equal(ok(await req("GET", `/worlds/${w.id}`)).revision, w.revision);
  const staged = await service.stage(w.id, userId, bundle);
  const result = ok(
    await req("POST", `/worlds/${w.id}/imports/${staged.id}/commit`, {}),
    201,
  );
  const replay = ok(
    await req("POST", `/worlds/${w.id}/imports/${staged.id}/commit`, {}),
    201,
  );
  assert.deepEqual(result, replay);
  const copy = ok(await req("GET", `/worlds/${result.worldId}`));
  assert.notEqual(copy.snapshot.devices[0].id, d.id);
  assert.notEqual(
    copy.snapshot.devices[0].payload.collectionId,
    d.payload.collectionId,
  );
  const copiedDocs = ok(
    await req("GET", `/worlds/${result.worldId}/documents`),
  );
  assert.equal(copiedDocs.items.length, 1);
  assert.notEqual(copiedDocs.items[0].id, doc);
  assert.equal(
    ok(
      await req(
        "GET",
        `/worlds/${result.worldId}/documents/${copiedDocs.items[0].id}/entries`,
      ),
    ).items[0].text,
    "不能丢",
  );
});
test("reading over 100 notes remains accessible and edition is explicit", async () => {
  const book = "qianziwen";
  const inserted = Array.from({length:105},()=>randomUUID());
  const seen = new Set();
  for (let i = 0; i < 105; i++)
    await pool.query(
      "INSERT INTO book_notes(id,book_id,user_id,page,text,created_at) VALUES($1,$2,$3,1,$4,'2026-10-22T00:00:00.123456Z'::timestamptz + $5 * interval '1 microsecond')",
      [inserted[i], book, userId, `旧版 ${i}`, i],
    );
  let cursor = null,
    count = 0;
  do {
    const r = ok(
      await req(
        "GET",
        `/books/${book}/notes?limit=100${cursor ? "&cursor=" + cursor : ""}`,
      ),
    );
    assert.ok(r.notes.every((n) => n.locationKind));
    for (const note of r.notes) seen.add(note.id);
    count += r.notes.length;
    cursor = r.nextCursor;
  } while (cursor);
  assert.ok(count >= 105);
  assert.ok(inserted.every(id => seen.has(id)), "pagination preserves sub-millisecond notes");
  assert.equal(
    (await req("GET", "/books/nonexistent-private-book/notes")).statusCode,
    403,
  );
});

test("chapter/shelf order and history restoration use independent revisions and reject stale undo", async () => {
  let { w } = await setup();
  const d = shelf(),
    a = randomUUID(),
    b = randomUUID(),
    e1 = randomUUID(),
    e2 = randomUUID();
  w = ok(await save(w, [{ op: "device.put", expected: null, device: d }]));
  ok(
    await command(w.id, [
      { op: "document.create", id: a, kind: "notebook", title: "甲" },
      { op: "document.create", id: b, kind: "notebook", title: "乙" },
      {
        op: "entry.add",
        id: e1,
        documentId: a,
        expectedRevision: 1,
        text: "原文",
      },
      {
        op: "entry.add",
        id: e2,
        documentId: a,
        expectedRevision: 2,
        text: "后文",
      },
      {
        op: "document.shelve",
        id: a,
        collectionId: d.payload.collectionId,
        expectedRevision: 1,
      },
      {
        op: "document.shelve",
        id: b,
        collectionId: d.payload.collectionId,
        expectedRevision: 2,
      },
    ]),
    201,
  );
  ok(
    await command(w.id, [
      {
        op: "document.move",
        id: b,
        collectionId: d.payload.collectionId,
        expectedRevision: 3,
        beforeId: a,
      },
      {
        op: "entry.move",
        id: e2,
        documentId: a,
        expectedRevision: 3,
        beforeId: e1,
      },
    ]),
    201,
  );
  assert.equal(
    ok(
      await req(
        "GET",
        `/worlds/${w.id}/documents?collection=${d.payload.collectionId}`,
      ),
    ).items[0].id,
    b,
  );
  assert.equal(
    ok(await req("GET", `/worlds/${w.id}/documents/${a}/entries`)).items[0].id,
    e2,
  );
  ok(
    await command(w.id, [
      { op: "entry.edit", id: e1, expectedRevision: 1, text: "新版" },
    ]),
    201,
  );
  const history = ok(await req("GET", `/worlds/${w.id}/content/history/${e1}`));
  const h = history.items.find((h) => h.before?.text === "原文");
  assert.ok(h);
  ok(
    await command(w.id, [
      { op: "entry.restore", id: e1, expectedRevision: 2, historyId: h.id },
    ]),
    201,
  );
  assert.equal(
    ok(await req("GET", `/worlds/${w.id}/content/entries/${e1}`)).text,
    "原文",
  );
  assert.equal(
    (
      await command(w.id, [
        { op: "entry.edit", id: e1, expectedRevision: 2, text: "旧撤销" },
      ])
    ).statusCode,
    409,
  );
  assert.equal(
    (
      await req(
        "GET",
        `/worlds/${w.id}/content/history/${e1}`,
        undefined,
        other,
      )
    ).statusCode,
    404,
  );
});

test("multipart backup over 2 MiB imports every entry atomically; malformed ordering and unknown versions reject", async () => {
  const { w } = await setup();
  const exp = ok(await req("POST", `/worlds/${w.id}/exports`, {}), 201),
    bundle = ok(await req("GET", `/worlds/${w.id}/exports/${exp.id}`));
  const doc = randomUUID();
  bundle.documents = [
    {
      id: doc,
      kind: "notebook",
      title: "大备份",
      revision: 1,
      createdAt: new Date().toISOString(),
      deletedAt: null,
    },
  ];
  bundle.documentEntries = Array.from({ length: 210 }, (_, i) => ({
    id: randomUUID(),
    documentId: doc,
    position: i,
    text: "汉".repeat(4000),
    revision: 1,
  }));
  const json = JSON.stringify(bundle);
  assert.ok(Buffer.byteLength(json) > 2 * 1024 * 1024);
  const boundary = "island-test-" + randomUUID(),
    payload = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="room.json"\r\nContent-Type: application/json\r\n\r\n${json}\r\n--${boundary}--\r\n`,
    );
  const response = await http.inject({
    method: "POST",
    url: `/api/worlds/${w.id}/imports`,
    headers: {
      cookie: owner,
      origin,
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload,
  });
  const stage = ok(response, 201),
    copy = ok(
      await req("POST", `/worlds/${w.id}/imports/${stage.id}/commit`, {}),
      201,
    );
  const copied = ok(await req("GET", `/worlds/${copy.worldId}/documents`))
    .items[0];
  let cursor = null,
    total = 0;
  do {
    const r = ok(
      await req(
        "GET",
        `/worlds/${copy.worldId}/documents/${copied.id}/entries?limit=100${cursor ? "&cursor=" + cursor : ""}`,
      ),
    );
    total += r.items.length;
    cursor = r.nextCursor;
  } while (cursor);
  assert.equal(total, 210);
  const { SceneContentService } = await import("../dist/worlds/scene-content.js"),
    service = app.get(SceneContentService);
  const damaged = structuredClone(bundle);
  damaged.documentEntries[1].position = 0;
  await assert.rejects(() => service.stage(w.id, userId, damaged));
  damaged.version = 99;
  await assert.rejects(() => service.stage(w.id, userId, damaged));
  assert.equal(ok(await req("GET", `/worlds/${w.id}`)).revision, w.revision);
});

test('exports during concurrent content writes capture a consistent committed revision',async()=>{
 const {w}=await setup(),doc=randomUUID(),a=randomUUID(),b=randomUUID();ok(await command(w.id,[{op:'document.create',id:doc,kind:'notebook',title:'并发备份'},{op:'entry.add',id:a,documentId:doc,expectedRevision:1,text:'0'},{op:'entry.add',id:b,documentId:doc,expectedRevision:2,text:'0'}]),201);
 const writer=(async()=>{for(let i=1;i<=10;i++)ok(await command(w.id,[{op:'entry.edit',id:a,expectedRevision:i,text:String(i)},{op:'entry.edit',id:b,expectedRevision:i,text:String(i)}]),201);})();
 const exports=(async()=>{for(let i=0;i<5;i++){const job=ok(await req('POST',`/worlds/${w.id}/exports`,{}),201),bundle=ok(await req('GET',`/worlds/${w.id}/exports/${job.id}`));assert.equal(bundle.documentEntries.length,2);assert.equal(bundle.documentEntries[0].text,bundle.documentEntries[1].text);assert.equal(bundle.contentRevision,Number(bundle.documentEntries[0].text)+1);}})();
 await Promise.all([writer,exports]);
});

test('content byte budgets count uncompressed UTF-8 and reject oversized exports before loading bodies',async()=>{
 const {w}=await setup(),doc=randomUUID();ok(await command(w.id,[{op:'document.create',id:doc,kind:'notebook',title:'压缩不能绕过配额'}]),201);
 // This fixture intentionally exceeds the budget using the protected test database.
 await pool.query('INSERT INTO scene_document_entries(id,document_id,position,text) SELECT u.id,$1,u.ordinality-1,repeat($3,4000) FROM unnest($2::uuid[]) WITH ORDINALITY AS u(id,ordinality)',[doc,Array.from({length:2800},()=>randomUUID()),'汉']);
 const rejected=await command(w.id,[{op:'document.title',id:doc,expectedRevision:1,title:'不应保存'}]);assert.equal(rejected.statusCode,413);assert.equal(rejected.json().error.code,'QUOTA_EXCEEDED');
 assert.equal((await req('POST',`/worlds/${w.id}/exports`,{})).statusCode,413);
 assert.equal(ok(await req('GET',`/worlds/${w.id}/documents`)).items[0].title,'压缩不能绕过配额');
});

test("island plot capability gates writes, checkpoints, retries and older editors", async () => {
  const w = ok(
    await req("POST", "/worlds", { name: "主岛宅地", seed: 20261017 }),
    201,
  );
  const url = "/worlds/" + w.id;
  const put = (revision, operations, options = {}) => ({
    deviceId: device,
    idempotencyKey: randomUUID(),
    baseRevision: revision,
    capabilities: [...BUILDING_CAPABILITIES, "islandBuildingV1"],
    operations,
    ...options,
  });
  const write = put(w.revision, [block(3, 0, 3)]);
  const prior = process.env.ISLAND_BUILDING_ENABLED;
  try {
    process.env.ISLAND_BUILDING_ENABLED = "false";
    assert.equal((await req("PUT", url, write)).statusCode, 403);
    process.env.ISLAND_BUILDING_ENABLED = "true";
    assert.equal((await req("PUT", url, write, other)).statusCode, 404);
    const saved = ok(await req("PUT", url, write));
    assert.equal(saved.snapshot.construction.gridId, "island-homestead-v1");
    assert.equal(ok(await req("PUT", url, write)).revision, saved.revision);
    const legacy = put(saved.revision, [{ op: "rename", name: "旧客户端" }], {
      capabilities: [...BUILDING_CAPABILITIES],
    });
    assert.equal((await req("PUT", url, legacy)).statusCode, 409);
    const lease = ok(
      await req("POST", url + "/lease", { deviceId: device }),
      201,
    );
    const cleared = { ...saved.snapshot };
    delete cleared.construction;
    process.env.ISLAND_BUILDING_ENABLED = "false";
    assert.equal(
      (
        await req(
          "PUT",
          url,
          put(saved.revision, [{ op: "replace", snapshot: cleared }], {
            leaseToken: lease.token,
          }),
        )
      ).statusCode,
      403,
    );
    assert.equal(
      readCells(ok(await req("GET", url)).snapshot.construction).size,
      1,
    );
    ok(
      await req(
        "PUT",
        url,
        put(saved.revision, [{ op: "rename", name: "宅地仍可参观" }]),
      ),
    );
  } finally {
    if (prior === undefined) delete process.env.ISLAND_BUILDING_ENABLED;
    else process.env.ISLAND_BUILDING_ENABLED = prior;
  }
});

test("an older editor can rename an island with a legacy empty grid when the new plot is disabled", async () => {
  const home = ok(
    await req("POST", "/worlds", { name: "旧家园", seed: 20261017 }),
    201,
  );
  const url = "/worlds/" + home.id;
  const lease = ok(
    await req("POST", url + "/lease", { deviceId: device }),
    201,
  );
  const legacyGrid = packCells(new Map());
  const save = (baseRevision, operations) =>
    req("PUT", url, {
      deviceId: device,
      idempotencyKey: randomUUID(),
      baseRevision,
      leaseToken: lease.token,
      capabilities: BUILDING_CAPABILITIES,
      operations,
    });
  const prior = process.env.ISLAND_BUILDING_ENABLED;
  try {
    process.env.ISLAND_BUILDING_ENABLED = "false";
    const restored = ok(
      await save(home.revision, [
        {
          op: "replace",
          snapshot: { ...home.snapshot, construction: legacyGrid },
        },
      ]),
    );
    const renamed = ok(
      await save(restored.revision, [{ op: "rename", name: "我的旧家园" }]),
    );
    assert.equal(renamed.snapshot.name, "我的旧家园");
    assert.deepEqual(renamed.snapshot.construction, legacyGrid);
  } finally {
    if (prior === undefined) delete process.env.ISLAND_BUILDING_ENABLED;
    else process.env.ISLAND_BUILDING_ENABLED = prior;
  }
});

test("one invalid cell rolls back the complete wall and a confirmed wall replays once", async () => {
  const w = ok(
    await req("POST", "/worlds", { name: "搭墙测试", seed: 20261017 }),
    201,
  );
  const url = "/worlds/" + w.id;
  const lease = ok(
    await req("POST", url + "/lease", { deviceId: device }),
    201,
  );
  const prior = process.env.ISLAND_BUILDING_ENABLED;
  try {
    process.env.ISLAND_BUILDING_ENABLED = "true";
    const ops = Array.from({ length: 12 }, (_, x) => block(x, 0, 0));
    const request = {
      baseRevision: w.revision,
      deviceId: device,
      leaseToken: lease.token,
      capabilities: [...BUILDING_CAPABILITIES, "islandBuildingV1"],
      idempotencyKey: randomUUID(),
      operations: ops,
    };
    const invalid = { ...request, operations: [...ops, block(18, 0, 0)] };
    assert.equal((await req("PUT", url, invalid)).statusCode, 422);
    assert.equal(ok(await req("GET", url)).revision, w.revision);
    const saved = ok(await req("PUT", url, request));
    assert.equal(readCells(saved.snapshot.construction).size, 12);
    assert.equal(ok(await req("PUT", url, request)).revision, saved.revision);
  } finally {
    if (prior === undefined) delete process.env.ISLAND_BUILDING_ENABLED;
    else process.env.ISLAND_BUILDING_ENABLED = prior;
  }
});

test("slabs and rotated stairs keep separate values and older editors cannot erase them", async () => {
  const { w, lease } = await setup();
  const url = "/worlds/" + w.id;
  const save = (revision, operations, forms) =>
    req("PUT", url, {
      baseRevision: revision,
      deviceId: device,
      idempotencyKey: randomUUID(),
      leaseToken: lease.token,
      capabilities: forms
        ? [...BUILDING_CAPABILITIES, "blockFormsV1"]
        : BUILDING_CAPABILITIES,
      operations,
    });
  const slab = { ...stone, form: "slab" },
    stairs = { ...stone, form: "stairs", rotation: 3 };
  const edits = [block(4, 0, 4, slab), block(5, 0, 4, stairs)];
  assert.equal((await save(w.revision, edits, false)).statusCode, 409);
  const saved = ok(await save(w.revision, edits, true));
  assert.deepEqual(readCells(saved.snapshot.construction).get("5,0,4"), stairs);
  assert.equal(
    (
      await save(
        saved.revision,
        [{ op: "replace", snapshot: w.snapshot }],
        false,
      )
    ).statusCode,
    409,
  );
  assert.equal(
    (await save(saved.revision, [block(4, 0, 4, null, stone)], true))
      .statusCode,
    409,
  );
  assert.equal(ok(await req("GET", url)).revision, saved.revision);
  assert.equal(
    readCells(
      ok(await save(saved.revision, [block(4, 0, 4, stone, slab)], true))
        .snapshot.construction,
    ).get("4,0,4").form,
    undefined,
  );
});


test("wooden door writes protect both halves, older clients, operation retries and visitor access", async () => {
  const { w, lease } = await setup();
  const url = "/worlds/" + w.id;
  const request = (revision, operations) => ({
    baseRevision: revision,
    deviceId: device,
    idempotencyKey: randomUUID(),
    leaseToken: lease.token,
    capabilities: [...BUILDING_CAPABILITIES, "buildingDoorsV1"],
    operations,
  });
  const cell = { x: 4, y: 0, z: 4 };
  const create = request(
    w.revision,
    doorOperations(new Map(), cell, "place", 1),
  );
  assert.equal(
    (
      await req("PUT", url, {
        ...create,
        capabilities: [...BUILDING_CAPABILITIES, "blockFormsV1"],
      })
    ).statusCode,
    409,
  );
  const saved = ok(await req("PUT", url, create));
  const toggle = request(
    saved.revision,
    doorOperations(
      readCells(saved.snapshot.construction),
      { ...cell, y: 1 },
      "toggle",
    ),
  );
  assert.ok(
    [403, 404].includes((await req("PUT", url, toggle, other)).statusCode),
  );
  assert.equal(
    (
      await req("PUT", url, {
        ...toggle,
        operations: toggle.operations.slice(0, 1),
      })
    ).statusCode,
    422,
  );
  assert.equal(
    (
      await req("PUT", url, {
        ...toggle,
        capabilities: [...BUILDING_CAPABILITIES, "blockFormsV1"],
        operations: [{ op: "replace", snapshot: w.snapshot }],
      })
    ).statusCode,
    409,
  );
  const opened = ok(await req("PUT", url, toggle));
  assert.equal(ok(await req("PUT", url, toggle)).revision, opened.revision);
  assert.equal(
    readCells(opened.snapshot.construction).get("4,1,4").door,
    "upperOpen",
  );
});
