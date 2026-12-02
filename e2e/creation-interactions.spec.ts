import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { openCreationWorkshop } from "./creation-helpers";
import {
  creationPlacementError,
  groundHeight,
} from "../open/packages/world-core/dist/index.js";

async function login(page: Page) {
  expect(
    (
      await page.request.post("/api/auth/development", {
        data: { name: `abilities_${randomUUID().slice(0, 8)}` },
      })
    ).ok(),
  ).toBe(true);
}
async function player(page: Page) {
  return page.evaluate(
    async () =>
      (await import(/* @vite-ignore */ "/src/building/diagnostics.ts"))
        .buildingDiagnostics.player,
  );
}
async function move(page: Page, x: number, z: number) {
  await page.evaluate(
    async ({ x, z }) =>
      (await import(/* @vite-ignore */ "/src/player/avatar.ts")).moveBus.send(
        x,
        z,
      ),
    { x, z },
  );
}
async function standNear(page: Page, f: any, dx: number, dz: number) {
  const stop = page.getByRole("button", { name: "停下脚步", exact: true });
  if (await stop.isVisible()) await stop.click();
  await page.evaluate(
    async ({ x, z }) => {
      const { learningTravel } = await import(
        /* @vite-ignore */ "/src/learning/travel.ts"
      );
      learningTravel.pending = {
        worldId: learningTravel.worldId,
        scene: "island",
        position: { x, z, yaw: 0 },
      };
    },
    { x: f.x + dx, z: f.z + dz },
  );
  await page.getByRole("button", { name: "化身行走", exact: true }).click();
  await expect
    .poll(async () => {
      const p = await player(page);
      return p ? Math.hypot(p.x - f.x - dx, p.z - f.z - dz) : 999;
    })
    .toBeLessThan(0.1);
}
for (const mobile of [false, true])
  test(`custom chair, table and light work in the real scene (${mobile ? "mobile" : "desktop"})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    page.on("dialog", (d) => void d.accept());
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await login(page);
    await page.goto("/island?buildingCheck=1");
    await openCreationWorkshop(page);
    const dialog = page.getByRole("dialog", { name: "物品工坊", exact: true });
    // User-facing templates create fully editable, validated definitions.
    for (const [kind, name] of [
      ["椅子", "我的小椅子"],
      ["桌子", "我的小桌子"],
      ["灯", "我的小灯"],
    ]) {
      await dialog
        .getByRole("button", { name: `从${kind}开始`, exact: true })
        .click();
      await expect(
        dialog.getByRole("checkbox", { name: "按部件碰撞，可以站上顶面" }),
      ).toBeChecked();
      if (kind === "椅子")
        await expect(
          dialog.getByRole("checkbox", { name: "将此方块设为座面" }),
        ).toBeChecked();
      if (kind === "灯") {
        await dialog
          .getByRole("combobox", { name: "选中部件" })
          .selectOption({ label: "3. 球体" });
        await expect(
          dialog.getByRole("checkbox", { name: "将此部件设为光源" }),
        ).toBeChecked();
        await dialog.getByRole("button", { name: "切换夜晚预览" }).click();
        await page.waitForTimeout(1500); // Allow the demand-rendered WebGL preview to settle.
        await page.screenshot({
          path: `.local/creation-light-editor-${mobile ? "mobile" : "desktop"}.png`,
        });
      }
      await dialog
        .getByRole("button", { name: "保存造物", exact: true })
        .click();
      await expect(
        dialog.getByRole("heading", { name, exact: true }),
      ).toBeVisible();
    }
    await dialog.getByRole("button", { name: "关闭物品工坊" }).click();
    const defs = (await (await page.request.get("/api/creations")).json())
      .items;
    const deviceId = await page.evaluate(() =>
      sessionStorage.getItem("island-device")!,
    );
    await page.goto("about:blank");
    let w = (await (await page.request.get("/api/worlds")).json())[0];
    // Test account only: use real API writes to prepare a clear test area.
    const placements: any[] = [];
    for (const def of defs) {
      let placed: any = null;
      for (let z = 55; z < 85 && !placed; z += 3)
        for (let x = 8; x < 60; x += 3) {
          const f = {
            id: randomUUID(),
            definitionId: def.id,
            definitionVersion: 1,
            blueprint: def.blueprint,
            x,
            z,
            rotation: def.blueprint.name === "我的小椅子" ? 1 : 0,
          };
          if (
            !creationPlacementError({ ...w.snapshot, creations: placements }, f)
          ) {
            placed = f;
            break;
          }
        }
      expect(placed).toBeTruthy();
      placements.push(placed);
    }
    const leaseResponse = await page.request.post(`/api/worlds/${w.id}/lease`, {
      data: { deviceId, takeover: true },
    });
    expect(leaseResponse.ok()).toBe(true);
    const lease = await leaseResponse.json();
    const save = await page.request.put(`/api/worlds/${w.id}`, {
      data: {
        baseRevision: w.revision,
        deviceId,
        leaseToken: lease.token,
        idempotencyKey: randomUUID(),
        capabilities: ["creationsV1", "creationInteractionsV1"],
        operations: placements.map((f) => ({
          op: "creation.put",
          id: f.id,
          value: f,
        })),
      },
    });
    expect(save.ok(), await save.text()).toBe(true);
    w = await save.json();
    await page.goto("/island?buildingCheck=1");
    await expect(
      page.getByRole("navigation", { name: "全场景主菜单" }),
    ).toBeVisible();
    const chair = placements.find((f) => f.blueprint.name === "我的小椅子"),
      table = placements.find((f) => f.blueprint.name === "我的小桌子");
    await standNear(page, chair, 1.8, 0);
    await expect(
      page.getByRole("button", { name: "坐在造物上", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "坐在造物上", exact: true }).click();
    await expect.poll(async () => (await player(page))?.sitting).toBe(true);
    expect((await player(page))?.y).toBeCloseTo(
      groundHeight(chair.x, chair.z) + 1.05,
      2,
    );
    await page.waitForTimeout(1500); // Let the follow camera finish its 1.1-second transition.
    await page.screenshot({
      path: `.local/creation-sitting-${mobile ? "mobile" : "desktop"}.png`,
    });
    await page.getByRole("button", { name: "从造物起身", exact: true }).click();
    await expect.poll(async () => (await player(page))?.sitting).toBe(false);
    await move(page, chair.x + 2, chair.z);
    await expect
      .poll(async () => (await player(page))?.x)
      .toBeGreaterThan(chair.x + 1.6);
    await standNear(page, table, 0, 1.6);
    await move(page, table.x, table.z);
    await page.getByRole("button", { name: "跳跃", exact: true }).click();
    const top = groundHeight(table.x, table.z) + 1.55;
    await expect
      .poll(async () => (await player(page))?.y, { timeout: 8000 })
      .toBeCloseTo(top, 2);
    await expect
      .poll(async () => {
        const p = await player(page);
        return Math.hypot(p.x - table.x, p.z - table.z);
      })
      .toBeLessThan(0.4);
    await page.waitForTimeout(1500); // Let the follow camera finish its 1.1-second transition.
    await page.screenshot({
      path: `.local/creation-standing-${mobile ? "mobile" : "desktop"}.png`,
    });
    await move(page, table.x, table.z + 2.5);
    await expect
      .poll(async () => (await player(page))?.z)
      .toBeGreaterThan(table.z + 2.1);
    await expect
      .poll(async () => (await player(page))?.y)
      .toBeLessThan(top - 0.8);
    const lights = await page.evaluate(async () =>
      (
        await import(/* @vite-ignore */ "/src/building/diagnostics.ts")
      ).buildingDiagnostics.creationLights?.(),
    );
    expect(lights).toHaveLength(1);
    expect(lights[0]).toMatchObject({ intensity: 4, distance: 6 });
    expect(errors).toEqual([]);
  });
