// Build first. The API workers get isolated configuration, never the parent .env.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { withLocalDatabases } from "./local-test-databases.mjs";

if (process.argv[2] === "serve" && process.send) {
  if (process.env.TEST_BLOCK_FETCH === "true") {
    globalThis.fetch = async () => {
      process.send?.({ blockedFetch: true });
      throw Error("Network fetch disabled for isolated API test");
    };
  }
  const { createApplication } = await import("../apps/api/dist/app.js");
  const app = await createApplication();
  await app.listen(0, "127.0.0.1");
  process.on("disconnect", async () => {
    await app.close();
  });
  process.send(await app.getUrl());
} else {
  await withLocalDatabases(check);
}

async function check(first, second) {
  const webRoot = new URL("../open/apps/web/", import.meta.url);
  const { preview } = await import(createRequire(new URL("package.json", webRoot)).resolve("vite"));
  const browser = await chromium.launch({ channel: "chrome" });
  const dir = await mkdtemp(join(tmpdir(), "island-sites-"));
  const workers = new Set(),
    servers = new Set(),
    outside = new Set();
  async function site(name, port, databaseUrl) {
    const data = join(dir, name);
    await mkdir(join(data, "core-assets"), { recursive: true });
    await writeFile(
      join(data, "core-assets", "manifest.json"),
      JSON.stringify({ assets: [], site: name }),
    );
    const origin = "http://127.0.0.1:" + port;
    const child = fork(import.meta.filename, ["serve"], {
      execArgv: [],
      silent: true,
      env: {
        DATABASE_URL: databaseUrl,
        ISLAND_DATA_DIR: data,
        PUBLIC_ORIGIN: origin,
        EMAIL_AUTH_ENABLED: "true",
        LEARNING_ENABLED: "true",
        DEV_AUTH_ENABLED: "false",
      },
    });
    workers.add(child);
    child.stdout.resume();
    child.stderr.pipe(process.stderr);
    const target = await Promise.race([
      once(child, "message").then(([url]) => url),
      once(child, "exit").then(() => {
        throw Error("API stopped before startup");
      }),
    ]);
    const server = await preview({
      root: fileURLToPath(webRoot),
      configFile: false,
      envDir: false,
      preview: { port, strictPort: true, host: "127.0.0.1", proxy: { "/api": { target } } },
    });
    servers.add(server);
    const context = await browser.newContext({ baseURL: origin, serviceWorkers: "block" });
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      outside.add(url.origin);
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const signup = await page.request.post("/api/auth/email/register", {
      headers: { origin },
      data: { email: "learner@example.test", password: randomUUID() },
    });
    assert.equal(signup.status(), 201);
    assert.equal((await (await page.request.get("/api/content/core")).json()).site, name);
    await page.goto("/learn");
    await page
      .locator("article")
      .filter({ hasText: "小猫造型实验室" })
      .getByRole("button", { name: "接受任务" })
      .click();
    await page.getByRole("link", { name: "继续学习 →" }).click();
    await expect(page.getByRole("heading", { name: "先观察，再拆开" })).toBeVisible();
    return page;
  }
  try {
    const a = await site("school-a", 5286, first);
    const b = await site("school-b", 5287, second);
    const advance = (page) => page.getByRole("button", { name: "完成这项活动 →" }).click();
    await advance(a);
    await expect(a.getByLabel("8 个", { exact: true })).toBeVisible();
    await b.reload();
    await expect(b.getByRole("heading", { name: "先观察，再拆开" })).toBeVisible();
    await a.reload();
    await a.getByLabel("8 个", { exact: true }).check();
    await advance(a);
    await a.getByLabel("我的发现（可以请家长代写）").fill("我发现两只耳朵都是三角形。");
    await a.getByRole("button", { name: "完成创作" }).click();
    await expect(a.getByRole("heading", { name: "又多了一个小小发现" })).toBeVisible();
    await b.reload();
    await expect(b.getByRole("heading", { name: "先观察，再拆开" })).toBeVisible();
    assert.deepEqual([...outside], []);
    console.log("双站学习检查通过。两份素材清单独立，同邮箱分别登录，A 刷新续学并完成，B 保持第一步。");
  } finally {
    await browser.close();
    await Promise.all([...servers].map((server) => server.close()));
    await Promise.all(
      [...workers].map(async (worker) => {
        if (!worker.connected) return;
        const done = once(worker, "exit");
        worker.disconnect();
        await done;
      }),
    );
    await rm(dir, { recursive: true, force: true });
  }
}
