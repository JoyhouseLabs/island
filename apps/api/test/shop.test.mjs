import {
  parseWechatXml,
  signWechatV2,
  verifyWechatV2,
  wechatXml,
} from "../dist/payments/wechat-pay-v2.js";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  randomUUID,
  generateKeyPairSync,
  createCipheriv,
  sign,
  verify,
} from "node:crypto";
import pg from "pg";
import { createApplication } from "../dist/app.js";
import { verifyWechat, decryptWechat } from "../dist/payments/wechat-pay.js";
import { migrateTestDatabase } from "../../../scripts/migrate-test-database.mjs";
import { furniturePlacementError } from "../../../open/packages/world-core/dist/index.js";
const url = process.env.TEST_DATABASE_URL;
if (!url || !new URL(url).pathname.endsWith("_test"))
  throw Error("test database required");
const pool = new pg.Pool({ connectionString: url });
const merchant = generateKeyPairSync("rsa", { modulusLength: 2048 }),
  gateway = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = (k) => k.export({ type: "spki", format: "pem" });
const wx = {
  appId: "wx123456",
  mchId: "1234567890",
  serial: "AABBCC",
  privateKey: merchant.privateKey.export({ type: "pkcs8", format: "pem" }),
  apiV3Key: "12345678901234567890123456789012",
  publicKeys: { PUB_KEY_ID_123: pem(gateway.publicKey) },
  notifyUrl: "https://example.invalid/api/credits/wechat/notify",
  h5: true,
  packs: [{ id: "test", credits: 1000, amountFen: 1000 }],
};
const origin = "http://localhost:5178",
  adminOrigin = "http://localhost:5179";
let app, http;
const oldFetch = globalThis.fetch,
  payments = new Map();
let corruptResponse = false,
  failPrepay = false;
function signed(raw) {
  const time = String(Math.floor(Date.now() / 1000)),
    nonce = randomUUID();
  return {
    "wechatpay-timestamp": time,
    "wechatpay-nonce": nonce,
    "wechatpay-serial": "PUB_KEY_ID_123",
    "wechatpay-signature": sign(
      "RSA-SHA256",
      Buffer.from(`${time}\n${nonce}\n${raw}\n`),
      gateway.privateKey,
    ).toString("base64"),
  };
}
function paymentData(row) {
  return {
    appid: row.appid,
    mchid: row.mchid,
    out_trade_no: row.out_trade_no,
    transaction_id:
      row.transaction_id ??
      "420000" +
        String(Date.now()) +
        String(Math.floor(Math.random() * 1e8)).padStart(8, "0"),
    trade_type: row.channel.toUpperCase(),
    trade_state: row.trade_state ?? "SUCCESS",
    success_time: new Date().toISOString(),
    amount: row.amount,
  };
}
function notification(data, eventId = randomUUID()) {
  const nonce = "123456789012",
    aad = "transaction",
    cipher = createCipheriv(
      "aes-256-gcm",
      Buffer.from(wx.apiV3Key),
      Buffer.from(nonce),
    );
  cipher.setAAD(Buffer.from(aad));
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(data)),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64");
  const body = {
    id: eventId,
    event_type: "TRANSACTION.SUCCESS",
    resource_type: "encrypt-resource",
    resource: {
      original_type: "transaction",
      algorithm: "AEAD_AES_256_GCM",
      ciphertext,
      nonce,
      associated_data: aad,
    },
  };
  const raw = JSON.stringify(body, null, 2);
  return { raw, headers: signed(raw) };
}
const request = (cookie, method, path, payload, extra = {}) =>
  http.inject({
    method,
    url: `/api${path}`,
    headers: { origin, ...(cookie ? { cookie } : {}), ...extra },
    ...(payload !== undefined ? { payload } : {}),
  });
async function user(prefix = "shop") {
  const r = await request(null, "POST", "/auth/development", {
    name: `${prefix}_${randomUUID().slice(0, 8)}`,
  });
  assert.equal(r.statusCode, 201);
  return { cookie: r.headers["set-cookie"].split(";")[0], id: r.json().id };
}
async function recharge(u) {
  const r = await request(u.cookie, "POST", "/credits/recharges", {
    packId: "test",
    channel: "native",
    idempotencyKey: randomUUID(),
  });
  assert.equal(r.statusCode, 200, r.body);
  return r.json();
}
async function payOrder(r) {
  const data = { ...paymentData(payments.get(r.id)), trade_state: "SUCCESS" };
  const n = notification(data);
  const result = await http.inject({
    method: "POST",
    url: "/api/credits/wechat/notify",
    headers: { ...n.headers, "content-type": "application/json" },
    payload: n.raw,
  });
  assert.equal(result.statusCode, 204, result.body);
  return data;
}
async function funded() {
  const u = await user();
  await payOrder(await recharge(u));
  return u;
}
function spot(w, id, itemId = "oak-chair") {
  for (let x = -100; x < 100; x += 3)
    for (let z = -60; z < 90; z += 3) {
      const f = { id, itemId, x, z, rotation: 0 };
      if (!furniturePlacementError(w, f)) return f;
    }
  throw Error("no position");
}
const caps = ["constructionV1", "devicesV1", "sceneContentV1", "furnitureV1"];
const patch = (w, ops) => ({
  baseRevision: w.revision,
  deviceId: randomUUID(),
  idempotencyKey: randomUUID(),
  capabilities: caps,
  operations: ops,
});
before(async () => {
  await migrateTestDatabase(pool);
  globalThis.fetch = async (input, init) => {
    const u = new URL(String(input));
    assert.equal(u.origin, "https://api.mch.weixin.qq.com");
    if (u.pathname.startsWith("/pay/")) {
      const p = parseWechatXml(init.body);
      verifyWechatV2(wx, p);
      let result = {
        appid: wx.appId,
        mch_id: wx.mchId,
        return_code: "SUCCESS",
        result_code: "SUCCESS",
        nonce_str: randomUUID(),
        sign_type: "HMAC-SHA256",
      };
      if (u.pathname.endsWith("unifiedorder")) {
        payments.set(p.out_trade_no, {
          ...p,
          out_trade_no: p.out_trade_no,
          channel: p.trade_type === "NATIVE" ? "native" : "h5",
          mchid: p.mch_id,
          amount: { total: Number(p.total_fee), currency: "CNY" },
          trade_state: "NOTPAY",
        });
        result = {
          ...result,
          code_url: `weixin://wxpay/bizpayurl?pr=${p.out_trade_no}`,
          mweb_url:
            "https://wx.tenpay.com/cgi-bin/mmpayweb-bin/checkmweb?prepay_id=test",
        };
      } else if (u.pathname.endsWith("orderquery")) {
        const row = payments.get(p.out_trade_no);
        result = {
          ...result,
          ...row,
          total_fee: String(row.amount.total),
          fee_type: "CNY",
          time_end: "20261022193000",
          transaction_id: row.transaction_id ?? "42000000000000000000000099",
        };
        delete result.amount;
        delete result.channel;
        delete result.mchid;
      }
      return new Response(
        wechatXml({ ...result, sign: signWechatV2(result, wx.apiKey) }).replaceAll("><", ">\n  <"),
        { status: 200, headers: { "content-type": "text/xml" } },
      );
    }
    const a = Object.fromEntries(
      [
        ...init.headers.Authorization.matchAll(
          /(mchid|nonce_str|timestamp|serial_no|signature)="([^"]+)"/g,
        ),
      ].map((m) => [m[1], m[2]]),
    );
    assert.equal(a.mchid, wx.mchId);
    assert.ok(
      verify(
        "RSA-SHA256",
        Buffer.from(
          `${init.method}\n${u.pathname + u.search}\n${a.timestamp}\n${a.nonce_str}\n${init.body ?? ""}\n`,
        ),
        merchant.publicKey,
        Buffer.from(a.signature, "base64"),
      ),
    );
    let data,
      status = 200;
    if (
      init.method === "POST" &&
      /\/transactions\/(native|h5)$/.test(u.pathname)
    ) {
      const p = JSON.parse(init.body);
      if (!payments.has(p.out_trade_no))
        payments.set(p.out_trade_no, {
          ...p,
          channel: u.pathname.endsWith("h5") ? "h5" : "native",
          trade_state: "NOTPAY",
        });
      if (failPrepay) {
        failPrepay = false;
        throw Error("lost response after gateway created order");
      }
      data = u.pathname.endsWith("h5")
        ? {
            h5_url:
              "https://wx.tenpay.com/cgi-bin/mmpayweb-bin/checkmweb?prepay_id=test",
          }
        : { code_url: `weixin://wxpay/bizpayurl?pr=${p.out_trade_no}` };
    } else {
      const id = u.pathname.split("/")[5],
        row = payments.get(id);
      if (!row) {
        status = 404;
        data = { code: "ORDER_NOT_EXIST" };
      } else if (u.pathname.endsWith("/close")) {
        row.trade_state = "CLOSED";
        data = {};
      } else data = paymentData(row);
    }
    const raw = JSON.stringify(data),
      headers = signed(raw);
    if (corruptResponse) {
      headers["wechatpay-signature"] = "ZmFrZQ==";
      corruptResponse = false;
    }
    return new Response(raw, { status, headers });
  };
  app = await createApplication({
    databaseUrl: url,
    origin,
    origins: [origin, adminOrigin],
    adminOrigins: [adminOrigin],
    adminSubjects: ["shopadmin"],
    production: false,
    devAuth: true,
    port: 0,
    host: "127.0.0.1",
    websiteId: "",
    websiteSecret: "",
    h5Id: "",
    h5Secret: "",
    platformId: "",
    wechatPay: wx,
  });
  http = app.getHttpAdapter().getInstance();
});
after(async () => {
  globalThis.fetch = oldFetch;
  await app?.close();
  await pool.end();
});
test("new Credit wallet is zero; anonymous access, fake prices, insufficient funds and cross-origin writes are denied", async () => {
  const u = await user();
  assert.equal((await request(u.cookie, "GET", "/shop")).json().credits, 0);
  assert.equal((await request(null, "GET", "/shop")).statusCode, 401);
  assert.equal(
    (
      await request(u.cookie, "POST", "/shop/purchase", {
        itemId: "oak-chair",
        idempotencyKey: randomUUID(),
        price: 0,
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (
      await request(u.cookie, "POST", "/shop/purchase", {
        itemId: "oak-chair",
        idempotencyKey: randomUUID(),
      })
    ).statusCode,
    422,
  );
  assert.equal(
    (
      await request(u.cookie, "POST", "/credits/recharges", {
        packId: "test",
        channel: "native",
        idempotencyKey: randomUUID(),
        amountFen: 1,
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (
      await request(
        u.cookie,
        "POST",
        "/credits/recharges",
        {},
        { origin: "https://evil.invalid" },
      )
    ).statusCode,
    403,
  );
  assert.deepEqual(
    (await request(u.cookie, "GET", "/credits/history")).json().ledger,
    [],
  );
});
test("signed encrypted callback grants exactly once, records receipt and rejects forged signatures, altered amounts and replay timestamps", async () => {
  const u = await user(),
    r = await recharge(u);
  const data = { ...paymentData(payments.get(r.id)), trade_state: "SUCCESS" };
  const wrong = notification({
    ...data,
    amount: { total: 1, currency: "CNY" },
  });
  assert.equal(
    (
      await http.inject({
        method: "POST",
        url: "/api/credits/wechat/notify",
        headers: { ...wrong.headers, "content-type": "application/json" },
        payload: wrong.raw,
      })
    ).statusCode,
    400,
  );
  const n = notification(data),
    headers = { ...n.headers, "content-type": "application/json" };
  assert.equal(
    (
      await http.inject({
        method: "POST",
        url: "/api/credits/wechat/notify",
        headers: { ...headers, "wechatpay-signature": "ZmFrZQ==" },
        payload: n.raw,
      })
    ).statusCode,
    400,
  );
  const results = await Promise.all(
    Array.from({ length: 3 }, () =>
      http.inject({
        method: "POST",
        url: "/api/credits/wechat/notify",
        headers,
        payload: n.raw,
      }),
    ),
  );
  results.forEach((r) => assert.equal(r.statusCode, 204, r.body));
  assert.equal((await request(u.cookie, "GET", "/shop")).json().credits, 1000);
  const h = (await request(u.cookie, "GET", "/credits/history")).json();
  assert.equal(h.ledger.length, 1);
  assert.equal(h.recharges[0].transactionId, data.transaction_id);
  assert.throws(() =>
    verifyWechat(
      wx,
      { ...n.headers, "wechatpay-timestamp": "1000000000" },
      n.raw,
    ),
  );
  assert.throws(() =>
    verifyWechat(
      wx,
      { ...n.headers, "wechatpay-serial": "PUB_KEY_ID_999" },
      n.raw,
    ),
  );
  assert.throws(() =>
    decryptWechat(wx, {
      ...JSON.parse(n.raw),
      resource: { ...JSON.parse(n.raw).resource, ciphertext: "tampered" },
    }),
  );
});
test("purchase retries, concurrency and long-lived receipts preserve exact debit and immutable purchase ledger", async () => {
  const u = await funded(),
    p = { itemId: "oak-chair", idempotencyKey: randomUUID() };
  const results = await Promise.all(
    Array.from({ length: 4 }, () =>
      request(u.cookie, "POST", "/shop/purchase", p),
    ),
  );
  results.forEach((r) => assert.equal(r.statusCode, 200, r.body));
  assert.equal(new Set(results.map((r) => r.json().instanceId)).size, 1);
  assert.equal((await request(u.cookie, "GET", "/shop")).json().credits, 940);
  assert.equal(
    (
      await request(u.cookie, "POST", "/shop/purchase", {
        ...p,
        itemId: "oak-table",
      })
    ).statusCode,
    409,
  );
  // Older inventory code prunes after 20 operations; monetary receipts must survive.
  for (let i = 0; i < 21; i++)
    assert.equal(
      (
        await request(u.cookie, "POST", "/shop/purchase", {
          itemId: "flower-pot",
          idempotencyKey: randomUUID(),
        })
      ).statusCode,
      200,
    );
  assert.equal(
    (await request(u.cookie, "POST", "/shop/purchase", p)).json().state.credits,
    205,
  );
  const h = (await request(u.cookie, "GET", "/credits/history")).json();
  assert.equal(h.purchases.length, 20);
  assert.equal(h.hasMore, true);
  const next = (
    await request(u.cookie, "GET", "/credits/history?page=1")
  ).json();
  assert.equal(next.purchases.length, 2);
  const other = await user();
  assert.equal(
    (await request(other.cookie, "GET", "/credits/history")).json().purchases
      .length,
    0,
  );
});
test("competing purchases cannot overspend and balance equals ledger sum", async () => {
  const u = await funded();
  const r = await Promise.all(
    Array.from({ length: 8 }, () =>
      request(u.cookie, "POST", "/shop/purchase", {
        itemId: "mint-sofa",
        idempotencyKey: randomUUID(),
      }),
    ),
  );
  assert.equal(r.filter((v) => v.statusCode === 200).length, 5);
  assert.equal(r.filter((v) => v.statusCode === 422).length, 3);
  const state = (await request(u.cookie, "GET", "/shop")).json();
  assert.equal(state.credits, 100);
  assert.equal(state.items.length, 5);
  const h = (await request(u.cookie, "GET", "/credits/history")).json();
  assert.equal(
    h.ledger.reduce((n, l) => n + l.delta, 0),
    state.credits,
  );
});
test("lost prepay response retries same order; signed query reconciles a missed callback and cross-user queries fail", async () => {
  const u = await user(),
    p = { packId: "test", channel: "native", idempotencyKey: randomUUID() };
  failPrepay = true;
  assert.equal(
    (await request(u.cookie, "POST", "/credits/recharges", p)).statusCode,
    502,
  );
  const r = (await request(u.cookie, "POST", "/credits/recharges", p)).json();
  assert.ok(r.payUrl);
  assert.equal(
    (await request(u.cookie, "GET", "/credits/history")).json().recharges
      .length,
    1,
  );
  assert.equal(
    (
      await request(u.cookie, "POST", "/credits/recharges", {
        ...p,
        channel: "h5",
      })
    ).statusCode,
    409,
  );
  const other = await user();
  assert.equal(
    (
      await request(
        other.cookie,
        "POST",
        `/credits/recharges/${r.id}/check`,
        {},
      )
    ).statusCode,
    404,
  );
  payments.get(r.id).trade_state = "SUCCESS";
  const checked = await request(
    u.cookie,
    "POST",
    `/credits/recharges/${r.id}/check`,
    {},
  );
  assert.equal(checked.statusCode, 200, checked.body);
  assert.equal(checked.json().status, "PAID");
  assert.equal((await request(u.cookie, "GET", "/shop")).json().credits, 1000);
  corruptResponse = true;
  assert.equal(
    (
      await request(u.cookie, "POST", "/credits/recharges", {
        ...p,
        idempotencyKey: randomUUID(),
      })
    ).statusCode,
    502,
  );
});
test("furniture cannot be forged, copied between islands, reassigned or silently lost by older clients; storage returns it", async () => {
  const u = await funded(),
    other = await funded();
  const buy = (
    await request(u.cookie, "POST", "/shop/purchase", {
      itemId: "oak-chair",
      idempotencyKey: randomUUID(),
    })
  ).json();
  const a = (await request(u.cookie, "POST", "/worlds", { seed: 42 })).json(),
    b = (await request(u.cookie, "POST", "/worlds", { seed: 42 })).json();
  const f = spot(a.snapshot, buy.instanceId),
    op = { op: "furniture.put", id: f.id, value: f };
  const otherWorld = (
    await request(other.cookie, "POST", "/worlds", { seed: 42 })
  ).json();
  assert.equal(
    (
      await request(
        other.cookie,
        "PUT",
        `/worlds/${otherWorld.id}`,
        patch(otherWorld, [op]),
      )
    ).statusCode,
    403,
  );
  const results = await Promise.all([
    request(u.cookie, "PUT", `/worlds/${a.id}`, patch(a, [op])),
    request(u.cookie, "PUT", `/worlds/${b.id}`, patch(b, [op])),
  ]);
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 422]);
  const saved = results.find((r) => r.statusCode === 200).json(),
    unused = saved.id === a.id ? b : a;
  const old = patch(saved, [{ op: "rename", name: "旧客户端" }]);
  old.capabilities = caps.slice(0, 3);
  assert.equal(
    (await request(u.cookie, "PUT", `/worlds/${saved.id}`, old)).statusCode,
    409,
  );
  const lease = (
    await request(u.cookie, "POST", `/worlds/${unused.id}/lease`, {
      deviceId: old.deviceId,
    })
  ).json();
  const replacement = { ...unused.snapshot, furniture: [f] };
  assert.equal(
    (
      await request(u.cookie, "PUT", `/worlds/${unused.id}`, {
        ...patch(unused, [{ op: "replace", snapshot: replacement }]),
        deviceId: old.deviceId,
        leaseToken: lease.token,
      })
    ).statusCode,
    422,
  );
  const changed = { ...f, itemId: "mint-sofa" };
  assert.equal(
    (
      await request(
        u.cookie,
        "PUT",
        `/worlds/${saved.id}`,
        patch(saved, [{ ...op, value: changed }]),
      )
    ).statusCode,
    403,
  );
  const stored = await request(
    u.cookie,
    "PUT",
    `/worlds/${saved.id}`,
    patch(saved, [{ op: "furniture.put", id: f.id, value: null }]),
  );
  assert.equal(stored.statusCode, 200, stored.body);
  assert.equal(
    (await request(u.cookie, "GET", "/shop")).json().items[0].worldId,
    null,
  );
  const transfer = await request(
    u.cookie,
    "PUT",
    `/worlds/${unused.id}`,
    patch(unused, [op]),
  );
  assert.equal(transfer.statusCode, 200, transfer.body);
  const undo = await request(
    u.cookie,
    "PUT",
    `/worlds/${saved.id}`,
    patch(stored.json(), [op]),
  );
  assert.equal(undo.statusCode, 422);
  assert.equal(
    (await request(u.cookie, "GET", `/worlds/${unused.id}`)).json().snapshot
      .furniture[0].id,
    f.id,
  );
});
test("H5 is explicit and administrator records require both role and admin origin", async () => {
  const u = await user();
  const r = await request(u.cookie, "POST", "/credits/recharges", {
    packId: "test",
    channel: "h5",
    idempotencyKey: randomUUID(),
  });
  assert.equal(r.statusCode, 200, r.body);
  assert.match(r.json().payUrl, /^https:\/\/wx.tenpay.com/);
  assert.equal(
    (
      await request(u.cookie, "GET", `/admin/credits/${u.id}`, undefined, {
        origin: adminOrigin,
      })
    ).statusCode,
    403,
  );
  const admin = await request(null, "POST", "/auth/development", {
    name: "shopadmin",
  });
  const cookie = admin.headers["set-cookie"].split(";")[0];
  assert.equal(
    (await request(cookie, "GET", `/admin/credits/${u.id}`)).statusCode,
    403,
  );
  assert.equal(
    (
      await request(cookie, "GET", `/admin/credits/${u.id}`, undefined, {
        origin: adminOrigin,
      })
    ).statusCode,
    200,
  );
});

test("existing V2 merchant configuration supports signed Native/H5 orders and verified idempotent XML callbacks", async () => {
  wx.version = "v2";
  wx.apiKey = "0123456789abcdef0123456789abcdef";
  try {
    const u = await user(),
      r = await recharge(u);
    const fields = {
      appid: wx.appId,
      mch_id: wx.mchId,
      return_code: "SUCCESS",
      result_code: "SUCCESS",
      nonce_str: randomUUID(),
      out_trade_no: r.id,
      transaction_id: "420000" + String(Date.now()),
      trade_type: "NATIVE",
      total_fee: "1000",
      fee_type: "CNY",
      time_end: "20261022193000",
      sign_type: "HMAC-SHA256",
    };
    const payload = wechatXml({
      ...fields,
      sign: signWechatV2(fields, wx.apiKey),
    });
    const call = (raw) =>
      http.inject({
        method: "POST",
        url: "/api/credits/wechat/v2/notify",
        headers: { "content-type": "text/xml" },
        payload: raw,
      });
    assert.equal((await call(payload.replace("1000", "1"))).statusCode, 400);
    for (let i = 0; i < 2; i++) {
      const result = await call(i === 0 ? payload.replaceAll("><", ">\n  <") : payload);
      assert.equal(result.statusCode, 200, result.body);
      assert.match(result.body, /SUCCESS/);
    }
    assert.equal(
      (await request(u.cookie, "GET", "/shop")).json().credits,
      1000,
    );
    assert.equal(
      (await request(u.cookie, "GET", "/credits/history")).json().ledger.length,
      1,
    );
    assert.throws(() =>
      parseWechatXml(
        "<!DOCTYPE xml [<!ENTITY a SYSTEM 'file:///etc/passwd'>]><xml><a>&a;</a></xml>",
      ),
    );
    assert.throws(() =>
      parseWechatXml(
        "<xml><total_fee>1</total_fee><total_fee>1000</total_fee></xml>",
      ),
    );
    const h = await request(u.cookie, "POST", "/credits/recharges", {
      packId: "test",
      channel: "h5",
      idempotencyKey: randomUUID(),
    });
    assert.equal(h.statusCode, 200, h.body);
    const data = payments.get(h.json().id);
    data.trade_state = "SUCCESS";
    data.transaction_id = "420000" + String(Date.now()) + "1";
    const check = await request(
      u.cookie,
      "POST",
      `/credits/recharges/${h.json().id}/check`,
      {},
    );
    assert.equal(check.statusCode, 200, check.body);
    assert.equal(check.json().status, "PAID");
    assert.equal(
      (await request(u.cookie, "GET", "/shop")).json().credits,
      2000,
    );
  } finally {
    delete wx.version;
    delete wx.apiKey;
  }
});

test("V2 XML accepts layout whitespace without changing signed field values or accepting mixed content", () => {
  const c = { ...wx, apiKey: "0123456789abcdef0123456789abcdef" };
  const fields = { appid: wx.appId, mch_id: wx.mchId, body: " keep field spaces ", sign_type: "HMAC-SHA256" };
  const xml = wechatXml({ ...fields, sign: signWechatV2(fields, c.apiKey) }).replaceAll("><", ">\n\t<");
  const parsed = parseWechatXml(xml);
  assert.equal(parsed.body, fields.body);
  assert.equal(Object.hasOwn(parsed, "#text"), false);
  verifyWechatV2(c, parsed);
  assert.throws(() => parseWechatXml(xml.replace("<xml>", "<xml>unexpected")));
  assert.throws(() => parseWechatXml("<xml>\n<total_fee>1</total_fee>\n<total_fee>2</total_fee>\n</xml>"));
  assert.throws(() => parseWechatXml("<xml>\n<total_fee><value>1</value></total_fee>\n</xml>"));
});
