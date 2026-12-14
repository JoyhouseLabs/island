// Run after pnpm build:shared. No game API, credentials or database required.
import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { preview } from "../open/apps/web/preview-server.mjs";
import { readDirectory } from "../open/packages/pack-tools/archive.mjs";

const sample = fileURLToPath(
  new URL("../open/examples/bridge-lab/", import.meta.url),
);
const server = await preview(() => readDirectory(sample));
const origin = "http://127.0.0.1:" + server.address().port;
let browser;
try {
  browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHANNEL || "chrome",
  });
  for (const width of [1360, 390, 320]) {
    const touch = width < 500;
    const page = await browser.newPage({
      viewport: { width, height: 840 },
      hasTouch: touch,
      reducedMotion: touch ? "reduce" : "no-preference",
    });
    const errors = [];
    page.setDefaultTimeout(15000);
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (!r.url().startsWith("data:") && new URL(r.url()).origin !== origin)
        errors.push("External request " + r.url());
    });
    await page.goto(origin);
    const press = async (name) => {
      const b = page.getByRole("button", {
        name,
        exact: typeof name === "string",
      });
      if (touch) await b.tap();
      else await b.click();
    };
    const status = page.getByRole("status");
    await expect(page.locator("canvas")).toBeVisible();
    if (!touch) {
      await page.keyboard.press("ArrowDown");
      await expect(status).toHaveText("草地高度 0 米");
      await press(/木桥中央/);
      await expect(
        page.getByRole("button", { name: "取消行走" }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(status).toHaveText("草地高度 0 米");
    }
    for (const [label, title, height] of [
      ["桥下小径", "桥下为什么凉快？", 0],
      ["木桥中央", "立体形状实验室", 3],
      ["小屋一层", "量一量层高", 0],
      ["小屋二层", "换个角度画地图", 3],
    ]) {
      await press(new RegExp(label));
      const here = () =>
        expect(status).toHaveText(label + "高度 " + height + " 米", {
          timeout: 18000,
        });
      await here();
      await press(title);
      await expect(page.getByLabel("选择课程")).toHaveCount(0);
      if (label === "木桥中央") {
        await expect(page.locator("canvas")).toBeVisible();
        await press("圆锥");
        await press("底面");
        await expect(
          page.getByRole("button", { name: "底面", exact: true }),
        ).toHaveAttribute("aria-pressed", "true");
        await press("结束试玩");
        await press("回到场景");
      } else await press("返回原位");
      await here();
      assert(
        await page.evaluate(() => document.body.scrollWidth <= innerWidth),
      );
    }
    await press("模拟回主岛");
    await press("重新进入");
    await expect(status).toHaveText("林间入口高度 0 米");
    assert.deepEqual(errors, []);
    console.log(
      width,
      "px",
      touch ? "touch / reduced motion" : "keyboard / mouse",
      "passed",
    );
    await page.close();
  }
} finally {
  await browser?.close();
  server.close();
}
