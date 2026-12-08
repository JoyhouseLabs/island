import {
  readCells,
  parseCell,
} from "../open/packages/world-core/dist/index.js";
import { test, chromium, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { startDecorating } from "./creation-helpers.ts";
test("build placement, seven-entry notebook, lost response, conflict merge and local recovery", async ({
  baseURL,
}) => {
  const origin = baseURL;
  const b = await chromium.launch({ channel: "chrome", headless: true });
  const context = await b.newContext({
      viewport: { width: 1440, height: 1000 },
    }),
    page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    const api = async (method, path, data) => {
      const r = await context.request.fetch(origin + "/api" + path, {
        method,
        data,
        headers: { origin },
      });
      if (!r.ok()) throw Error(await r.text());
      return r.json();
    };
    await api("POST", "/auth/development", {
      name: "builder_ui_" + randomUUID().slice(0, 8),
    });
    const parent = await api("POST", "/worlds", {
      name: "界面验收书屋",
      seed: 20261017,
    });
    let room = await api("POST", `/worlds/${parent.id}/scenes/library`, {});
    const deviceId = randomUUID(),
      lease = await api("POST", `/worlds/${room.id}/lease`, { deviceId });
    const remove = room.snapshot.entities
      .filter((e) => e.x > 9 && e.x < 33 && e.z > -25 && e.z < -1)
      .map((e) => ({ op: "remove", id: e.id }));
    const shelf = {
      id: randomUUID(),
      definitionId: "island:bookshelf",
      definitionVersion: 1,
      dataVersion: 1,
      placement: {
        state: "placed",
        x: 17,
        y: 0,
        z: -10,
        rotation: 0,
        support: { type: "ground" },
      },
      payload: { kind: "bookshelf", collectionId: randomUUID() },
    };
    room = await api("PUT", `/worlds/${room.id}`, {
      baseRevision: room.revision,
      deviceId,
      idempotencyKey: randomUUID(),
      leaseToken: lease.token,
      capabilities: ["constructionV1", "devicesV1", "sceneContentV1"],
      operations: [
        ...remove,
        { op: "device.put", expected: null, device: shelf },
      ],
    });
    await context.addInitScript(
      (id) => sessionStorage.setItem("island-device", id),
      deviceId,
    );
    await page.goto(origin + "/library?buildingCheck=1&world=" + parent.id);
    await startDecorating(page);
    await expect(
      page.getByRole("navigation", { name: "场景编辑工具" }).getByRole("button", { name: "建造", exact: true }),
    ).toBeVisible();
    await page.getByRole("navigation", { name: "场景编辑工具" }).getByRole("button", { name: "建造", exact: true }).click();
    await expect(page.getByLabel("建造与整理")).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          async () =>
            !!(await import("/src/building/diagnostics.ts")).buildingDiagnostics
              .project,
        ),
      )
      .toBe(true);
    const spot = await page.evaluate(async () => {
      const p = (await import("/src/building/diagnostics.ts"))
        .buildingDiagnostics;
      return p.project(24.5, 0.08, -15.5);
    });
    await page.locator(".scene canvas").click({ position: spot, force: true });
    await expect
      .poll(
        async () => {
          const r = await api("GET", `/worlds/${room.id}`);
          return (
            r.snapshot.construction?.chunks.reduce(
              (n, c) => n + c.cells.length,
              0,
            ) ?? 0
          );
        },
        { timeout: 10000 },
      )
      .toBe(1);
    await page.getByLabel("建造与整理").getByRole("button", { name: /撤销/ }).click();
    await expect
      .poll(
        async () => {
          const r = await api("GET", `/worlds/${room.id}`);
          return (
            r.snapshot.construction?.chunks.reduce(
              (n, c) => n + c.cells.length,
              0,
            ) ?? 0
          );
        },
        { timeout: 10000 },
      )
      .toBe(0);
    await page.locator(".scene canvas").click({ position: spot, force: true });
    await expect
      .poll(
        async () => {
          const r = await api("GET", `/worlds/${room.id}`);
          return (
            r.snapshot.construction?.chunks.reduce(
              (n, c) => n + c.cells.length,
              0,
            ) ?? 0
          );
        },
        { timeout: 10000 },
      )
      .toBe(1);
    let layoutLost = false;
    await page.route(`**/api/worlds/${room.id}`, async (route) => {
      if (route.request().method() === "PUT" && !layoutLost) {
        layoutLost = true;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        await route.abort();
      } else await route.continue();
    });
    const placeCell = async (x) => {
      const pos = await page.evaluate(
        async (x) =>
          (
            await import("/src/building/diagnostics.ts")
          ).buildingDiagnostics.project(x, 0.08, -15.5),
        x,
      );
      await page.locator(".scene canvas").click({ position: pos, force: true });
    };
    await placeCell(25.5);
    await expect(page.locator(".sync-pill")).toContainText("离线草稿", {
      timeout: 10000,
    });
    await placeCell(26.5);
    await expect
      .poll(
        async () => {
          const r = await api("GET", `/worlds/${room.id}`);
          return (
            r.snapshot.construction?.chunks.reduce(
              (n, c) => n + c.cells.length,
              0,
            ) ?? 0
          );
        },
        { timeout: 15000 },
      )
      .toBe(3);
    await page.unroute(`**/api/worlds/${room.id}`);
    const beforeRemote = await api("GET", `/worlds/${room.id}`),
      [remoteKey, remoteValue] = [
        ...readCells(beforeRemote.snapshot.construction),
      ][0];
    const remote = await api("PUT", `/worlds/${room.id}`, {
      baseRevision: beforeRemote.revision,
      deviceId: randomUUID(),
      idempotencyKey: randomUUID(),
      capabilities: ["constructionV1", "devicesV1", "sceneContentV1"],
      operations: [
        {
          op: "block.set",
          cell: parseCell(remoteKey),
          expected: remoteValue,
          value: { ...remoteValue, definitionId: "island:wood" },
        },
      ],
    });
    await expect(page.getByText(/已读取云端布局变化/)).toBeVisible();
    await page.getByLabel("建造与整理").getByRole("button", { name: /撤销/ }).click();
    await expect(page.getByText(/不能直接撤销/)).toBeVisible();
    expect((await api("GET", `/worlds/${room.id}`)).revision).toBe(
      remote.revision,
    );
    await page.screenshot({ path: ".local/building-overview.png" });
    await page.getByRole("button", { name: "完成搭建", exact: true }).click();
    await page.getByRole("button", { name: "书屋活动", exact: true }).click();
    await page.getByRole("button", { name: "我的作品", exact: true }).click();
    await expect(page.getByLabel("新作品标题")).toBeVisible();
    await page.getByLabel("新作品标题").fill("我的小屋笔记本");
    await page.getByRole("button", { name: "新建", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "我的小屋笔记本" }),
    ).toBeVisible();
    for (let i = 1; i <= 7; i++) {
      await page.getByLabel("作品正文").fill("第 " + i + " 条：观察我的小屋。");
      await page.getByRole("button", { name: "保存正文", exact: true }).click();
      await expect(
        page.locator(".scene-content-panel article ol li"),
      ).toHaveCount(i);
      await page.waitForTimeout(300);
    }
    await page.getByRole("button", { name: "上架到这座书架" }).click();
    await expect(
      page.getByRole("button", { name: "从书架取下" }),
    ).toBeVisible();
    await page.screenshot({ path: ".local/building-notebook.png" });
    const docs = await api(
      "GET",
      `/worlds/${room.id}/documents?collection=${shelf.payload.collectionId}`,
    );
    if (docs.items.length !== 1) throw Error("work not published");
    const entries = await api(
      "GET",
      `/worlds/${room.id}/documents/${docs.items[0].id}/entries`,
    );
    if (entries.items.length !== 7) throw Error("entries not saved");
    await page.getByLabel("作品正文").fill("离线未提交草稿");
    await page.reload();
    await page.getByRole("button", { name: "书屋活动", exact: true }).click();
    await page.getByRole("button", { name: "我的作品", exact: true }).click();
    await page.getByRole("button", { name: /我的小屋笔记本.*已上架/ }).click();
    await expect(page.getByLabel("作品正文")).toHaveValue("离线未提交草稿");
    // A committed response is deliberately lost; retry must not append twice.
    await page.getByLabel("作品正文").fill("响应丢失也只保存一次");
    let lost = false;
    await page.route("**/content/commands", async (route) => {
      if (!lost) {
        lost = true;
        const r = await route.fetch();
        expect(r.status(), await r.text()).toBe(201);
        await route.abort();
      } else await route.continue();
    });
    await page.getByRole("button", { name: "保存正文", exact: true }).click();
    await expect(page.locator(".scene-content-panel")).toContainText(
      "离线或网络中断",
    );
    await page.reload();
    await page.getByRole("button", { name: "书屋活动", exact: true }).click();
    await page.getByRole("button", { name: "我的作品", exact: true }).click();
    await page.getByRole("button", { name: /我的小屋笔记本.*已上架/ }).click();
    await expect
      .poll(async () => {
        const r = await api(
          "GET",
          `/worlds/${room.id}/documents/${docs.items[0].id}/entries`,
        );
        return r.items.length;
      })
      .toBe(8);
    await page.unroute("**/content/commands");
    await expect(page.locator(".scene-content-panel")).not.toContainText(
      "等待同步",
    );
    await page
      .getByRole("button", { name: "修改这一条", exact: true })
      .first()
      .click();
    await page.getByLabel("作品正文").fill("本机修改");
    await api("POST", `/worlds/${room.id}/content/commands`, {
      idempotencyKey: randomUUID(),
      deviceId,
      commands: [
        {
          op: "entry.edit",
          id: entries.items[0].id,
          expectedRevision: 1,
          text: "另一台设备的修改",
        },
      ],
    });
    await page.getByRole("button", { name: "保存正文", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "比较本机与云端正文" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "比较本机与云端正文" }).click();
    await expect(page.getByLabel("正文冲突对照")).toContainText(
      "另一台设备的修改",
    );
    await page.getByLabel("合并后的文字").fill("本机修改；另一台设备的修改");
    await page.getByRole("button", { name: "按合并文字重试" }).click();
    await expect
      .poll(async () => {
        const r = await api(
          "GET",
          `/worlds/${room.id}/content/entries/${entries.items[0].id}`,
        );
        return r.text;
      })
      .toBe("本机修改；另一台设备的修改");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: ".local/building-mobile.png" });
    if (errors.length) throw Error(errors.join("\n"));
    console.log(
      "PASS notebook seven entries, published, persisted draft, building controls, mobile.",
    );
    await writeFile(
      ".local/building-browser-result.json",
      JSON.stringify({
        parent: parent.id,
        room: room.id,
        device: shelf.id,
        errors,
      }),
    );
  } finally {
    await b.close();
  }
});
