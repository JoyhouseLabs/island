import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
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
    assert.equal((await call("GET", base + "/pdf", phone)).statusCode, 404);
    const bytes = Buffer.from("%PDF-reader-fixture");
    await pool.query("INSERT INTO book_reader_pdfs (book_id,sha256,pdf) VALUES ($1,encode(sha256($2),'hex'),$2)", [bookId, bytes]);
    assert.equal((await call("GET", base + "/pdf")).statusCode, 401);
    const readerCopy = await call("GET", base + "/pdf", phone);
    assert.equal(readerCopy.statusCode, 200);
    assert.deepEqual(readerCopy.rawPayload, bytes);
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
    const secondLogin = await login(name);
    assert.equal((await ok(call("GET", base, phone))).pairedDevices, 1);
    assert.equal((await ok(call("GET", base, secondLogin))).pairedDevices, 0);
    await ok(call("DELETE", base + "/devices", secondLogin));
    assert.equal(
      (await ok(call("GET", "/api/guided/device", glasses))).paired,
      true,
    );
    const originalTarget = { version: 1, passageId: first.id };
    const transferId = randomUUID(), transfer = base + "/dictations/" + transferId;
    const dictated = { ...originalTarget, text: "在眼镜上口述" };
    for (let i = 0; i < 2; i++) await ok(call("PUT", transfer, glasses, dictated));
    const waiting = await ok(call("GET", base, phone));
    assert.deepEqual(waiting.dictations, [{ id: transferId, ...dictated }]);
    assert.equal(waiting.notes.length, 0);
    assert.deepEqual((await ok(call("GET", base, secondLogin))).dictations, []);
    await ok(call("DELETE", transfer, secondLogin));
    assert.equal((await ok(call("GET", base, phone))).dictations.length, 1);
    await ok(call("DELETE", transfer, phone));
    assert.deepEqual((await ok(call("GET", base, phone))).dictations, []);
    assert.equal(
      (await call("POST", base + "/voice/request", glasses, originalTarget))
        .statusCode,
      503,
    );
    // Use real token code and Fastify routes, replace only external HTTP with a fixture.
    const { GuidedVoice } = await import("../dist/reading/guided-voice.js");
    const { AgoraGateway } = await import("../dist/reading/agora.js");
    const providerCalls = [];
    let failLeave = false;
    const service = app.get(GuidedVoice);
    service.gateway = new AgoraGateway(
      {
        appId: "1".repeat(32),
        certificate: "2".repeat(32),
        whipOrigin: "https://whip.example.test",
        llmUrl: "https://example.invalid/chat/completions",
        llmKey: "fixture-model-key",
        llmModel: "fixture",
        tts: { vendor: "fixture", params: {} },
      },
      async (url, init) => {
        providerCalls.push({ url, init });
        if (url.endsWith("/leave") && failLeave)
          return new Response("", { status: 503 });
        return Response.json(
          url.endsWith("/join") ? { agent_id: "fixture-agent" } : {},
        );
      },
    );
    const voice = base + "/voice";
    assert.equal(
      (
        await call("POST", voice + "/request", glasses, {
          ...originalTarget,
          version: 9,
        })
      ).statusCode,
      409,
    );
    const reqVoice = () =>
      ok(call("POST", voice + "/request", glasses, originalTarget));
    const v = await reqVoice();
    assert.equal((await reqVoice()).id, v.id);
    assert.equal(providerCalls.length, 0);
    assert.equal((await ok(call("GET", voice, other))).id, undefined);
    assert.equal(
      (
        await call(
          "POST",
          voice + "/" + v.id + "/start",
          glasses,
          originalTarget,
        )
      ).statusCode,
      401,
    );
    assert.equal(
      (await call("POST", voice + "/" + v.id + "/start", other, originalTarget))
        .statusCode,
      409,
    );
    const starts = await Promise.all(
      [1, 2].map(() =>
        call("POST", voice + "/" + v.id + "/start", phone, originalTarget),
      ),
    );
    assert.deepEqual(starts.map((r) => r.statusCode).sort(), [201, 409]);
    const ticket = starts.find((r) => r.statusCode === 201).json();
    assert.match(ticket.token, /^007/);
    assert.equal(ticket.uid, 2);
    const ageCall = id => pool.query(
      "UPDATE guided_voice_sessions SET started_at=now()-interval '7 minutes',expires_at=now()+interval '45 seconds' WHERE id=$1", [id]);
    const renewed = async id => (await pool.query(
      "SELECT expires_at>now()+interval '3 minutes' AS renewed FROM guided_voice_sessions WHERE id=$1", [id])).rows[0].renewed;
    await ageCall(v.id);
    await ok(call("GET", voice, phone));
    assert.equal(await renewed(v.id),false);
    await ok(call("GET", voice, {...phone,"x-island-voice":v.id}));
    assert.equal(await renewed(v.id),true);
    assert.equal(providerCalls.length, 1);
    assert.match(
      providerCalls[0].init.headers.Authorization,
      /^agora token="007/,
    );
    const props = JSON.parse(providerCalls[0].init.body).properties;
    assert.equal(props.channel, ticket.channel);
    assert.equal(props.agent_rtc_uid, "1");
    assert.deepEqual(props.remote_rtc_uids, ["2"]);
    assert.notEqual(props.token, ticket.token);
    assert.ok(props.llm.system_messages[0].content.includes(first.guide));
    assert.ok(!props.llm.system_messages[0].content.includes(second.guide));
    assert.ok(!JSON.stringify(ticket).includes("fixture-model-key"));
    await ok(call("DELETE", voice + "/" + v.id, other));
    assert.equal((await ok(call("GET", voice, glasses))).status, "active");
    failLeave = true;
    await ok(call("DELETE", voice + "/" + v.id, glasses));
    assert.equal((await ok(call("GET", voice, phone))).status, "closing");
    failLeave = false;
    await service.sweep();
    assert.equal((await ok(call("GET", voice, phone))).id, undefined);
    const directTarget = { ...originalTarget, revision: 0 };
    assert.equal((await call("POST", voice + "/glasses", phone, directTarget)).statusCode, 401);
    const pairedAgain = await ok(call("POST", "/api/guided/devices"));
    await ok(call("POST", base + "/pair", phone, { code: pairedAgain.code }));
    const otherDevice = { authorization: "Bearer " + pairedAgain.token };
    await ok(call("PUT", base + "/excerpt", phone, { ...originalTarget, text: "这一页选中的话" }));
    const direct = await ok(call("POST", voice + "/glasses", glasses, directTarget));
    assert.equal(direct.whip.uid, "reader");
    assert.equal(direct.whip.baseURL, "https://whip.example.test");
    const [header, payload, signature] = direct.whip.token.split(".");
    assert.equal(signature, createHmac("sha256", "2".repeat(32)).update(header+"."+payload).digest("base64url"));
    const claims = JSON.parse(Buffer.from(payload,"base64url"));
    assert.equal(claims.streamID, direct.whip.channel);
    assert.equal(claims.enableSubAuth,true);
    assert.ok(claims.exp > Date.now()/1000 + 300 && claims.exp <= Date.now()/1000 + 86400);
    const startDirect = voice + "/" + direct.id + "/glasses-start";
    assert.equal((await call("POST", startDirect, otherDevice, directTarget)).statusCode,409);
    assert.equal((await call("POST", startDirect, glasses, {...directTarget, revision:1})).statusCode,409);
    assert.equal((await call("POST", voice + "/" + direct.id + "/start", phone, originalTarget)).statusCode,409);
    const result = await ok(call("POST", startDirect, glasses, directTarget));
    assert.deepEqual(result,{id:direct.id});
    await ageCall(direct.id);
    await ok(call("GET", "/api/guided/device", {...otherDevice,"x-island-voice":direct.id}));
    assert.equal(await renewed(direct.id), false);
    await ok(call("GET", "/api/guided/device", {...glasses,"x-island-voice":direct.id}));
    assert.equal(await renewed(direct.id), true);
    assert.equal((await call("POST", startDirect, glasses, directTarget)).statusCode,409);
    const directProps = JSON.parse(providerCalls.at(-1).init.body).properties;
    assert.equal(directProps.channel, direct.whip.channel);
    assert.equal(directProps.enable_string_uid, true);
    assert.equal(directProps.agent_rtc_uid, "xiaomo");
    assert.deepEqual(directProps.remote_rtc_uids, ["reader"]);
    assert.ok(directProps.llm.system_messages[0].content.includes("这一页选中的话"));
    const directState = await ok(call("GET", voice, phone));
    assert.equal(directState.transport, "glasses");
    assert.ok(!JSON.stringify(directState).includes(direct.whip.token));
    await ok(call("DELETE", voice + "/" + direct.id, glasses));
    assert.equal((await ok(call("GET", voice, phone))).id, undefined);
    for (let i=0; i<13; i++) {
      const next = await reqVoice();
      await ok(call("POST", voice + "/" + next.id + "/start", phone, originalTarget));
      await ok(call("DELETE", voice + "/" + next.id, phone));
    }
    const expired = await reqVoice();
    await pool.query(
      "UPDATE guided_voice_sessions SET expires_at=now()-interval '1 second' WHERE id=$1",
      [expired.id],
    );
    await service.sweep();
    assert.equal((await ok(call("GET", voice, glasses))).id, undefined);
    await reqVoice();
    const target = { version: 1, passageId: second.id };
    const move = () =>
      call("PUT", base + "/position", glasses, { ...target, revision: 0 });
    const raced = await Promise.all([move(), move()]);
    assert.deepEqual(raced.map((r) => r.statusCode).sort(), [200, 409]);
    assert.equal((await ok(call("GET", base, phone))).passageId, second.id);
    assert.equal((await ok(call("GET", voice, phone))).id, undefined);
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
    const changedTarget = { ...target, version: 2 };
    const beforeRevoke = await ok(
      call("POST", voice + "/request", glasses, changedTarget),
    );
    await ok(
      call(
        "POST",
        voice + "/" + beforeRevoke.id + "/start",
        phone,
        changedTarget,
      ),
    );
    const at = async (page) => {
      const { revision, version } = await ok(call("GET", base, phone));
      return ok(call("PUT", base + "/position", phone, { revision, version, page }));
    };
    await at(second.page);
    assert.equal((await ok(call("GET", voice, phone))).id, beforeRevoke.id);
    for (const page of [104, 105, 111, 112]) {
      await at(page);
      const hud = await ok(call("GET", "/api/guided/device", glasses));
      const expected = book.passages.find(p => p.page <= page && page <= (p.endPage ?? p.page));
      assert.equal(hud.passage.page, page);
      assert.equal(hud.passage.title, expected.title);
      assert.equal((await ok(call("GET", base, phone))).pdfPage, page);
    }
    const {readerPdf: digest} = await ok(call("GET", base, phone));
    await pool.query(`INSERT INTO guided_pdf_pages(pdf_sha,page,page_count,body,explanation,question)
      VALUES ($1,104,240,'本页材料','本页讲解','本页问题？') ON CONFLICT DO NOTHING`, [digest]);
    try {
      await at(104);
      const hud = await ok(call("GET", "/api/guided/device", glasses));
      assert.equal(hud.pagePrepared,true);
      assert.equal(hud.pageCount,240);
      assert.equal(hud.passage.guide,"本页讲解");
      assert.equal(hud.passage.question,"本页问题？");
      const atPage = {version:hud.version, passageId:hud.passage.id, revision:hud.revision};
      const pageCall = await ok(call("POST", voice + "/glasses", glasses, atPage));
      await ok(call("POST", voice + "/" + pageCall.id + "/glasses-start", glasses, atPage));
      const pageProps = JSON.parse(providerCalls.at(-1).init.body).properties;
      assert.ok(pageProps.llm.system_messages[0].content.includes("本页材料"));
      assert.ok(!pageProps.llm.system_messages[0].content.includes("这一页选中的话"));
      assert.equal(pageProps.llm.greeting_message, "本页问题？");
      const focusPath = base + "/focus";
      const changeFocus = (card, revision) => call("PUT", focusPath, phone, {card, revision});
      assert.equal((await changeFocus("XM-001",0)).statusCode,409);
      await ok(call("DELETE", voice + "/" + pageCall.id, glasses));
      assert.equal((await changeFocus("UNKNOWN",0)).statusCode,404);
      await ok(changeFocus("XM-001",0));
      assert.equal((await changeFocus(null,0)).statusCode,409);
      const focused = await ok(call("GET", "/api/guided/device", glasses));
      assert.equal(focused.observation.kind,"card");
      assert.equal(focused.observation.objectId,"XM-001");
      assert.equal((await ok(call("GET",base,secondLogin))).focus.card,null);
      assert.equal((await ok(call("GET",base,other))).focus.card,null);
      const cardTarget = {...atPage,focusRevision:focused.focus.revision,
        screen:{kind:"question",text:focused.observation.question}};
      assert.equal((await call("POST",voice+"/glasses",glasses,atPage)).statusCode,409);
      assert.equal((await call("POST",voice+"/glasses",glasses,{...cardTarget,
        screen:{kind:"question",text:"旧书页或无关内容"}})).statusCode,409);
      const reserved = await ok(call("POST",voice+"/glasses",glasses,cardTarget));
      await ok(call("POST",voice+"/"+reserved.id+"/glasses-start",glasses,cardTarget));
      const cardProps = JSON.parse(providerCalls.at(-1).init.body).properties.llm;
      assert.equal(cardProps.greeting_message,focused.observation.question);
      assert.ok(cardProps.system_messages[0].content.includes(focused.focus.card.evidence));
      assert.ok(!cardProps.system_messages[0].content.includes("本页材料"));
      await ok(call("DELETE",voice+"/"+reserved.id,glasses));
      await ok(changeFocus(null,focused.focus.revision));
      const restored = await ok(call("GET","/api/guided/device",glasses));
      assert.equal(restored.observation.kind,"book");
      assert.equal(restored.passage.page,104);
      assert.equal(restored.revision,atPage.revision);
      for (const [kind,text] of [["guide","本页讲解"],["question","本页问题？"]]) {
        const target = {...atPage,focusRevision:restored.focus.revision,screen:{kind,text}};
        const ticket = await ok(call("POST",voice+"/glasses",glasses,target));
        await ok(call("POST",voice+"/"+ticket.id+"/glasses-start",glasses,target));
        const prompt = JSON.parse(providerCalls.at(-1).init.body).properties.llm.system_messages[0].content;
        assert.ok(prompt.includes(JSON.stringify({kind,text})));
        assert.ok(!prompt.includes("观察叶序"));
        await ok(call("DELETE",voice+"/"+ticket.id,glasses));
      }
      await at(105);
      assert.equal((await ok(call("GET", voice, phone))).id, undefined);
      assert.equal((await ok(call("GET", "/api/guided/device", glasses))).pagePrepared,false);
    } finally {
      await pool.query("DELETE FROM guided_pdf_pages WHERE pdf_sha=$1 AND page=104",[digest]);
    }
    const state = await ok(call("GET", base, phone));
    await ok(call("PUT", base + "/position", glasses, { ...changedTarget, revision: state.revision }));
    assert.equal((await ok(call("GET", base, phone))).pdfPage, second.page);
    // Read to where the guide ends: a book finished is a deed the server has
    // seen itself. Written with the move that finished it, and told to the
    // browser with what it granted — the first time only. Somebody who has
    // not read it before: the reader above reached the last passage already.
    const opened = await ok(call("GET", base, other));
    const last = opened.passages.at(-1).id;
    const place = (passageId, revision) =>
      ok(
        call("PUT", base + "/position", other, {
          version: opened.version,
          passageId,
          revision,
        }),
      );
    const finished = await place(last, opened.revision);
    assert.deepEqual(finished.deeds, [
      { id: "book-friend", title: "书屋常客", stars: 2, badges: ["书屋常客"] },
    ]);
    const kept = await ok(call("GET", "/api/inventory", other));
    assert.equal(kept.done["book-friend"], true);
    assert.equal(kept.done["badge-book"], true);
    assert.equal(kept.counts["book.finished:" + bookId], 1);
    // Away and back to the end: nothing more is earned, and nothing is said.
    const away = await place(opened.passages[0].id, finished.revision);
    assert.equal(away.deeds, undefined);
    const again = await place(last, away.revision);
    assert.equal(again.deeds, undefined);
    assert.equal(
      (await ok(call("GET", "/api/inventory", other))).counts[
        "book.finished:" + bookId
      ],
      1,
    );
    await ok(call("DELETE", base + "/devices", phone));
    assert.equal(
      (await call("GET", "/api/guided/device", glasses)).statusCode,
      401,
    );
    await ok(call("POST", "/api/admin/books/" + bookId + "/retire", editor));
    assert.equal((await call("GET", base, phone)).statusCode, 404);
    assert.equal((await call("GET", base + "/pdf", phone)).statusCode, 404);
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

test("published Studio pipeline inherits hosted resources and receives only the current guide", async () => {
  const { AgoraGateway, loadAgora } = await import("../dist/reading/agora.js");
  const config = loadAgora({
    GUIDED_VOICE_ENABLED: "true",
    AGORA_APP_ID: "1".repeat(32),
    AGORA_APP_CERTIFICATE: "2".repeat(32),
    AGORA_PIPELINE_ID: "published-reading-pipeline",
  });
  let request;
  const client = new AgoraGateway(config, async (_url, init) => {
    request = JSON.parse(init.body);
    return Response.json({ agent_id: "agent" });
  });
  await client.join(randomUUID(), {
    book: "书", title: "当前段", source: "第 2 页", guide: "本段导读", question: "为什么？",
  });
  assert.equal(request.pipeline_id, config.pipelineId);
  assert.equal(request.properties.tts, undefined);
  assert.equal(request.properties.asr, undefined);
  assert.equal(request.properties.llm.api_key, undefined);
  assert.match(request.properties.llm.system_messages[0].content, /本段导读/);
  assert.deepEqual(request.properties.remote_rtc_uids, ["2"]);
  assert.equal(request.properties.parameters.enable_dump, false);
});
