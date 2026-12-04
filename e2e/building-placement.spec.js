import { test, chromium, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { startDecorating } from "./creation-helpers.ts";

test("three-dimensional previews, named materials and actual ground/platform placement", async ({
  baseURL,
}) => {
  const origin = baseURL;
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    hasTouch: true,
  });
  const page = await context.newPage(),
    errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    const api = async (method, path, data) => {
      const response = await context.request.fetch(origin + "/api" + path, {
        method,
        data,
        headers: { origin },
      });
      if (!response.ok()) throw Error(await response.text());
      return response.json();
    };
    await api("POST", "/auth/development", {
      name: "placement_" + randomUUID().slice(0, 8),
    });
    const parent = await api("POST", "/worlds", {
      name: "地面摆放验收",
      seed: 20261017,
    });
    let room = await api("POST", `/worlds/${parent.id}/scenes/library`, {});
    const deviceId = randomUUID(),
      lease = await api("POST", `/worlds/${room.id}/lease`, { deviceId });
    const operations = room.snapshot.entities
      .filter((e) => e.x > 4 && e.x < 34 && e.z > -29 && e.z < -1)
      .map((e) => ({ op: "remove", id: e.id }));
    for (let x = 1; x <= 3; x++)
      for (let z = 1; z <= 3; z++)
        operations.push({
          op: "block.set",
          cell: { x, y: 0, z },
          expected: null,
          value: { definitionId: "island:stone", definitionVersion: 1 },
        });
    room = await api("PUT", `/worlds/${room.id}`, {
      baseRevision: room.revision,
      deviceId,
      leaseToken: lease.token,
      idempotencyKey: randomUUID(),
      capabilities: ["constructionV1", "devicesV1", "sceneContentV1"],
      operations,
    });
    await context.addInitScript(
      (id) => sessionStorage.setItem("island-device", id),
      deviceId,
    );
    await page.goto(origin + "/library?buildingCheck=1&world=" + parent.id);
    const panel = page.getByLabel("建造与整理"),
      confirm = panel.getByRole("button", { name: "放置", exact: true });
    await startDecorating(page);
    await page.getByRole("button", { name: "装置", exact: true }).click();
    await panel.getByRole("button", { name: "展开物件与说明" }).click();
    await expect(panel.locator(".item-preview canvas")).toBeVisible();
    await panel
      .getByRole("group", { name: "摆什么" })
      .getByRole("button", { name: "命名牌", exact: true })
      .click();
    await expect(panel.getByLabel("所选物件说明")).toContainText(
      "带支架的立体小牌",
    );
    await page.keyboard.press("r");
    await expect(
      panel.getByRole("button", { name: "旋转，当前朝向 90 度" }),
    ).toBeVisible();
    await page.screenshot({ path: ".local/placement-3d-panel.png" });
    await expect
      .poll(() =>
        page.evaluate(
          async () =>
            !!(await import("/src/building/diagnostics.ts")).buildingDiagnostics
              .project,
        ),
      )
      .toBe(true);
    const pick = async (x, y, z, double = false) => {
      const position = await page.evaluate(
        async ([x, y, z]) =>
          (
            await import("/src/building/diagnostics.ts")
          ).buildingDiagnostics.project(x, y, z),
        [x, y, z],
      );
      if (double) await page.locator(".scene canvas").click({ position });
      else {
        const box = await page.locator(".scene canvas").boundingBox();
        await page.mouse.move(box.x + position.x, box.y + position.y);
      }
    };
    await panel.getByRole("button", { name: "定位绿色建造区" }).click();
    await expect(
      panel.getByRole("button", { name: "展开物件与说明" }),
    ).toBeVisible();
    await page.waitForTimeout(200);
    await pick(8.5, 0.08, -20.5);
    await expect(panel.getByRole("status")).toContainText("不在绿色建造区内");
    await expect(confirm).toBeDisabled();
    await pick(8.5, 0.08, -20.5, true);
    expect(
      (await api("GET", `/worlds/${room.id}`)).snapshot.devices ?? [],
    ).toHaveLength(0);
    await pick(24.5, 0.08, -15.5);
    await expect(panel.getByRole("status")).toContainText("位置可用");
    await page.screenshot({ path: ".local/placement-3d-ghost.png" });
    expect(
      (await api("GET", `/worlds/${room.id}`)).snapshot.devices ?? [],
    ).toHaveLength(0);
    await pick(24.5, 0.08, -15.5, true);
    await expect
      .poll(
        async () =>
          (await api("GET", `/worlds/${room.id}`)).snapshot.devices?.length,
      )
      .toBe(1);
    let saved = (await api("GET", `/worlds/${room.id}`)).snapshot.devices[0];
    expect(saved.placement).toMatchObject({
      state: "placed",
      x: 24.5,
      y: 0,
      z: -15.5,
      rotation: 1,
      support: { type: "ground" },
    });
    await panel.getByRole("button", { name: "展开物件与说明" }).click();
    await panel
      .getByRole("group", { name: "摆什么" })
      .getByRole("button", { name: "告示牌", exact: true })
      .click();
    await panel.getByRole("button", { name: "收起面板选位置" }).click();
    await pick(14.5, 1.01, -19.5);
    await expect(panel.getByRole("status")).toContainText("位置可用");
    await pick(14.5, 1.01, -19.5, true);
    await expect
      .poll(
        async () =>
          (await api("GET", `/worlds/${room.id}`)).snapshot.devices?.length,
      )
      .toBe(2);
    saved = (await api("GET", `/worlds/${room.id}`)).snapshot.devices.find(
      (d) => d.definitionId === "island:sign",
    );
    expect(saved.placement.y).toBe(1);
    expect(saved.placement.support.type).toBe("blockTop");
    await page.reload();
    await startDecorating(page);
    await page.getByRole("navigation", { name: "场景编辑工具" }).getByRole("button", { name: "建造", exact: true }).click();
    await panel.getByRole("button", { name: "展开物件与说明" }).click();
    for (const [name, description] of [
      ["石块", "不透明的实心石块"],
      ["木块", "带木纹的实心方块"],
      ["玻璃", "能看穿，但角色不能穿过"],
    ]) {
      await panel
        .getByRole("group", { name: "材料", exact: true })
        .getByRole("button", { name, exact: true })
        .click();
      await expect(panel.getByLabel("所选物件说明")).toContainText(description);
    }
    await page.screenshot({ path: ".local/placement-glass-description.png" });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(panel.locator(".item-preview canvas")).toBeVisible();
    await page.screenshot({ path: ".local/placement-mobile-panel.png" });
    await panel.getByRole("button", { name: "定位绿色建造区" }).click();
    await page.waitForTimeout(200);
    await pick(21.5, 0.08, -12.5);
    await expect(panel.getByRole("status")).toContainText("位置可用");
    await page.screenshot({ path: ".local/placement-mobile-ground.png" });
    const tap = await page.evaluate(async () =>
      (
        await import("/src/building/diagnostics.ts")
      ).buildingDiagnostics.project(21.5, 0.08, -12.5),
    );
    const canvasBox = await page.locator(".scene canvas").boundingBox();
    await page.touchscreen.tap(canvasBox.x + tap.x, canvasBox.y + tap.y);
    await confirm.click();
    await expect
      .poll(async () =>
        (
          await api("GET", `/worlds/${room.id}`)
        ).snapshot.construction.chunks.reduce(
          (sum, c) => sum + c.cells.length,
          0,
        ),
      )
      .toBe(10);
    await page.getByLabel("撤销修改").click();
    await expect
      .poll(async () =>
        (
          await api("GET", `/worlds/${room.id}`)
        ).snapshot.construction.chunks.reduce(
          (sum, c) => sum + c.cells.length,
          0,
        ),
      )
      .toBe(9);

    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
