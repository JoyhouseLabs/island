// After building the API, run: node --env-file-if-exists=.env scripts/check-local-glasses.mjs
// Local PostgreSQL with CREATEDB only. Never migrate the caller's database.
// Exercise the actual .ink page and Fastify routes, without glasses hardware.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import vm from "node:vm";
import { createApplication } from "../apps/api/dist/app.js";
import { withLocalDatabases } from "./local-test-databases.mjs";
const sites = new Set();
const ink = await readFile(
  new URL("../open/apps/reading-rokid/pages/reader/index.ink", import.meta.url),
  "utf8",
);
const source = ink
  .match(/<script setup>([\s\S]*?)<\/script>/)[1]
  .replace(/^import .*;$/m, "")
  .replace("export default", "globalThis.page =");
const blocked = [];
globalThis.fetch = async () => {
  blocked.push("provider");
  throw Error("External calls are disabled");
};
// Simulate only the device environment. Send each page request to its own
// Fastify instance and keep storage during an app restart on that device.
const entries = new Map();
function glasses(origin, api) {
  const calls = [];
  function page() {
    const device = vm.runInNewContext(
      source.replace("https://island.joyhouse.chat/api/guided", origin + "/api/guided"),
      {
        localStorage: {
          getItem: (k) => entries.get(k),
          setItem: (k, v) => entries.set(k, v),
          removeItem: (k) => entries.delete(k),
        },
        setInterval() {},
        clearInterval() {},
        setTimeout,
        clearTimeout,
        AbortController,
        speechSynthesis: { cancel() {} },
        SpeechRecognition: class {
          constructor() {
            blocked.push("microphone");
            throw Error("no microphone");
          }
        },
        async fetch(input, init) {
          const u = new URL(input);
          assert.equal(u.origin, origin);
          if (!calls.length) {
            assert.equal(u.pathname,"/api/guided/devices");
            assert(!init.headers.Authorization);
            assert.deepEqual(JSON.parse(init.body),{});
          }
          calls.push(u.pathname);
          const r = await api.inject({
            url: u.pathname,
            method: init.method,
            headers: init.headers,
            payload: init.body,
          });
          return new Response(r.body, {
            status: r.statusCode,
            headers: { "content-type": r.headers["content-type"] },
          });
        },
      },
    );
    device.setData = (patch) => Object.assign(device.data, patch);
    device.onLoad();
    return device;
  }
  return { page, calls };
}
async function site(label, databaseUrl) {
  const origin = "https://" + label + ".island.test";
  const app = await createApplication({
    databaseUrl,
    origin,
    origins: [origin],
    adminSubjects: [],
    adminOrigins: [],
    production: true,
    devAuth: false,
    host: "127.0.0.1",
    port: 0,
    emailAuth: { smtp: null, from: "" },
    websiteId: "",
    websiteSecret: "",
    h5Id: "",
    h5Secret: "",
    platformId: "",
    llm: null,
    aiai: null,
    asr: null,
    guidedVoice: null,
  });
  sites.add(app);
  const api = app.getHttpAdapter().getInstance();
  const email = "class@example.test";
  const signup = await api.inject({
    url: "/api/auth/email/register",
    method: "POST",
    headers: { origin },
    payload: { email, password: randomUUID() },
  });
  assert.equal(signup.statusCode, 201);
  const cookie = []
    .concat(signup.headers["set-cookie"])
    .find((c) => c.startsWith("island_session="))
    .split(";")[0];
  const web = async (method, url, payload) => {
    const r = await api.inject({ url, method, payload, headers: { origin, cookie } });
    assert([200, 201].includes(r.statusCode), url + " " + r.statusCode);
    return r.json();
  };
  const { id: world } = await web("POST", "/api/worlds", { name: "测试家园", seed: 120 });
  const base = "/api/guided/island/" + world;
  const { page, calls } = glasses(origin, api);
  const dev = page();
  await dev.polling;
  assert.match(dev.data.code, /^\d{8}$/);
  const { producer } = await web("POST", base + "/follow", { code: dev.data.code });
  let sequence = 0;
  const report = async (view) => web("PUT", base + "/events", { view, producer, sequence: ++sequence });
  const check = async (device, expected) => {
    await device.tick();
    assert.equal(device.data.paired, true);
    assert.equal(device.current?.world, world);
    assert.equal(device.data.canAsk, false);
    assert.equal(device.data.glassesEnabled, false);
    assert.deepEqual(
      Array.from(device.data.buttons, (b) => b.id),
      ["mapOverview"],
    );
    assert.equal(device.data.screenText, expected);
  };
  const show = async (view) => {
    await report({ facing: null, nearby: null, ...view });
    await check(dev, view.hint);
  };
  await show({ area: "flowerbed", hint: "欢迎回家" + label });
  return { dev, app, api, page, calls, show, report, check, user: signup.json().id };
}
await withLocalDatabases(async (first, second) => {
  try {
    const a = await site("a", first),
      b = await site("b", second);
    assert.notEqual(a.user, b.user);
    for (const [from, to] of [
      [a, b],
      [b, a],
    ]) {
      const status = await to.api.inject({
        method: "GET",
        url: "/api/guided/island/device",
        headers: { authorization: "Bearer " + from.dev.token },
      });
      assert.equal(status.statusCode, 401);
    }
    console.log("PASS A/B separate local accounts, pairings and device sessions");
    await a.show({
      area: "place",
      placeId: "geometry-hall",
      name: "几何王国",
      hint: "看看锥体的底面。",
    });
    await b.show({
      area: "room",
      room: "library",
      reading: { book: "test-book", page: 1 },
      hint: "读一读第一页。",
    });
    await a.check(a.dev, "看看锥体的底面。");
    await a.report(null);
    await a.dev.tick();
    assert.equal(a.dev.data.screenLabel, "等待视野");
    a.dev.onUnload();
    await a.app.close();
    sites.delete(a.app);
    await b.show({
      area: "room",
      room: "library",
      reading: { book: "test-book", page: 2 },
      hint: "翻到第二页。",
    });
    b.dev.onUnload();
    const resumed = b.page();
    await resumed.polling;
    await b.check(resumed, "翻到第二页。");
    assert.equal(resumed.current.view.reading.page, 2);
    await b.report({
      area: "place",
      placeId: "forest-stop",
      name: "林间观察站",
      facing: null,
      nearby: null,
      hint: "比较两片翅膀。",
    });
    await b.check(resumed, "比较两片翅膀。");
    resumed.onUnload();
    for (const s of [a, b]) {
      assert.equal(s.calls.filter((p) => p === "/api/guided/devices").length, 1);
      assert(s.calls.every((p) => p === "/api/guided/devices" || p === "/api/guided/island/device"));
    }
    assert.deepEqual(blocked, []);
    console.log(
      "PASS glasses page: shared pairing across rooms, reading pages and place hints, no model, call or mic, restored after restart, B independent of A",
    );
  } finally {
    await Promise.all([...sites].map((app) => app.close()));
  }
});
