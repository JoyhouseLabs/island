// Build Web, admin and API first. A and B share a browser but no credentials,
// storage origins, content tables, local asset directories or API processes.
import {
  buildArchive,
  readDirectory,
} from "../open/packages/pack-tools/archive.mjs";
import assert from "node:assert/strict";
import { promisify } from "node:util";
import { fork, execFile } from "node:child_process";
import { once } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect as baseExpect } from "@playwright/test";
import { withLocalDatabases } from "./local-test-databases.mjs";
// Software WebGL on hosted runners can stall pointer events while compiling
// the island shaders. Use the game's automatic low quality below 700px.
const hosted = process.env.CI === "true";
const learnerContext = {
  serviceWorkers: "block",
  ...(hosted ? { viewport: { width: 600, height: 780 } } : {}),
};
const expect = hosted ? baseExpect.configure({ timeout: 30000 }) : baseExpect;
const webRoot = new URL("../open/apps/web/", import.meta.url);
const { preview } = await import(
  createRequire(new URL("package.json", webRoot)).resolve("vite")
);
await withLocalDatabases(async (first, second, emptyDatabase) => {
  const root = await mkdtemp(join(tmpdir(), "island-packs-"));
  const browser = await chromium.launch({ channel: "chrome" });
  const consoles = await browser.newContext({ serviceWorkers: "block" });
  let learners = await browser.newContext(learnerContext);
  const began = performance.now();
  const errors = [],
    stops = new Set();
  async function page(context, site) {
    const page = await context.newPage();
    page.setDefaultTimeout(hosted ? 60000 : 11000);
    page.on("dialog", (d) => d.accept());
    page.on("response", (r) => {
      if (r.status() >= 400) console.log(r.status(), new URL(r.url()).pathname);
    });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error") console.log(m.text().slice(0, 120));
    });
    await page.route("**/*", (route) => {
      const u = new URL(route.request().url());
      if (u.origin === site) return route.continue();
      errors.push(u.origin);
      return route.abort();
    });
    return page;
  }
  async function site(host, port, databaseUrl, restored = false) {
    const origin = "http://" + host + ":" + port,
      consoleOrigin = "http://" + host + ":" + (port + 1);
    const dir = join(root, restored ? "restored" : host);
    if (!restored) {
      await mkdir(join(dir, "core-assets"), { recursive: true });
      const assets = new URL("public/assets/", webRoot);
      const manifest = JSON.parse(
        await readFile(new URL("manifest.json", assets), "utf8"),
      );
      assert.ok(manifest.assets.length > 0);
      for (const asset of manifest.assets) {
        assert.match(asset.file, /^[a-z0-9-]+\.(wav|glb)$/i);
        const bytes = await readFile(new URL(asset.file, assets));
        assert.equal(
          createHash("sha256").update(bytes).digest("hex"),
          asset.sha256,
        );
        await writeFile(join(dir, "core-assets", asset.file), bytes);
      }
      await writeFile(
        join(dir, "core-assets", "manifest.json"),
        JSON.stringify({ ...manifest, site: host }),
      );
    }
    const child = fork(
      fileURLToPath(new URL("./check-local-sites.mjs", import.meta.url)),
      ["serve"],
      {
        execArgv: [],
        silent: true,
        env: {
          TEST_BLOCK_FETCH: "true",
          RESIDENT_CHAIN_RPC_ENABLED: "false",
          TEXT_PROVIDER: "off",
          DATABASE_URL: databaseUrl,
          ISLAND_DATA_DIR: dir,
          PUBLIC_ORIGIN: origin,
          ADMIN_ORIGINS: consoleOrigin,
          EMAIL_AUTH_ENABLED: "true",
          DEV_AUTH_ENABLED: "true",
          LEARNING_ENABLED: "true",
          KNOWLEDGE_CARDS_ENABLED: "true",
        },
      },
    );
    child.on("message", (m) => {
      if (m?.blockedFetch) errors.push("unexpected API fetch");
    });
    child.stdout.resume();
    child.stderr.pipe(process.stderr);
    const servers = [];
    async function stop() {
      stops.delete(stop);
      for (const server of servers) await server.close();
      if (child.connected) {
        const done = once(child, "exit");
        child.disconnect();
        await done;
      }
    }
    stops.add(stop);
    const target = await Promise.race([
      once(child, "message").then(([url]) => url),
      once(child, "exit").then(() => {
        throw Error("API stopped");
      }),
    ]);
    for (const admin of [false, true]) {
      const dest = admin ? consoleOrigin : origin;
      const server = await preview({
        root: fileURLToPath(
          admin ? new URL("../apps/admin/", import.meta.url) : webRoot,
        ),
        configFile: false,
        envDir: false,
        preview: {
          port: admin ? port + 1 : port,
          host: "127.0.0.1",
          strictPort: true,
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
                    out.setHeader("Origin", dest);
                });
              },
            },
          },
        },
      });
      servers.push(server);
    }
    return { origin, consoleOrigin, stop };
  }
  async function consolePage(site) {
    const origin = site.consoleOrigin;
    const p = await page(consoles, origin);
    const r = await p.request.post(origin + "/api/auth/development", {
      headers: { origin },
      data: { name: "admin" },
    });
    assert.equal(r.status(), 201);
    await p.goto(origin + "/packs");
    await expect(p.getByRole("heading", { name: "扩展管理" })).toBeVisible();
    return p;
  }
  const button = (p, name) =>
    p.getByRole("button", { name, exact: true }).click();
  async function importFile(p, file) {
    await p.getByLabel("导入课程包").setInputFiles(file);
    await expect(p.getByRole("cell", { name: "待审核" })).toBeVisible();
    await button(p, "试玩");
    await expect(
      p.getByRole("heading", { name: "先观察，再拆开" }),
    ).toBeVisible();
    await button(p, "返回列表");
    await button(p, "发布到本站");
    await expect(p.getByRole("cell", { name: "已发布" })).toBeVisible();
  }
  const password = randomUUID();
  async function learner({ origin }, login = false) {
    const p = await page(learners, origin);
    const r = await p.request.post(
      origin + "/api/auth/email/" + (login ? "login" : "register"),
      { headers: { origin }, data: { email: "study@example.test", password } },
    );
    assert.ok(r.ok(), String(r.status()));
    const chain = await (
      await p.request.get(origin + "/api/residents/chain")
    ).json();
    assert.equal(chain.verification, "unavailable");
    const intelligence = await (
      await p.request.get(origin + "/api/intelligence/status")
    ).json();
    for (const key of ["tutor", "npc", "speech", "asr"])
      assert.equal(intelligence[key], false);

    const assets = await (
      await p.request.get(origin + "/api/content/core")
    ).json();
    assert.equal(assets.site, new URL(origin).hostname);
    for (const asset of assets.assets) {
      const assetURL = new URL(asset.url, origin);
      assert.equal(assetURL.origin, origin);
      const file = await p.request.get(assetURL.href, { maxRedirects: 0 });
      assert.equal(file.status(), 200);
      assert.equal(
        createHash("sha256")
          .update(await file.body())
          .digest("hex"),
        asset.sha256,
      );
    }
    await p.goto(origin + "/learn");
    if (!login) await button(p, "添加到我的岛");
    await expect(p.getByRole("heading", { name: "我的内容" })).toBeVisible();
    const offers = await (
      await p.request.get(origin + "/api/learning/packs")
    ).json();
    const offer = offers.find((o) => o.lessonId);
    assert.ok(offer.added && offer.lessonId);
    return { p, id: offer.lessonId };
  }
  try {
    const a = await site("127.0.0.1", 5394, first);
    const ca = await consolePage(a);
    await ca.getByText("从本站已发布的课程导出").click();
    await ca.locator('select[name="course"]').selectOption("cat-shape-lab");
    await ca.getByLabel("发布者编号").fill("school-a");
    await ca.getByLabel("署名", { exact: true }).fill("林间课堂");
    await ca.getByLabel("授权说明").fill("本机测试");
    const file = join(root, "school.islandpack");
    const firstDownload = ca.waitForEvent("download");
    await button(ca, "导出课程包");
    await (await firstDownload).saveAs(file);
    await importFile(ca, file);
    const la = await learner(a);
    const b = await site("localhost", 5396, second);
    const cb = await consolePage(b);
    await importFile(cb, file);
    const back = cb.waitForEvent("download");
    await button(cb, "导出原包");
    const copy = join(root, "copy.islandpack");
    await (await back).saveAs(copy);
    assert.deepEqual(await readFile(file), await readFile(copy));
    const lb = await learner(b);
    assert.notEqual(la.id, lb.id);
    await ca.close();
    await la.p.close();
    await a.stop();
    const pair = await (
      await lb.p.request.post(b.origin + "/api/guided/devices", {
        headers: { origin: b.origin },
        data: {},
      })
    ).json();
    const glasses = async () =>
      (
        await (
          await lb.p.request.get(b.origin + "/api/guided/island/device", {
            headers: { authorization: "Bearer " + pair.token },
          })
        ).json()
      ).observation?.view;
    let followCalls = 0;
    lb.p.on("request", (req) => {
      if (req.url().endsWith("/follow")) followCalls++;
    });
    await lb.p.goto(b.origin + "/island");
    await lb.p
      .getByRole("button", { name: "岛上向导", exact: true })
      .click({ timeout: hosted ? 60000 : 18000 });
    await lb.p.getByLabel("主岛配对码").fill(pair.code);
    await button(lb.p, "配对并跟随");
    await expect(lb.p.getByRole("button", { name: "停止跟随" })).toBeVisible();
    lb.p.on("request", (req) => {
      if (/\/assets\/HomeSession-/.test(req.url()))
        errors.push("HomeSession loaded in learning");
    });
    await lb.p.goto(b.origin + "/learn");
    await button(lb.p, "开始学习");
    await lb.p.getByRole("link", { name: "继续学习 →" }).click();
    await expect
      .poll(async () => (await glasses())?.lessonId, { timeout: 9000 })
      .toBe(lb.id);
    await lb.p.reload();
    await expect
      .poll(async () => (await glasses())?.hint)
      .toContain("先观察，再拆开");
    await button(lb.p, "完成这项活动 →");
    await expect(lb.p.getByLabel("8 个", { exact: true })).toBeVisible();
    await expect
      .poll(async () => (await glasses())?.hint, { timeout: 9000 })
      .toContain("第 2 步");
    assert.equal(followCalls, 1);
    await cb.close();
    await lb.p.close();
    await b.stop();
    await learners.close();
    learners = await browser.newContext(learnerContext);
    // The recovered process may use only B's dump and separately copied assets.
    const restored = await emptyDatabase();
    const dump = join(root, "site-b.dump");
    async function databaseTool(tool, databaseUrl, args) {
      const u = new URL(databaseUrl);
      const env = {
        PATH: process.env.PATH,
        PGHOST: u.hostname,
        PGPORT: u.port,
        PGUSER: decodeURIComponent(u.username),
        PGPASSWORD: decodeURIComponent(u.password),
      };
      await promisify(execFile)(
        tool,
        [
          "--no-password",
          "--no-owner",
          "--no-acl",
          "--dbname",
          u.pathname.slice(1),
          ...args,
        ],
        { env },
      );
    }
    async function inventory(databaseUrl, folder) {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [fileURLToPath(new URL("./check-site-backup.mjs", import.meta.url))],
        {
          env: {
            DATABASE_URL: databaseUrl,
            ISLAND_DATA_DIR: join(root, folder),
          },
        },
      );
      return JSON.parse(stdout);
    }
    const beforeRestore = await inventory(second, "localhost");
    assert.ok(
      beforeRestore.releases &&
        Number(beforeRestore.pack_bindings) &&
        Number(beforeRestore.pack_events),
    );
    await databaseTool("pg_dump", second, ["-Fc", "--file", dump]);
    await databaseTool("pg_restore", restored, ["--exit-on-error", dump]);
    await cp(join(root, "localhost"), join(root, "restored"), {
      recursive: true,
    });
    const restoredCore = join(root, "restored", "core-assets");
    const firstAsset = JSON.parse(
      await readFile(join(restoredCore, "manifest.json"), "utf8"),
    ).assets[0].file;
    const assetPath = join(restoredCore, firstAsset);
    const original = await readFile(assetPath);
    await writeFile(assetPath, "corrupt test copy");
    await assert.rejects(
      inventory(restored, "restored"),
      /Missing or corrupt core asset/,
    );
    await writeFile(assetPath, original);
    assert.deepEqual(await inventory(restored, "restored"), beforeRestore);
    console.log("PASS inventory and corruption detection", beforeRestore);
    const restart = await site("localhost", 5396, restored, true);
    console.log("PASS restored B to an empty database with separate assets");
    const { p, id } = await learner(restart, true);
    assert.equal(id, lb.id);
    await p.getByRole("link", { name: "继续学习 →" }).click();
    await p.getByLabel("8 个", { exact: true }).check();
    await button(p, "完成这项活动 →");
    await p.getByLabel("我的发现（可以请家长代写）").fill("耳朵是三角形。");
    await button(p, "完成创作");
    await expect(
      p.getByRole("heading", { name: "又多了一个小小发现" }),
    ).toBeVisible();
    const consoleB = await consolePage(restart);
    await button(consoleB, "紧急停用");
    await expect(consoleB.getByRole("cell", { name: "已停用" })).toBeVisible();
    await p.bringToFront();
    await expect(
      p.getByRole("alert").filter({ hasText: "本站停用" }),
    ).toBeVisible({ timeout: 21000 });
    await button(consoleB, "恢复已有用户访问");
    await expect(consoleB.getByRole("cell", { name: "已下架" })).toBeVisible();
    await p.goto(restart.origin + "/learn");
    await button(p, "移除");
    await button(p, "恢复原版");
    await expect(
      p.getByRole("button", { name: "查看成果", exact: true }),
    ).toBeVisible();
    const forest = join(root, "forest.islandpack");
    await writeFile(
      forest,
      buildArchive(
        await readDirectory(
          new URL("../open/examples/forest-study/", import.meta.url).pathname,
        ),
      ),
    );
    await consoleB.getByLabel("导入课程包").setInputFiles(forest);
    const row = consoleB.getByRole("row").filter({ hasText: "林间观察站" });
    await button(row, "试玩");
    await consoleB.getByLabel("选择课程").selectOption("1");
    await expect(
      consoleB.getByRole("heading", { name: "另一半会在哪里？" }),
    ).toBeVisible();
    await button(consoleB, "返回列表");
    await button(row, "发布到本站");
    await expect(row).toContainText("已发布");
    await p.reload();
    const card = p.getByRole("article").filter({ hasText: "林间观察站" });
    await button(card, "添加到我的岛");
    await expect(card.getByRole("link", { name: "进入地图" })).toBeVisible();
    await p.bringToFront();
    await p.goto(restart.origin + "/island");
    const mapPair = await (
      await p.request.post(restart.origin + "/api/guided/devices", {
        headers: { origin: restart.origin },
        data: {},
      })
    ).json();
    const observation = async () =>
      (
        await (
          await p.request.get(restart.origin + "/api/guided/island/device", {
            headers: { authorization: "Bearer " + mapPair.token },
          })
        ).json()
      ).observation?.view;
    let follows = 0;
    p.on("request", (req) => {
      if (req.url().endsWith("/follow")) follows++;
    });
    await button(p, "岛上向导");
    await p.getByLabel("主岛配对码").fill(mapPair.code);
    await button(p, "配对并跟随");
    await expect(p.getByRole("button", { name: "停止跟随" })).toBeVisible();
    await button(p.getByRole("dialog", { name: "岛上向导" }), "关闭");
    await button(p, "地图");
    await p.getByRole("button", { name: /林间观察站/ }).click();
    const scene = async (page, name) => {
      await expect(
        page.getByRole("heading", { name, exact: true }),
      ).toBeVisible({ timeout: 15000 });
      await expect(page.locator(".scene canvas")).toBeVisible();
      await expect(
        page.getByRole("navigation", { name: "全场景主菜单" }),
      ).toHaveCount(1);
    };
    await scene(p, "叶子小径");
    await expect
      .poll(async () => (await observation())?.hint, { timeout: 10000 })
      .toContain("沿着中间那条叶脉");
    await button(p, "背包");
    await expect(p.getByRole("heading", { name: "我的背包" })).toBeVisible();
    await button(p, "关闭菜单");
    await button(p, "小提示");
    await expect(p.getByRole("dialog")).toContainText("沿着中间那条叶脉");
    await button(p, "关闭");
    await button(p, "去蝴蝶池");
    await scene(p, "蝴蝶池");
    await expect
      .poll(async () => (await observation())?.name, { timeout: 10000 })
      .toBe("蝴蝶池");
    await p.getByRole("button", { name: /先修课/ }).click();
    await expect(p.getByRole("dialog")).toContainText(
      "先完成《一片叶子的两边》",
    );
    await button(p, "关闭");
    await button(p, "去叶子小径");
    await scene(p, "叶子小径");
    await p.getByRole("button", { name: /学一学.*一片叶子/ }).click();
    await button(p, "完成这项活动 →");
    await expect(p.getByLabel("不能", { exact: true })).toBeVisible();
    await expect
      .poll(async () => (await observation())?.area, { timeout: 10000 })
      .toBe("learning");
    await button(p, "保存并回到叶子小径");
    await scene(p, "叶子小径");
    await expect
      .poll(async () => (await observation())?.name, { timeout: 10000 })
      .toBe("叶子小径");
    assert.equal(follows, 1);
    await learners.close();
    learners = await browser.newContext({
      serviceWorkers: "block",
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      reducedMotion: "reduce",
    });
    const { p: mobile } = await learner(restart, true);
    const worldWrites = [];
    mobile.on("request", (req) => {
      if (
        req.method() !== "GET" &&
        new URL(req.url()).pathname.startsWith("/api/worlds")
      )
        worldWrites.push(req.method() + " " + new URL(req.url()).pathname);
    });
    await mobile.getByRole("link", { name: "继续学习 →" }).tap();
    await mobile.getByLabel("不能", { exact: true }).check();
    await button(mobile, "完成这项活动 →");
    await button(mobile, "返回叶子小径");
    await scene(mobile, "叶子小径");
    await mobile.getByRole("button", { name: "去蝴蝶池" }).tap();
    await scene(mobile, "蝴蝶池");
    await mobile.getByRole("button", { name: /学一学.*画翅膀/ }).tap();
    await button(mobile, "完成这项活动 →");
    await button(mobile, "返回蝴蝶池");
    await scene(mobile, "蝴蝶池");
    assert.deepEqual(worldWrites, []);
    await button(row, "紧急停用");
    await expect(row).toContainText("已停用");
    await mobile.bringToFront();
    await expect(mobile).toHaveURL(restart.origin + "/island", {
      timeout: 21000,
    });
    await expect(mobile.getByText(/这处场景暂时无法进入/)).toBeVisible();
    console.log(
      "PASS forest map, dock, backpack, locked lesson, save, fresh touch context, return, disable",
    );
    const spatialFile = join(root, "geometry.islandpack");
    await writeFile(
      spatialFile,
      buildArchive(
        await readDirectory(
          new URL("../open/examples/geometry-kingdom/", import.meta.url)
            .pathname,
        ),
      ),
    );
    await consoleB.getByLabel("导入课程包").setInputFiles(spatialFile);
    const spatial = consoleB.getByRole("row").filter({ hasText: "几何王国" });
    await button(spatial, "试玩");
    await expect(consoleB.locator(".space-stage canvas")).toBeVisible();
    await button(consoleB, "返回列表");
    await button(spatial, "发布到本站");
    await expect(spatial).toContainText("已发布");
    await mobile.bringToFront();
    await mobile.goto(restart.origin + "/learn");
    const kingdom = mobile.getByRole("article").filter({ hasText: "几何王国" });
    await button(kingdom, "添加到我的岛");
    await kingdom.getByRole("link", { name: "进入地图" }).tap();
    const arrive = async (text) => {
      await expect(mobile.locator(".space-caption h1")).toContainText(text, {
        timeout: 14000,
      });
      await expect(mobile.locator(".scene canvas")).toBeVisible();
      await expect(
        mobile.getByRole("navigation", { name: "全场景主菜单" }),
      ).toHaveCount(1);
    };
    const move = async (text) => {
      await button(mobile, "路线");
      await mobile
        .getByRole("dialog")
        .getByRole("button", { name: new RegExp(text) })
        .tap();
      await arrive(text);
    };
    await arrive("林间入口");
    await button(mobile, "去几何实验室");
    await arrive("实验室入口");
    await button(mobile, "去几何城堡");
    await arrive("林间入口");
    if (process.env.PACK_STRESS === "true") {
      const trials = [];
      for (let i = 0; i < 20; i++) {
        const start = performance.now();
        await button(mobile, i % 2 ? "去几何城堡" : "去几何实验室");
        await arrive(i % 2 ? "林间入口" : "实验室入口");
        await mobile.evaluate(
          () =>
            new Promise((r) =>
              requestAnimationFrame(() => requestAnimationFrame(r)),
            ),
        );
        trials.push({
          ms: Math.round(performance.now() - start),
          heap: await mobile.evaluate(() => performance.memory?.usedJSHeapSize),
        });
      }
      console.log("20 warm scene transitions", JSON.stringify(trials));
    }
    await move("木桥中央");
    await expect(mobile.getByRole("button", { name: /先修课/ })).toBeVisible();
    await move("桥下小径");
    const begin = () => mobile.getByRole("button", { name: /学一学 · / }).tap();
    const finish = async (label) => {
      await button(mobile, "完成这项活动 →");
      await button(mobile, "返回几何城堡");
      await arrive(label);
    };
    await begin();
    await mobile.getByLabel("厚厚的桥板", { exact: true }).check();
    await finish("桥下小径");
    await move("木桥中央");
    await begin();
    for (const shape of ["三角锥（三棱锥）", "四棱锥", "圆柱", "圆锥"]) {
      await button(mobile, shape);
      await button(mobile, "记入观察记录");
    }
    await mobile.locator("#geometry-note").fill("圆柱上下底面一样大。");
    await finish("木桥中央");
    await move("小屋二层");
    await begin();
    await finish("小屋二层");
    await mobile.reload();
    await arrive("小屋二层");
    await mobile.goto(restart.origin + "/learn");
    await expect(kingdom).toContainText("探索足迹勋章已入册");
    console.log(
      "PASS spatial preview, gate, stacked floors, prerequisites, four solids, restore, badge",
    );
    const draft = (
      await readDirectory(
        new URL("../open/examples/forest-study/", import.meta.url).pathname,
      )
    ).scenes[0];
    const adminOrigin = new URL(consoleB.url()).origin;
    const saved = await consoleB.request.put(
      adminOrigin + "/api/admin/places/" + draft.id,
      { headers: { origin: adminOrigin }, data: { definition: draft } },
    );
    assert.equal(saved.status(), 200);
    await consoleB.reload();
    await consoleB.getByText("从本站课程和秘境制作地图包").click();
    const form = consoleB.locator(".pack-compose");
    await form.getByLabel("包编号").fill("school-b/trail");
    await form.getByLabel("包标题").fill("小径实验课");
    await form.getByLabel("作者署名").fill("示例教师");
    await form.getByLabel("授权范围").fill("仅供隔离测试");
    await form.getByLabel("小猫造型实验室", { exact: true }).check();
    await form.getByLabel("叶子小径").check();
    await form.getByLabel(/我已核对/).check();
    await button(form, "校验并保存待审核包");
    const draftRow = consoleB
      .getByRole("row")
      .filter({ hasText: "小径实验课" });
    await expect(draftRow).toContainText("待审核");
    await button(draftRow, "清理草稿");
    await expect(draftRow).toHaveCount(0);
    console.log(
      "PASS compose a revision-locked draft and discard unused bytes",
    );
    assert.deepEqual(errors, []);
    console.log(
      "Browser workflow elapsed (ms)",
      Math.round(performance.now() - began),
    );
    console.log(
      "PASS A export, B review and publish, distinct local IDs, byte-exact archive, A offline, B restart and resume, remove and restore",
    );
  } finally {
    await browser.close();
    for (const stop of stops) await stop();
    await rm(root, { recursive: true, force: true });
  }
});
