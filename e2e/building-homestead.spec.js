import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { islandGrid } from "../open/packages/contracts/dist/index.js";
import {
  emptyBirdPlay,
  readCells,
} from "../open/packages/world-core/dist/index.js";

for (const touch of [false, true]) {
  test(`main island plot: ${touch ? "touch" : "desktop"} build, save, visit and undo`, async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      baseURL,
      viewport: touch
        ? { width: 390, height: 844 }
        : { width: 1440, height: 1000 },
      hasTouch: touch,
      isMobile: touch,
    });
    const viewer = await browser.newContext({ baseURL });
    try {
      const api = async (ctx, method, path, data) => {
        const response = await ctx.request.fetch("/api" + path, {
          method,
          headers: { origin: baseURL },
          data,
        });
        expect(response.ok(), await response.text()).toBe(true);
        return response.json();
      };
      await api(context, "POST", "/auth/development", {
        name: "plot_" + randomUUID().slice(0, 8),
      });
      const home = await api(context, "POST", "/worlds", { seed: 20261017 });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const openPlot = async () => {
        await page
          .getByRole("navigation", { name: "全场景主菜单" })
          .getByRole("button", { name: "建造", exact: true })
          .click();
        await page.getByRole("button", { name: /搭房子/ }).click();
      };
      const count = async () =>
        readCells(
          (await api(context, "GET", "/worlds/" + home.id)).snapshot
            .construction,
        ).size;
      const project = async (gx, gy, gz) => {
        const { x, y, z } = islandGrid.origin;
        const p = await page.evaluate(
          async (coords) =>
            (
              await import("/src/building/diagnostics.ts")
            ).buildingDiagnostics.project(...coords),
          [x + gx, y + gy, z + gz],
        );
        const b = await page.locator(".scene canvas").boundingBox();
        return { x: p.x + b.x, y: p.y + b.y };
      };
      const hasWood = (p) =>
        p.evaluate(async () => {
          const probe = (await import("/src/building/diagnostics.ts"))
            .buildingDiagnostics;
          return (
            probe
              .inspectBlocks?.()
              .some((m) => m.name.includes("island:wood")) ?? false
          );
        });
      await page.goto("/island?buildingCheck=1");
      await openPlot();
      const panel = page.getByLabel("建造与整理");
      await panel.getByRole("button", { name: "木块", exact: true }).click();
      await panel.getByRole("button", { name: "定位绿色建造区" }).click();
      await expect
        .poll(() =>
          page.evaluate(
            async () =>
              !!(await import("/src/building/diagnostics.ts"))
                .buildingDiagnostics.project,
          ),
        )
        .toBe(true);
      const p = await project(8.5, 0.215, 10.5);
      if (touch) {
        await page.touchscreen.tap(p.x, p.y);
        await expect(panel.getByRole("status")).toContainText("位置可用");
        expect(await count()).toBe(0);
        await panel.getByRole("button", { name: "放置", exact: true }).tap();
      } else await page.mouse.click(p.x, p.y);
      await expect.poll(count).toBe(1);
      await panel.getByRole("button", { name: "完成搭建" }).click();
      await page.reload();
      await expect.poll(() => hasWood(page)).toBe(true);
      const share = await api(
        context,
        "PUT",
        "/worlds/" + home.id + "/sharing",
        { sharing: "link" },
      );
      await api(viewer, "POST", "/auth/development", {
        name: "visit_" + randomUUID().slice(0, 8),
      });
      const guest = await viewer.newPage();
      await guest.goto(
        "/visit/" +
          home.id +
          "?buildingCheck=1&t=" +
          encodeURIComponent(share.shareToken),
      );
      await expect.poll(() => hasWood(guest)).toBe(true);
      await guest.getByRole("button", { name: "建造", exact: true }).click();
      await expect(guest.getByRole("button", { name: /搭房子/ })).toHaveCount(
        0,
      );
      // Keep the construction camera on the plot when leaving the editor.
      const walking = page.getByRole("button", {
        name: "停下脚步",
        exact: true,
      });
      if (await walking.isVisible()) await walking.click();
      await openPlot();
      await panel.getByRole("button", { name: "拆除", exact: true }).click();
      await expect(page.locator(".scene canvas")).toHaveCSS("cursor", /url\(.*svg/);
      const top = await project(8.5, 1.001, 10.5);
      if (touch) await page.touchscreen.tap(top.x, top.y);
      else await page.mouse.click(top.x, top.y);
      await expect(panel.getByRole("button", { name: "确认整理" })).toHaveCount(0);
      await expect.poll(count).toBe(0);
      await panel.getByRole("button", { name: /撤销/ }).click();
      await expect.poll(count).toBe(1);
      await panel.getByRole("button", { name: "搭方块", exact: true }).click();
      await panel.getByLabel("搭法").selectOption(touch ? "floor" : "wall");
      if (!touch) await panel.getByLabel("墙高").selectOption("2");
      const start = await project(5.5, 0.215, 11.5);
      const end = await project(9.5, 0.01, 13.5);
      if (touch) {
        await page.touchscreen.tap(start.x, start.y);
        await page.touchscreen.tap(end.x, end.y);
        const blocked = await project(9.5, 0.01, 9.5);
        await page.touchscreen.tap(blocked.x, blocked.y);
        await expect(panel.getByRole("status")).toContainText("已有方块");
        await expect(
          panel.getByRole("button", { name: "确认搭建" }),
        ).toBeDisabled();
        await page.touchscreen.tap(end.x, end.y);
      } else {
        await page.mouse.move(start.x, start.y);
        await page.mouse.down();
        await page.mouse.move(end.x, end.y, { steps: 6 });
        await page.mouse.up();
      }
      const added = touch ? 15 : 10;
      await expect(panel.getByRole("status")).toContainText(`已选 ${added} 格`);
      expect(await count()).toBe(1);
      await panel.getByRole("button", { name: "确认搭建" }).click();
      await expect.poll(count).toBe(1 + added);
      await panel.getByRole("button", { name: /撤销/ }).click();
      await expect.poll(count).toBe(1);
      if (!touch) {
        // Two independent gestures can share one autosave. Together they exceed 256 targets.
        const saves = [];
        page.on("request", (request) => {
          if (
            request.method() === "PUT" &&
            new URL(request.url()).pathname === "/api/worlds/" + home.id
          )
            saves.push(request.postDataJSON());
        });
        const wall = async (z, height, count) => {
          await panel.getByLabel("墙高").selectOption(String(height));
          const from = await project(1.5, 0.215, z);
          const to = await project(16.5, 0.01, z);
          await page.mouse.click(from.x, from.y);
          await page.mouse.click(to.x, to.y);
          await expect(panel.getByRole("status")).toContainText(
            `已选 ${count} 格`,
          );
          await panel.getByRole("button", { name: "确认搭建" }).click();
        };
        await wall(3.5, 9, 144);
        await wall(6.5, 8, 128);
        await expect.poll(count).toBe(273);
        expect(
          saves.some(
            (save) => save.leaseToken && save.operations[0]?.op === "replace",
          ),
        ).toBe(true);
        await panel.getByRole("button", { name: /撤销/ }).click();
        await expect.poll(count).toBe(145);
        await panel.getByRole("button", { name: /撤销/ }).click();
        await expect.poll(count).toBe(1);
      }
      await panel.getByLabel("搭法").selectOption(touch ? "slab" : "stairs");
      if (!touch) await panel.getByRole("button", { name: /旋转楼梯/ }).click();
      const point = await project(8.5, 0.215, 12.5);
      if (touch) {
        await page.touchscreen.tap(point.x, point.y);
        await panel.getByRole("button", { name: "放置", exact: true }).tap();
      } else await page.mouse.click(point.x, point.y);
      const blockAt = async () =>
        readCells(
          (await api(context, "GET", "/worlds/" + home.id)).snapshot
            .construction,
        ).get("8,0,12");
      await expect.poll(blockAt).toMatchObject({
        form: touch ? "slab" : "stairs",
        rotation: touch ? 0 : 1,
      });
      if (touch) {
        const { form, ...wholeBlock } = await blockAt();
        const top = await project(8.5, 0.5, 12.5);
        await page.touchscreen.tap(top.x, top.y);
        await panel.getByRole("button", { name: "放置", exact: true }).tap();
        await expect.poll(blockAt).toEqual(wholeBlock);
        await panel.getByRole("button", { name: /撤销/ }).click();
        await expect.poll(blockAt).toMatchObject({ form: "slab" });
      }
      await panel.getByLabel("搭法").selectOption("door");
      const turn = panel.getByRole("button", { name: /旋转木门/ });
      if (!touch) {
        await expect(turn).toContainText("东侧");
        await turn.click();
      }
      await expect(turn).toContainText(touch ? "北侧" : "南侧");
      // The desktop door was turned twice from the default, about the cell centre.
      const panelPoint = (localX, height, localZ) =>
        project(
          10 + (touch ? localX : 1 - localX),
          height,
          10 + (touch ? localZ : 1 - localZ),
        );
      const foot = await project(10.5, 0.215, 10.5);
      const tap = (point) =>
        touch
          ? page.touchscreen.tap(point.x, point.y)
          : page.mouse.click(point.x, point.y);
      await tap(foot);
      if (touch)
        await panel.getByRole("button", { name: "放置", exact: true }).tap();
      const doorState = async () => {
        const cells = readCells(
          (await api(context, "GET", "/worlds/" + home.id)).snapshot
            .construction,
        );
        return [cells.get("10,0,10")?.door, cells.get("10,1,10")?.door];
      };
      await expect.poll(doorState).toEqual(["lowerClosed", "upperClosed"]);
      await panel.getByRole("button", { name: "完成搭建" }).click();
      await expect(panel).toBeHidden();
      await tap(await panelPoint(0.6, 1.35, 0.06));
      await expect.poll(doorState).toEqual(["lowerOpen", "upperOpen"]);
      await guest.reload();
      await expect
        .poll(() =>
          guest.evaluate(async () =>
            (await import("/src/building/diagnostics.ts")).buildingDiagnostics
              .inspectBlocks?.()
              .some((m) => m.name.includes("lowerOpen")),
          ),
        )
        .toBe(true);
      await tap(await panelPoint(0.06, 1.3, 0.65));
      await expect.poll(doorState).toEqual(["lowerClosed", "upperClosed"]);
      await openPlot();
      await panel.getByRole("button", { name: "拆除", exact: true }).click();
      await tap(await panelPoint(0.6, 1.4, 0.06));
      await expect(panel.getByRole("button", { name: "确认整理" })).toHaveCount(0);
      await expect.poll(doorState).toEqual([undefined, undefined]);
      // Stay in shovel mode to remove a second object, then undo each edit.
      await tap(await project(8.5, 1.001, 10.5));
      await expect.poll(count).toBe(1);
      await panel.getByRole("button", { name: /撤销/ }).click();
      await expect.poll(count).toBe(2);
      await panel.getByRole("button", { name: /撤销/ }).click();
      await expect.poll(doorState).toEqual(["lowerClosed", "upperClosed"]);
      expect(errors).toEqual([]);
    } finally {
      await viewer.close();
      await context.close();
    }
  });
}

test("a walking islander climbs the steps into a 7×7 house; glass and exterior walls stop the player and mount", async ({
  page,
  baseURL,
}) => {
  const { houseFixture } =
    await import("../open/packages/world-core/fixtures/building.ts");
  const { diffWorld, packCells } =
    await import("../open/packages/world-core/dist/index.js");
  const api = async (method, path, data) => {
    const response = await page.request.fetch("/api" + path, {
      method,
      headers: { origin: baseURL },
      data,
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  await api("POST", "/auth/development", {
    name: "walk_" + randomUUID().slice(0, 8),
  });
  const home = await api("POST", "/worlds", { seed: 20261017 });
  const deviceId = randomUUID();
  const lease = await api("POST", "/worlds/" + home.id + "/lease", {
    deviceId,
  });
  const houseCells = readCells(houseFixture());
  for (const x of [5, 6])
    houseCells.set(`${x},0,2`, {
      definitionId: "island:wood",
      definitionVersion: 1,
      rotation: 0,
      form: "stairs",
    });
  for (const [y, door] of [
    [1, "lowerOpen"],
    [2, "upperOpen"],
  ])
    houseCells.set(`5,${y},3`, {
      definitionId: "island:wood",
      definitionVersion: 1,
      rotation: 0,
      door,
    });
  const house = packCells(houseCells, islandGrid);
  await api("PUT", "/worlds/" + home.id, {
    baseRevision: home.revision,
    deviceId,
    leaseToken: lease.token,
    idempotencyKey: randomUUID(),
    capabilities: [
      "constructionV1",
      "devicesV1",
      "sceneContentV1",
      "islandBuildingV1",
      "buildingDoorsV1",
      "blockFormsV1",
    ],
    operations: diffWorld(home.snapshot, {
      ...home.snapshot,
      construction: house,
    }),
  });
  // Supply a caught bird to this browser while keeping world saves on the test API.
  await page.route("**/api/birds/" + home.id, (route) =>
    route.fulfill({
      json: {
        state: { ...emptyBirdPlay(), caught: ["zapdos"] },
        giftReady: false,
        serverTime: Date.now(),
      },
    }),
  );
  await page.goto("/island?buildingCheck=1");
  const pose = () =>
    page.evaluate(
      async () =>
        (await import("/src/building/diagnostics.ts")).buildingDiagnostics
          .player,
    );
  await expect.poll(pose).toBeTruthy();
  const { x, y, z } = islandGrid.origin;
  await page.evaluate(
    (at) =>
      window.dispatchEvent(
        new CustomEvent("island-society-visit", { detail: at }),
      ),
    { x: x + 5.5, z: z + 1 },
  );
  await expect
    .poll(async () => Math.abs((await pose()).x - x - 5.5))
    .toBeLessThan(0.2);
  await page.evaluate(
    async (at) => {
      (await import("/src/player/avatar.ts")).moveBus.send(at.x, at.z);
    },
    { x: x + 5.5, z: z + 2.05 },
  );
  await expect
    .poll(async () => Math.abs((await pose()).y - y - 0.5))
    .toBeLessThan(0.03);
  await page.evaluate(
    async (at) =>
      (await import("/src/player/avatar.ts")).moveBus.send(at.x, at.z),
    { x: x + 5.5, z: z + 6 },
  );
  await expect
    .poll(async () => Math.abs((await pose()).z - z - 6), { timeout: 15000 })
    .toBeLessThan(0.4);
  await expect
    .poll(async () => Math.abs((await pose()).y - y - 1))
    .toBeLessThan(0.15);
  await page.evaluate(
    async (at) =>
      (await import("/src/player/avatar.ts")).moveBus.send(at.x, at.z),
    { x: x + 13, z: z + 6 },
  );
  await expect.poll(async () => (await pose()).x - x).toBeGreaterThan(8.3);
  await page.waitForTimeout(550);
  expect((await pose()).x - x).toBeLessThan(8.62);

  await page.evaluate(
    (at) =>
      window.dispatchEvent(
        new CustomEvent("island-society-visit", { detail: at }),
      ),
    { x: x - 2, z: z + 6 },
  );
  await expect
    .poll(async () => Math.abs((await pose()).x - x + 2))
    .toBeLessThan(0.2);
  await page
    .getByRole("navigation", { name: "全场景主菜单" })
    .getByRole("button", { name: "伙伴", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "伙伴", exact: true })
    .getByRole("button", { name: /^闪电鸟.*跟随中/ })
    .click();
  await page.getByRole("button", { name: "骑上", exact: true }).click();
  await expect(page.locator(".dismount-button")).toContainText("闪电鸟");
  await page.evaluate(
    async (at) =>
      (await import("/src/player/avatar.ts")).moveBus.send(at.x, at.z),
    { x: x + 7, z: z + 6 },
  );
  await expect.poll(async () => (await pose()).x - x).toBeGreaterThan(-1.1);
  await page.waitForTimeout(800);
  expect((await pose()).x - x).toBeLessThan(3);
  await expect(page.locator(".dismount-button")).toBeVisible();
});

test("a full main island plot reloads all 4096 blocks", async ({
  page,
  baseURL,
}, testInfo) => {
  const { packCells } =
    await import("../open/packages/world-core/dist/index.js");
  const api = async (method, path, data) => {
    const response = await page.request.fetch("/api" + path, {
      method,
      headers: { origin: baseURL },
      data,
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  await api("POST", "/auth/development", {
    name: "full_" + randomUUID().slice(0, 8),
  });
  const home = await api("POST", "/worlds", { seed: 20261017 });
  const deviceId = randomUUID();
  await page.addInitScript(
    (id) => sessionStorage.setItem("island-device", id),
    deviceId,
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  const openPlot = async () => {
    await page.goto("/island?buildingCheck=1");
    await page
      .getByRole("navigation", { name: "全场景主菜单" })
      .getByRole("button", { name: "建造", exact: true })
      .click();
    await page.getByRole("button", { name: /搭房子/ }).click();
    await expect(page.getByLabel("建造与整理")).toBeVisible();
  };
  const frameP95 = () =>
    page.evaluate(async () => {
      const probe = (await import("/src/building/diagnostics.ts"))
        .buildingDiagnostics;
      for (let i = 0; i < 40; i++) await new Promise(requestAnimationFrame);
      probe.frameMs.length = 0;
      for (let i = 0; i < 120; i++) await new Promise(requestAnimationFrame);
      const frames = probe.frameMs.slice().sort((a, b) => a - b);
      if (!frames.length) throw Error("missing render frames");
      return frames[Math.ceil(frames.length * 0.95) - 1];
    });
  await openPlot();
  const emptyP95 = await frameP95();
  const cells = new Map();
  const wood = {
    definitionId: "island:wood",
    definitionVersion: 1,
    rotation: 0,
  };
  for (let x = 0; x < 16; x++)
    for (let z = 0; z < 16; z++)
      for (let y = 0; y < 16; y++) cells.set([x, y, z].join(","), wood);
  const snapshot = {
    ...home.snapshot,
    construction: packCells(cells, islandGrid),
  };
  const lease = await api("POST", "/worlds/" + home.id + "/lease", {
    deviceId,
  });
  const start = performance.now();
  const saved = await api("PUT", "/worlds/" + home.id, {
    baseRevision: home.revision,
    deviceId,
    leaseToken: lease.token,
    idempotencyKey: randomUUID(),
    capabilities: [
      "constructionV1",
      "devicesV1",
      "sceneContentV1",
      "islandBuildingV1",
    ],
    operations: [{ op: "replace", snapshot }],
  });
  const saveMs = performance.now() - start;
  expect(readCells(saved.snapshot.construction).size).toBe(4096);
  await openPlot();
  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await import("/src/building/diagnostics.ts")).buildingDiagnostics
          .inspectBlocks?.()
          .some((m) => m.name.includes("island:wood")),
      ),
    )
    .toBe(true);
  const metrics = {
    emptyP95,
    fullP95: await frameP95(),
    saveMs,
    snapshotBytes: Buffer.byteLength(JSON.stringify(saved.snapshot)),
  };
  await testInfo.attach("main-island-capacity", {
    body: JSON.stringify(metrics),
    contentType: "application/json",
  });
  console.info("Main island 4096 blocks", JSON.stringify(metrics));
});
