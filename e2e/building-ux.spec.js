import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readCells } from "../open/packages/world-core/dist/index.js";
import { startDecorating } from "./creation-helpers.ts";

for (const mobile of [false, true]) {
  test(`building workflow: ${mobile ? "touch" : "mouse"}, save and opaque roofs`, async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      baseURL,
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 1000 },
      hasTouch: mobile,
      isMobile: mobile,
    });
    const page = await context.newPage(),
      errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const api = async (method, path, data) => {
      const r = await context.request.fetch("/api" + path, {
        method,
        data,
        headers: { origin: baseURL },
      });
      expect(r.ok(), await r.text()).toBe(true);
      return r.json();
    };
    try {
      await api("POST", "/auth/development", {
        name: "build_ux_" + randomUUID().slice(0, 8),
      });
      const home = await api("POST", "/worlds", { seed: 20261017 });
      let room = await api("POST", `/worlds/${home.id}/scenes/library`, {});
      const deviceId = randomUUID();
      const lease = await api("POST", `/worlds/${room.id}/lease`, { deviceId });
      room = await api("PUT", `/worlds/${room.id}`, {
        baseRevision: room.revision,
        deviceId,
        leaseToken: lease.token,
        idempotencyKey: randomUUID(),
        capabilities: [
          "constructionV1",
          "devicesV1",
          "sceneContentV1",
          "furnitureV1",
        ],
        operations: room.snapshot.entities
          .filter((e) => e.x > 9 && e.x < 33 && e.z > -25 && e.z < -1)
          .map((e) => ({ op: "remove", id: e.id })),
      });
      await context.addInitScript(
        (id) => sessionStorage.setItem("island-device", id),
        deviceId,
      );
      await page.goto(`/library?buildingCheck=1&world=${home.id}`);
      await startDecorating(page);
      await page.getByRole("navigation", { name: "场景编辑工具" }).getByRole("button", { name: "建造", exact: true }).click();
      const panel = page.getByLabel("建造与整理");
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
      const project = async (x, y, z) => {
        const p = await page.evaluate(
          async (coords) =>
            (
              await import("/src/building/diagnostics.ts")
            ).buildingDiagnostics.project(...coords),
          [x, y, z],
        );
        const box = await page.locator(".scene canvas").boundingBox();
        return { x: p.x + box.x, y: p.y + box.y };
      };
      const count = async () =>
        readCells(
          (await api("GET", `/worlds/${room.id}`)).snapshot.construction,
        ).size;
      const point = await project(19.5, 0.08, -10.5);
      if (mobile) {
        await page.touchscreen.tap(point.x, point.y);
        await expect(panel.getByRole("status")).toContainText("位置可用");
        expect(await count()).toBe(0);
        await panel.getByRole("button", { name: "放置", exact: true }).click();
      } else {
        await page.mouse.move(point.x, point.y);
        await expect(panel.getByRole("status")).toContainText("位置可用");
        expect(await count()).toBe(0);
        await page.mouse.click(point.x, point.y);
      }
      await expect.poll(count).toBe(1);
      // The target advances to the next layer, keeping the same material.
      await expect(panel.locator(".building-position")).toContainText(
        "第 2 层",
      );
      for (let layer = 2; layer <= 5; layer++) {
        await panel.getByRole("button", { name: "放置", exact: true }).click();
        await expect.poll(count).toBe(layer);
      }
      await panel.getByRole("button", { name: "展开物件与说明" }).click();
      await panel.getByLabel("淡化高处方块，看看屋里").check();
      const high = () =>
        page.evaluate(async () => {
          const probe = (await import("/src/building/diagnostics.ts"))
            .buildingDiagnostics;
          return (probe.inspectBlocks?.() ?? []).filter((m) =>
            m.name.endsWith("high"),
          );
        });
      await expect
        .poll(async () => (await high()).some((m) => m.opacity === 0.14))
        .toBe(true);
      await page.getByRole("button", { name: "完成搭建", exact: true }).click();
      await expect
        .poll(async () =>
          (await high()).every((m) => m.opacity === 1 && !m.transparent),
        )
        .toBe(true);
      await page.reload();
      await expect.poll(count).toBe(5);
      await expect.poll(async () => (await high()).length).toBeGreaterThan(0);
      expect((await high()).every((m) => m.opacity === 1)).toBe(true);
      await startDecorating(page);
      await page.getByRole("navigation", { name: "场景编辑工具" }).getByRole("button", { name: "建造", exact: true }).click();
      await panel.getByRole("button", { name: "定位绿色建造区" }).click();
      // An orbit drag must never place a block.
      const drag = await project(16.5, 0.08, -8.5);
      if (mobile) {
        const cdp = await context.newCDPSession(page);
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: drag.x, y: drag.y }],
        });
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: drag.x + 60, y: drag.y + 25 }],
        });
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
        await cdp.detach();
      } else {
        await page.mouse.move(drag.x, drag.y);
        await page.mouse.down();
        await page.mouse.move(drag.x + 60, drag.y + 25, { steps: 8 });
        await page.mouse.up();
      }
      expect(await count()).toBe(5);
      await panel.getByRole("button", { name: "定位绿色建造区" }).click();
      if (mobile)
        await panel.getByRole("button", { name: "木块", exact: true }).click();
      else await page.keyboard.press("2");
      await expect(
        panel.getByRole("button", { name: "木块", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      const second = await project(17.5, 0.08, -10.5);
      if (mobile) {
        await page.touchscreen.tap(second.x, second.y);
        await panel.getByRole("button", { name: "放置", exact: true }).click();
      } else await page.mouse.click(second.x, second.y);
      await expect.poll(count).toBe(6);
      const cells = readCells(
        (await api("GET", `/worlds/${room.id}`)).snapshot.construction,
      );
      expect(
        [...cells.values()].filter((v) => v.definitionId === "island:wood"),
      ).toHaveLength(1);
      if (mobile)
        await panel
          .getByRole("button", { name: "撤销 · Z", exact: true })
          .click();
      else await page.keyboard.press("z");
      await expect.poll(count).toBe(5);
      // Remove the top block without affecting the supporting column, then undo.
      const cameraBefore = await project(19.5, 5.01, -10.5);
      await page.getByRole("button", { name: "铲子", exact: true }).click();
      const cameraAfter = await project(19.5, 5.01, -10.5);
      expect(cameraAfter.x).toBeCloseTo(cameraBefore.x, 0);
      expect(cameraAfter.y).toBeCloseTo(cameraBefore.y, 0);
      const top = await project(19.5, 5.01, -10.5);
      if (mobile) await page.touchscreen.tap(top.x, top.y);
      else await page.mouse.click(top.x, top.y);
      await expect(
        panel.getByRole("button", { name: "确认整理" }),
      ).toBeEnabled();
      await page.getByRole("button", { name: "整理此处", exact: true }).click();
      await expect.poll(count).toBe(4);
      await panel
        .getByRole("button", { name: "撤销 · Z", exact: true })
        .click();
      await expect.poll(count).toBe(5);
      await page.screenshot({
        path: `.local/building-ux-${mobile ? "mobile" : "desktop"}.png`,
      });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
