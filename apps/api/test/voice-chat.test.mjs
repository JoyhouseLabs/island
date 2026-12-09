import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import pg from "pg";
import { migrateTestDatabase } from "../../../scripts/migrate-test-database.mjs";
import { createApplication } from "../dist/app.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const game = "http://localhost:5188";
const admin = "http://localhost:5189";
const teacher = { kind: "tutor", bookId: "qianziwen", chapterId: "qian-p1", history: [] };

function tone(format, seconds = 0.5) {
  return execFileSync(process.env.FFMPEG_PATH || "ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=400",
    "-t", String(seconds), "-f", format, ...(format === "webm" ? ["-c:a", "libopus"] : []),
    ...(format === "mp4" ? ["-c:a", "aac", "-movflags", "frag_keyframe+empty_moov"] : []), "pipe:1",
  ]);
}
function upload(accountId, version, target, bytes, mime) {
  const delimiter = "test-island-voice";
  const fields = { accountId, version, target: JSON.stringify(target) };
  return {
    headers: { "content-type": `multipart/form-data; boundary=${delimiter}` },
    payload: Buffer.concat([
      ...Object.entries(fields).map(([name,value]) => Buffer.from(
        `--${delimiter}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      )),
      Buffer.from(`--${delimiter}\r\nContent-Disposition: form-data; name="recording"; filename="voice"\r\nContent-Type: ${mime}\r\n\r\n`),
      bytes, Buffer.from(`\r\n--${delimiter}--\r\n`),
    ]),
  };
}

test("voice billing authenticates, reserves existing credits, settles once and recovers errors", { timeout: 30_000 }, async () => {
  if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test")) throw Error("test database required");
  const pool = new pg.Pool({ connectionString: databaseUrl });
  await migrateTestDatabase(pool);
  const clip = tone("webm"), mp4 = tone("mp4"), longClip = tone("webm", 31), wave = tone("wav");
  // ffmpeg's streaming WAV uses an unspecified size. Emulate the finalized upstream file.
  wave.writeUInt32LE(wave.length - 8, 4);
  const dataOffset = wave.indexOf(Buffer.from("data"), 12);
  wave.writeUInt32LE(wave.length - dataOffset - 8, dataOffset + 4);
  const calls = { asr: 0, llm: 0, tts: 0 };
  let failTts = false, recognition = "为什么叫天地玄黄？", pause;
  const upstream = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { model } = JSON.parse(Buffer.concat(chunks));
      if (req.url === "/audio/speech") {
        calls.tts += 1;
        if (failTts) { res.writeHead(503).end(); return; }
        res.writeHead(200, { "content-type": "audio/wav" }).end(wave);
      } else {
        const asr = model === "voice-test-asr";
        calls[asr ? "asr" : "llm"] += 1;
        if (asr && pause) {
          pause.started();
          await pause.until;
        }
        res.writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ choices: [{ message: { content: asr ? recognition : "我们一起看看天空吧。" } }] }));
      }
    } catch { res.writeHead(500).end(); }
  });
  await new Promise((ok) => upstream.listen(0, "127.0.0.1", ok));
  const baseUrl = `http://127.0.0.1:${upstream.address().port}`;
  const app = await createApplication({
    databaseUrl, origin: game, origins: [game, admin], adminOrigins: [admin], adminSubjects: [],
    host: "127.0.0.1", port: 0, production: false, devAuth: true,
    llm: { baseUrl, apiKey: "test", model: "voice-test-llm", ttsModel: "voice-test-tts", ttsVoice: null, ttsProvider: "openai" },
    asr: { baseUrl, apiKey: "test", model: "voice-test-asr" },
  });
  const server = app.getHttpAdapter().getInstance();
  const call = (method, path, { cookie, origin = game, payload, headers } = {}) => server.inject({
    method, url: "/api" + path, headers: { origin, ...(cookie ? { cookie } : {}), ...headers }, payload,
  });
  const login = async (name) => {
    const r = await call("POST", "/auth/development", { payload: { name } });
    assert.equal(r.statusCode, 201, r.body);
    const cookie = r.headers["set-cookie"].split(";")[0];
    return { cookie, id: (await call("GET", "/auth/me", { cookie })).json().id };
  };
  const code = (r, status, errorCode) => {
    assert.equal(r.statusCode, status, r.body);
    if (errorCode) assert.equal(r.json().error.code, errorCode);
  };
  const toggle = (cookie, payload) => call("PUT", "/admin/voice-chat", { cookie, origin: admin, payload });
  const status = (id, cookie) => call("GET", `/voice-chat/turns/${id}`, { cookie });
  const send = (user, id, version, bytes = clip, target = teacher, mime = "audio/webm") =>
    call("POST", `/voice-chat/turns/${id}`, { cookie: user.cookie, ...upload(user.id, version, target, bytes, mime) });
  const snapshot = (userId) => pool.query("SELECT credits FROM credit_wallets WHERE user_id=$1", [userId]).then(({ rows }) => rows[0]?.credits);
  const original = (await pool.query("SELECT enabled,price,daily_limit,version,updated_by,updated_at FROM voice_chat_settings")).rows[0];
  const flagBefore = process.env.SPEAKING_ENTITIES_ENABLED;
  try {
    const name = `voice_${randomUUID().slice(0,8)}`;
    const player = await login(name);
    const operator = await login(`admin_${randomUUID().slice(0,8)}`);
    await pool.query("UPDATE users SET role='admin' WHERE id=$1",[operator.id]);
    await pool.query("INSERT INTO credit_wallets(user_id,credits) VALUES($1,40)",[player.id]);
    const guest = (await call("POST", "/auth/guest", { payload: { name: "临时访客" } })).headers["set-cookie"];
    const guestCookie = [].concat(guest).map((s) => s.split(";")[0]).join("; ");
    code(await call("GET", "/voice-chat/quote"), 401);
    code(await call("GET", "/voice-chat/quote", { cookie: guestCookie }), 403, "VOICE_LOGIN_REQUIRED");
    code(await send({ id: player.id }, randomUUID(), original.version), 401);
    code(await send({ id: player.id, cookie: guestCookie }, randomUUID(), original.version), 403);
    code(await toggle(player.cookie, { enabled: true, price: 7, dailyLimit: 14, version: original.version }), 403);
    code(await toggle(operator.cookie, { enabled: true, price: 7, dailyLimit: 6, version: original.version }), 400);
    const settingsResponse = await toggle(operator.cookie, { enabled: true, price: 7, dailyLimit: 14, version: original.version });
    code(settingsResponse, 200);
    const settings = settingsResponse.json();
    assert.equal(settings.updatedBy, operator.id);
    code(await send(player, randomUUID(), settings.version - 1), 409, "VOICE_PRICE_CHANGED");
    code(await send({ id: operator.id, cookie: player.cookie }, randomUUID(), settings.version), 409, "VOICE_ACCOUNT_CHANGED");
    code(await send(operator, randomUUID(), settings.version), 422, "NOT_ENOUGH_CREDITS");
    assert.deepEqual(calls, { asr: 0, llm: 0, tts: 0 });

    let started, resume;
    const waiting = new Promise(r => { started = r; });
    pause = { started, until: new Promise(r => { resume = r; }) };
    const id = randomUUID();
    const processing = send(player, id, settings.version);
    const pending = await Promise.race([waiting.then(() => null), processing]);
    assert.equal(pending, null, pending?.body);
    try {
      assert.equal((await status(id, player.cookie)).json().state, "processing");
      assert.equal((await send(player, id, settings.version)).json().state, "processing");
      code(await send(player, randomUUID(), settings.version), 409, "VOICE_BUSY");
      // 40 Credit in the wallet minus a 7 Credit hold cannot buy the 35 Credit pot.
      code(await call("POST", "/shop/purchase", {
        cookie: player.cookie, payload: { itemId: "flower-pot", idempotencyKey: randomUUID() },
      }), 422, "NOT_ENOUGH_CREDITS");
    } finally {
      resume();
      pause = null;
    }
    const first = (await processing).json();
    assert.equal(first.credits, 7, JSON.stringify(first));
    assert.equal(first.hasAudio, true);
    assert.equal(await snapshot(player.id), 33);
    assert.deepEqual((await send(player, id, settings.version)).json(), first);
    code(await send(player, id, settings.version, mp4, teacher, "audio/mp4"), 409, "VOICE_ID_MISMATCH");
    assert.deepEqual(calls, { asr: 1, llm: 1, tts: 1 });
    code(await status(id, operator.cookie), 404);
    const audio = await call("GET", `/voice-chat/turns/${id}/audio`, { cookie: player.cookie });
    assert.deepEqual(audio.rawPayload, wave);
    code(await call("GET", `/voice-chat/turns/${id}/audio`, { cookie: operator.cookie }), 404);
    assert.equal((await send(player, randomUUID(), settings.version, longClip)).json().state, "failed");
    assert.equal(calls.asr, 1);
    recognition = "…";
    assert.equal((await send(player, randomUUID(), settings.version)).json().state, "failed");
    recognition = "你好";
    failTts = true;
    const text = (await send(player, randomUUID(), settings.version, mp4, teacher, "audio/mp4")).json();
    assert.equal(text.state, "text", JSON.stringify(text));
    assert.equal(text.credits, 0);
    assert.equal(await snapshot(player.id), 33);

    failTts = false;
    process.env.SPEAKING_ENTITIES_ENABLED = "true";
    const npc = (await send(player, randomUUID(), settings.version, clip, { kind: "npc", speakerId: "species:fox" })).json();
    assert.equal(npc.credits, 7, JSON.stringify(npc));
    code(await send(player, randomUUID(), settings.version), 422, "VOICE_DAILY_LIMIT");
    const ledger = await pool.query("SELECT delta FROM credit_ledger WHERE user_id=$1 AND kind='voice_chat'", [player.id]);
    assert.deepEqual(ledger.rows.map(row => row.delta), [-7, -7]);
    await pool.query("UPDATE voice_chat_turns SET result_until=now()-interval '1 second' WHERE id=$1", [id]);
    const expired = (await status(id, player.cookie)).json();
    assert.equal(expired.hasAudio, false);
    assert.equal(expired.credits, 7);

    const family = (cookie, enabled, dailyLimit) => call("PUT", "/voice-chat/family", { cookie, payload:{enabled,dailyLimit} });
    code(await family(player.cookie, false, 7), 200);
    code(await family(player.cookie, true, 14), 403, "VOICE_REAUTH_REQUIRED");
    const signedAgain = await login(name);
    assert.equal(signedAgain.id, player.id);
    code(await family(signedAgain.cookie, true, 14), 200);
    const raised = (await toggle(operator.cookie, {
      enabled: true, price: 7, dailyLimit: 50, version: settings.version,
    })).json();
    code(await family(signedAgain.cookie, true, null), 403, "VOICE_REAUTH_REQUIRED");
    const reauthenticated = await login(name);
    code(await family(reauthenticated.cookie, true, null), 200);
    const cancelId = randomUUID();
    const waitingCancel = new Promise(r => { started = r; });
    pause = { started, until: new Promise(r => { resume = r; }) };
    const cancelledRequest = send(reauthenticated, cancelId, raised.version);
    try {
      const early = await Promise.race([waitingCancel.then(() => null), cancelledRequest]);
      assert.equal(early, null, early?.body);
      const cancelled = await call("DELETE", `/voice-chat/turns/${cancelId}`, { cookie: reauthenticated.cookie });
      assert.equal(cancelled.json().state, "cancelled");
    } finally {
      resume();
      pause = null;
    }
    assert.equal((await cancelledRequest).json().state, "cancelled");
    assert.equal(await snapshot(player.id), 26);
    const disabled = await toggle(operator.cookie, { enabled:false, price:7, dailyLimit:14, version:raised.version });
    code(disabled,200);
    code(await send(signedAgain, randomUUID(), disabled.json().version), 503, "VOICE_UNAVAILABLE");
  } finally {
    if (flagBefore === undefined) delete process.env.SPEAKING_ENTITIES_ENABLED;
    else process.env.SPEAKING_ENTITIES_ENABLED = flagBefore;
    await pool.query("DELETE FROM voice_chat_settings_history WHERE version > $1", [original.version]);
    await pool.query(
      "UPDATE voice_chat_settings SET enabled=$1,price=$2,daily_limit=$3,version=$4,updated_by=$5,updated_at=$6",
      [original.enabled, original.price, original.daily_limit, original.version, original.updated_by, original.updated_at],
    );
    await app.close();
    upstream.close();
    await pool.end();
  }
});
