// Anonymous, read-only checks against the exact staged Web release.
import assert from "node:assert/strict";
import { readFile, readdir, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { chromium, expect } from "@playwright/test";
const release = process.argv[2];
if (!release) throw Error("Pass the verified local Web release directory");
const origin = process.env.ISLAND_ORIGIN ?? "https://island.joyhouse.chat";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const index = await readFile(`${release}/web/index.html`, "utf8");
for (const path of ["/island", "/library", "/learn"]) {
  const response = await fetch(origin + path);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), index);
}
for (const match of index.matchAll(/(?:src|href)="(\/assets\/[^\"]+)"/g)) {
  const path = match[1];
  const response = await fetch(origin + path);
  assert.equal(response.status, 200);
  assert.equal(hash(Buffer.from(await response.arrayBuffer())), hash(await readFile(`${release}/web${path}`)));
}
// Lazy scripts include workers. A browser refuses a module script or worker
// that is not served as JavaScript, and a host may follow nginx's default
// MIME table, which has no entry for .mjs.
for (const name of (await readdir(`${release}/web/assets`)).filter((n) => /\.m?js$/.test(n)).sort()) {
  const response = await fetch(`${origin}/assets/${name}`);
  assert.equal(response.status, 200, name);
  assert.match(response.headers.get("content-type") ?? "", /javascript/, name);
}
console.log("Every script asset is served as JavaScript");
const sourcePath = "/source/island-open-20261021.tar.gz";
const source = await fetch(origin + sourcePath);
assert.equal(source.status, 200);
assert.equal(hash(Buffer.from(await source.arrayBuffer())), hash(await readFile(`${release}/web${sourcePath}`)));
await mkdir(".local", { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const [name, width, height, touch] of [["desktop", 1440, 1000, false], ["mobile", 390, 844, true]]) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch });
    const page = await context.newPage();
    const errors = [], writes = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (r.url().includes("/api/worlds") && ["POST", "PUT", "PATCH", "DELETE"].includes(r.method())) writes.push(r.method());
    });
    await page.goto(origin + "/library");
    // The dock of a room opens its palette; 建造 there is the block mode.
    await page
      .getByRole("navigation", { name: "全场景主菜单" })
      .getByRole("button", { name: "布置", exact: true })
      .click();
    await page.getByRole("button", { name: "建造", exact: true }).click();
    const panel = page.getByLabel("建造与整理");
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("button", { name: "石块", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "装置", exact: true }).click();
    await panel.getByRole("button", { name: "展开物件与说明", exact: true }).click();
    await panel.getByRole("button", { name: "告示牌", exact: true }).click();
    await expect(panel.locator(".item-preview canvas")).toBeVisible();
    await page.screenshot({ path: `.local/device-hotfix-production-${name}.png` });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    await context.close();
    console.log(`Verified ${name}: build/device controls, preview, no overflow, page errors or world writes`);
  }
} finally {
  await browser.close();
}
console.log("Verified live HTML, entry assets and corresponding client source archive hashes");
