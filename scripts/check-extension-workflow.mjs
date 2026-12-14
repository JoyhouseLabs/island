import { localWish } from "../open/packages/pack-tools/wish.mjs";
// Local-only browser acceptance. Build the API and admin console first.
import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { initialize, createHub } from "../apps/hub/server.mjs";
import { preview } from "../open/apps/web/preview-server.mjs";
import {
  readDirectory,
  buildArchive,
  inspectArchive,
  preflightFlatMap,
} from "../open/packages/pack-tools/archive.mjs";
import { withLocalDatabases } from "./local-test-databases.mjs";

const root = await mkdtemp(join(tmpdir(), "island-market-"));
const browser = await chromium.launch({ channel: "chrome" });
const errors = [];
const p = await browser.newPage({ viewport: { width: 1360, height: 960 } });
p.on("pageerror", (e) => errors.push(e.message));
p.on("dialog", (d) =>
  d.type() === "prompt" ? d.accept("本地试用，已核对示例内容") : d.accept(),
);
p.setDefaultTimeout(12000);
const button = (name, page = p) =>
  page.getByRole("button", { name, exact: true }).click();
const shot = async (name) => {
  if (!process.env.EXTENSION_SHOTS) return;
  await mkdir(process.env.EXTENSION_SHOTS, { recursive: true });
  await p.screenshot({
    path: join(process.env.EXTENSION_SHOTS, name + ".png"),
  });
};
const stop = async (server) => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
};
const hubDir = join(root, "hub");
initialize(hubDir, "school", "island");
const hub = createHub(hubDir);
await new Promise((resolve) => hub.listen(0, "127.0.0.1", resolve));
const hubUrl = "http://127.0.0.1:" + hub.address().port;
const cfg = JSON.parse(await readFile(join(hubDir, "credentials.json")));
const [source] = JSON.parse(await readFile(join(hubDir, "site.json")));
source.url = hubUrl;
const live = process.env.CHECK_LOCAL_WISH === "true";
const service = live ? localWish() : undefined;
if (live && !service)
  throw Error(
    "Set TEXT_PROVIDER=local and ISLAND_WISH_ENABLED=true for a live wish",
  );
async function exerciseWish(spatial, admin = false) {
  const startingScene = await p.getByLabel("场景名称").inputValue();
  await button("许愿生成");
  await button(spatial ? "试试木桥光影" : "试试池塘倒影");
  const dialog = p.getByRole("dialog");
  await button(live ? "AI 生成草稿" : "用模板试做", dialog);
  await expect(dialog.getByText(/通路已校验/)).toBeVisible({ timeout: 35000 });
  await expect(
    dialog.getByRole("button", { name: "采纳到地图" }),
  ).toBeDisabled();
  if (spatial && !admin) {
    await shot(live ? "wish-ai" : "wish-template");
    await button("试玩草稿", dialog);
    await expect(dialog.locator(".space-stage canvas")).toBeVisible();
    await button("去第一站", dialog);
    await expect(dialog.locator(".space-location")).toContainText("高度 3 米", {
      timeout: 25000,
    });
    if (live) await shot("wish-play");
    await button("返回愿望草稿", dialog);
  }
  if (!spatial && !admin) {
    await p.setViewportSize({ width: 390, height: 844 });
    assert.ok(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    );
    await p.setViewportSize({ width: 1360, height: 960 });
  }
  await dialog.getByLabel("新地点").fill("观察小站");
  await dialog.getByRole("checkbox").check();
  await button("采纳到地图", dialog);
  await expect(p.getByLabel("场景名称")).toHaveValue("观察小站");
  await button("撤销");
  await expect(p.getByLabel("场景名称")).toHaveValue(startingScene);
  await button("重做");
  await expect(p.getByLabel("场景名称")).toHaveValue("观察小站");
  await button("撤销");
  await expect(p.getByLabel("场景名称")).toHaveValue(startingScene);
  console.log(
    "PASS",
    admin ? "site" : "CLI",
    live ? "local model" : "no model template",
    "wish, review and undo",
  );
}
async function createWorld({ site = false, standalone = false } = {}) {
  const previous =
    !site && !standalone ? await p.getByLabel("场景名称").inputValue() : null;
  if (!standalone) await button("新建学习世界");
  const dialog = p.getByRole("dialog");
  await button("分数海盗岛", dialog);
  await button(
    live && (standalone || site) ? "AI 生成草稿" : "用模板试做",
    dialog,
  );
  await expect(dialog.getByText(/通路已校验/)).toBeVisible({ timeout: 95000 });
  const checkbox = dialog.getByRole("checkbox");
  const accept = dialog.getByRole("button", { name: "采纳为新世界" });
  await checkbox.check();
  await expect(accept).toBeDisabled();
  await button("2 补给小站", dialog);
  await checkbox.check();
  const follow = async (text) => {
    await dialog.getByLabel("继续许愿").fill(text);
    await button("本地修改", dialog);
  };
  await follow("把桥加宽");
  await expect(checkbox).not.toBeChecked();
  await expect(dialog.getByText(/梯宽 5 格/)).toBeVisible();
  await follow("让这里变成夕阳");
  await expect(dialog.getByLabel("配色与环境")).toHaveValue("sunset");
  await follow("增加一个数学实验");
  await expect(dialog.getByLabel("动手实验")).toHaveValue("geometry");
  await button("撤回上轮", dialog);
  await expect(dialog.getByLabel("动手实验")).toHaveValue("none");
  await expect(dialog.getByLabel("配色与环境")).toHaveValue("sunset");
  if (standalone) {
    if (live) {
      await dialog
        .getByLabel("继续许愿")
        .fill("请用小船长的口吻邀请我平分面包。");
      await button("AI 改写文案", dialog);
      await expect(dialog.getByText(/最近一轮.*小船长/)).toBeVisible({
        timeout: 35000,
      });
      await expect(dialog.getByLabel("新地点")).toHaveValue("补给小站");
      await expect(dialog.getByLabel("配色与环境")).toHaveValue("sunset");
    }
    await dialog.evaluate((el) => (el.scrollTop = 0));
    await shot(live ? "world-ai" : "world-template");
    await p.setViewportSize({ width: 390, height: 844 });
    assert.ok(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    );
    await p.setViewportSize({ width: 1360, height: 960 });
    await button("试玩草稿", dialog);
    await button("去第一站", dialog);
    await expect(dialog.locator(".space-location")).toContainText("高度 3 米", {
      timeout: 25000,
    });
    await shot("world-bridge");
    await button("认识四分之一", dialog);
    await expect(
      dialog.getByRole("button", { name: "返回原位" }),
    ).toBeVisible();
    await button("返回愿望草稿", dialog);
  }
  await checkbox.check();
  await button("3 藏宝望台", dialog);
  await checkbox.check();
  await expect(accept).toBeEnabled();
  await dialog.getByLabel("新地点").fill("藏宝高台");
  await expect(accept).toBeDisabled();
  await checkbox.check();
  await accept.click();
  await expect(p.getByLabel("场景名称")).toHaveValue("启航码头");
  if (previous) {
    await button("撤销");
    await expect(p.getByLabel("场景名称")).toHaveValue(previous);
  } else if (site) {
    await button("保存待审版");
    await expect(p.locator(".map-check")).toContainText("已保存");
    await button("返回列表");
    const newWorld = p.getByRole("row").filter({ hasText: "海盗岛的分数航线" });
    await expect(newWorld).toContainText("待审核");
    if (!live) {
      await button("发布到本站", newWorld);
      await expect(newWorld).toContainText("已发布");
    }
  } else {
    const download = p.waitForEvent("download");
    await button("导出课程包");
    const file = join(root, "fraction-world.islandpack");
    await (await download).saveAs(file);
    const { pack } = await inspectArchive(file);
    assert.equal(pack.scenes.length, 3);
    assert.match(pack.lessons[1].steps[1].text, /平均分成四份/);
    assert.equal(pack.lessons[2].prerequisite, pack.lessons[1].id);
    assert.equal(pack.scenes[1].space.structures[1].depth, 5);
    assert.equal(pack.scenes[2].name, "藏宝高台");
    if (live)
      console.log(
        "Local model sample",
        pack.lessons.map((l) => l.steps[0].text),
      );
  }
  console.log(
    "PASS three-stop world, revisions, review and",
    site ? "pending save" : standalone ? "play and export" : "undo",
  );
}
async function edit(name) {
  const input = await readDirectory("open/examples/" + name);
  const server = await preview(
    () => input,
    (data) => {
      preflightFlatMap(data);
      return buildArchive(data);
    },
    service,
  );
  try {
    const origin = "http://127.0.0.1:" + server.address().port;
    await p.goto(origin + "/#edit");
    await expect(p.getByText("校验通过", { exact: false })).toBeVisible();
    await exerciseWish(name === "geometry-kingdom");
    if (name === "forest-study") await createWorld();
    if (name === "geometry-kingdom") {
      await p.getByLabel("显示图层").selectOption("deck");
      await shot("map-editor");
      await p.getByLabel("选择物体").selectOption("structures-0");
      await button("删除物体");
      await expect(
        p.getByRole("button", { name: "导出课程包" }),
      ).toBeDisabled();
      await button("撤销");
      await button("三维试玩");
      await expect(p.locator(".space-stage canvas")).toBeVisible();
      await button("返回地图编辑");
    } else {
      await button("+ 花");
      await p.locator(".map-grid").click({ position: { x: 200, y: 200 } });
      await button("撤销");
      await button("重做");
      await button("新增课程");
      await p.getByLabel("课名", { exact: true }).fill("新观察任务");
      await button("添加选择题");
      await button("添加杠杆实验");
      await p.setViewportSize({ width: 390, height: 844 });
      assert.ok(
        await p.evaluate(() => document.body.scrollWidth <= innerWidth + 1),
      );
      await p.setViewportSize({ width: 1360, height: 960 });
    }
    await p.getByLabel("版本", { exact: true }).fill("1.0.1");
    const waiting = p.waitForEvent("download");
    await button("导出课程包");
    const result = join(root, name + ".islandpack");
    await (await waiting).saveAs(result);
    const { pack } = await inspectArchive(result);
    assert.equal(pack.manifest.version, "1.0.1");
    if (name === "forest-study") {
      assert.ok(pack.manifest.requires.includes("balance-lab@1"));
      assert.equal(
        pack.scenes[0].props.length,
        input.scenes[0].props.length + 1,
      );
    }
    console.log("PASS editor", name, "export and inspect");
    return result;
  } finally {
    await stop(server);
  }
}
async function work(token) {
  await p.locator("#tools").click();
  await p.locator("#token").fill(token);
  await button("进入工作区");
}
async function market() {
  const files = [await edit("geometry-kingdom"), await edit("forest-study")];
  await p.goto(hubUrl);
  await work(cfg.publishers.island);
  for (const [i, file] of files.entries()) {
    await expect(p.locator("#submit")).toBeVisible();
    await p.locator("#file").setInputFiles(file);
    await p
      .locator("#note")
      .fill(
        i === 0
          ? "沿楼梯到桥面，从不同高度观察立体形状。"
          : "从一片叶子出发，探索对称与平衡。",
      );
    await p.locator("#submit input[type=checkbox]").check();
    await button("提交审核");
    await expect(p.locator("#queue article")).toHaveCount(i + 1);
  }
  await expect(p.locator("#cards article")).toHaveCount(0);
  await work(cfg.reviewer);
  for (const title of ["几何王国", "林间观察站"]) {
    await button(
      "上架",
      p.locator("#queue article").filter({ hasText: title }),
    );
    await expect(
      p.locator("#cards article").filter({ hasText: title }),
    ).toBeVisible();
  }
  await p.reload();
  await expect(p.locator("#cards article")).toHaveCount(2);
  await shot("content-hub");
  const downloading = p.waitForEvent("download");
  await button("导出签名目录");
  await (await downloading).saveAs(join(root, "snapshot.json"));
  await p.locator("#type").selectOption("space");
  await expect(p.locator("#cards article")).toHaveCount(1);
  console.log("PASS signed public catalog submission, moderation and search");
}
async function site(databaseUrl) {
  const { preview: serve } = await import(
    createRequire(
      new URL("../apps/admin/package.json", import.meta.url),
    ).resolve("vite")
  );
  const origin = "http://127.0.0.1:5496";
  const child = fork(
    fileURLToPath(new URL("./check-local-sites.mjs", import.meta.url)),
    ["serve"],
    {
      silent: true,
      execArgv: [],
      env: {
        DATABASE_URL: databaseUrl,
        ISLAND_DATA_DIR: join(root, "data"),
        ADMIN_ORIGINS: origin,
        PUBLIC_ORIGIN: "http://127.0.0.1:5497",
        DEV_AUTH_ENABLED: "true",
        LEARNING_ENABLED: "true",
        ISLAND_ACTIVITY_PLUGINS: "balance-lab@1",
        ...(live
          ? {
              ISLAND_WISH_ENABLED: "true",
              TEXT_PROVIDER: "local",
              LOCAL_TEXT_URL: process.env.LOCAL_TEXT_URL,
              LOCAL_TEXT_MODEL: process.env.LOCAL_TEXT_MODEL,
              LOCAL_TEXT_TOKEN: process.env.LOCAL_TEXT_TOKEN,
            }
          : {}),
        ISLAND_CONTENT_SOURCES: JSON.stringify([source]),
      },
    },
  );
  child.stdout.resume();
  child.stderr.pipe(process.stderr);
  let server;
  try {
    const [target] = await Promise.race([
      once(child, "message"),
      once(child, "exit").then(() => {
        throw Error("API start failed");
      }),
    ]);
    server = await serve({
      root: fileURLToPath(new URL("../apps/admin/", import.meta.url)),
      configFile: false,
      envDir: false,
      preview: {
        host: "127.0.0.1",
        strictPort: true,
        port: 5496,
        proxy: {
          "/api": {
            target,
            configure(proxy) {
              proxy.on("proxyReq", (out, req) => {
                if (
                  req.method === "GET" &&
                  !req.headers.origin &&
                  req.headers["sec-fetch-site"] === "same-origin"
                )
                  out.setHeader("Origin", origin);
              });
            },
          },
        },
      },
    });
    const login = await p.request.post(origin + "/api/auth/development", {
      headers: { origin },
      data: { name: "admin" },
    });
    assert.equal(login.status(), 201);
    await p.goto(origin + "/packs");
    await createWorld({ site: true });
    await p.locator(".pack-market summary").first().click();
    await p
      .locator(".pack-market input[type=file]")
      .setInputFiles(join(root, "snapshot.json"));
    await expect(p.locator(".pack-market")).toContainText("离线目录已验证");
    await button("刷新目录");
    const market = p
      .locator(".market-grid article")
      .filter({ hasText: "几何王国" });
    await button("取回待审", market);
    const row = p.getByRole("row").filter({ hasText: "几何王国" });
    await expect(row).toContainText("待审核");
    await expect(row).toContainText("hub:school");
    await button("编辑地图", row);
    await exerciseWish(true, true);
    await p.getByLabel("场景名称").fill("几何乐园");
    await p.getByLabel("版本", { exact: true }).fill("1.0.2");
    await button("保存待审版");
    await expect(p.locator(".map-check")).toContainText("已保存");
    await button("返回列表");
    await expect(row).toHaveCount(2);
    const original = row.filter({ hasText: "hub:school" });
    await button("发布到本站", original);
    await expect(original).toContainText("已发布");
    console.log(
      "PASS site market import, editable local copy and explicit publication",
    );
  } finally {
    if (server) await server.close();
    if (child.connected) {
      const done = once(child, "exit");
      child.disconnect();
      await done;
    }
  }
}
try {
  const lab = await preview(() => readDirectory("open/examples/balance-lab"));
  try {
    await p.goto("http://127.0.0.1:" + lab.address().port);
    await expect(p.getByRole("img", { name: "左边下沉" })).toBeVisible();
    await p.getByRole("slider").first().press("End");
    await expect(p.getByRole("img", { name: "两边平衡" })).toBeVisible();
    await shot("balance-lab");
    console.log("PASS balance plugin in author preview");
  } finally {
    await stop(lab);
  }
  const world = await preview(
    () => null,
    (input) => {
      preflightFlatMap(input);
      return buildArchive(input);
    },
    service,
  );
  try {
    await p.goto("http://127.0.0.1:" + world.address().port + "/#edit");
    await createWorld({ standalone: true });
  } finally {
    await stop(world);
  }
  await market();
  await withLocalDatabases(site);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await stop(hub);
  await rm(root, { recursive: true, force: true });
}
