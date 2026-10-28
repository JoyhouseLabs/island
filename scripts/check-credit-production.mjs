// Public smoke checks; never create a session, recharge, payment, or game save.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const release = process.argv[2];
if (!release) throw new Error("Pass the verified local release directory");
const game = process.env.ISLAND_ORIGIN ?? "https://island.joyhouse.chat", admin = "https://joy-admin.joyhouse.chat";
const packs = [6, 18, 30].map(yuan => ({ id: `credit-${yuan}`, credits: yuan * 100, amountFen: yuan * 100 }));
const hash = value => createHash("sha256").update(value).digest("hex");
for (const [origin, directory, path] of [[game, "web", "/island"], [admin, "admin", "/credits"]]) {
  const index = await readFile(`${release}/${directory}/index.html`, "utf8");
  const page = await fetch(origin + path);
  assert.equal(page.status, 200); assert.equal(await page.text(), index);
  for (const match of index.matchAll(/(?:src|href)="(\/assets\/[^\"]+)"/g)) {
    const asset = match[1], response = await fetch(origin + asset);
    assert.equal(response.status, 200);
    assert.equal(hash(Buffer.from(await response.arrayBuffer())), hash(await readFile(`${release}/${directory}${asset}`)));
  }
  const response = await fetch(origin + "/api/credits/options");
  assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { enabled: true, h5: false, packs });
  const auth = await (await fetch(origin + "/api/auth/config")).json();
  assert.equal(auth.development, false); assert.equal(auth.joyhouse, true);
  console.log("Verified deployed assets, price packs, production auth:", origin);
}
const catalog = await (await fetch(game + "/api/shop/catalog")).json();
assert.equal(catalog.items.length, 12);
for (const path of ["/api/shop", "/api/credits/history"]) assert.equal((await fetch(game + path)).status, 401);
for (const path of ["/api/shop/purchase", "/api/credits/recharges"]) {
  assert.equal((await fetch(game + path, { method: "POST", headers: { Origin: game, "Content-Type": "application/json" }, body: "{}" })).status, 401);
  assert.equal((await fetch(game + path, { method: "POST", headers: { Origin: "https://untrusted.invalid", "Content-Type": "application/json" }, body: "{}" })).status, 403);
}
assert.equal((await fetch(admin + "/api/admin/credits/00000000-0000-4000-8000-000000000000", { headers: { Origin: admin } })).status, 401);
const invalidNotify = await fetch(game + "/api/credits/wechat/v2/notify", { method: "POST", headers: { "Content-Type": "text/xml" }, body: "<xml><return_code>SUCCESS</return_code></xml>" });
assert.equal(invalidNotify.status, 400); assert.match(await invalidNotify.text(), /FAIL/);
console.log("12-item catalog; private wallet/history; denied anonymous writes, untrusted origins and unsigned callback.");
