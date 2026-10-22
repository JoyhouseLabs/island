import { test, chromium, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { houseFixture } from "../open/packages/world-core/fixtures/building.ts";
import {
  diffWorld,
  removalError,
  readCells,
  packCells,
} from "../open/packages/world-core/dist/index.js";
test("actual avatar enters house, collides with glass/roof, sits on and leaves a raised bench", async () => {
  const origin = "http://127.0.0.1:5193",
    b = await chromium.launch({ channel: "chrome", headless: true }),
    c = await b.newContext({ viewport: { width: 1440, height: 1000 } }),
    p = await c.newPage();
  const api = async (method, path, data) => {
    const r = await c.request.fetch(origin + "/api" + path, {
      method,
      data,
      headers: { origin },
    });
    if (!r.ok()) throw Error(await r.text());
    return r.json();
  };
  try {
    await api("POST", "/auth/development", {
      name: "walk_" + randomUUID().slice(0, 8),
    });
    const parent = await api("POST", "/worlds", { seed: 20261017 });
    let room = await api("POST", `/worlds/${parent.id}/scenes/library`, {});
    const deviceId = randomUUID(),
      lease = await api("POST", `/worlds/${room.id}/lease`, { deviceId });
    const cells = readCells(houseFixture());
    for (let x = 12; x < 16; x++)
      for (let z = 13; z < 16; z++)
        cells.set(`${x},0,${z}`, {
          definitionId: "island:wood",
          definitionVersion: 1,
          rotation: 0,
        });
    const bench = {
      id: randomUUID(),
      kind: "bench",
      x: 26,
      z: -8,
      seed: 1,
      growth: 1,
    };
    const snapshot = {
      ...room.snapshot,
      entities: [
        ...room.snapshot.entities.filter((e) =>
          removalError(room.snapshot, e.id),
        ),
        bench,
      ],
      construction: packCells(cells),
      entityPlacements: [
        {
          entityId: bench.id,
          y: 1,
          support: { type: "blockTop", x: 13, y: 0, z: 14 },
        },
      ],
    };
    room = await api("PUT", `/worlds/${room.id}`, {
      baseRevision: room.revision,
      deviceId,
      idempotencyKey: randomUUID(),
      leaseToken: lease.token,
      capabilities: ["constructionV1", "devicesV1", "sceneContentV1"],
      operations: diffWorld(room.snapshot, snapshot),
    });
    await c.addInitScript(
      (id) => sessionStorage.setItem("island-device", id),
      deviceId,
    );
    await p.goto(origin + "/library?buildingCheck=1&world=" + parent.id);
    await expect(
      p.getByRole("button", { name: "布置书屋", exact: true }),
    ).toBeEnabled();
    const pos = () =>
      p.evaluate(
        async () =>
          (await import("/src/building/diagnostics.ts")).buildingDiagnostics
            .player,
      );
    const move = async (x, z) => {
      await p.evaluate(
        async ({ x, z }) =>
          (await import("/src/player/avatar.ts")).moveBus.send(x, z),
        { x, z },
      );
      await expect
        .poll(
          async () => {
            const v = await pos();
            return v ? Math.hypot(v.x - x, v.z - z) : 100;
          },
          { timeout: 15000 },
        )
        .toBeLessThan(0.4);
    };
    await move(6, 8);
    await move(6, -24);
    await move(17.5, -24);
    await move(17.5, -20.5);
    await p.evaluate(async () => {
      (await import("/src/player/actions.ts")).playerAction.trigger("jump");
      (await import("/src/player/avatar.ts")).moveBus.send(17.5, -16);
    });
    await expect
      .poll(
        async () => {
          const v = await pos();
          return Math.abs(v.z + 16);
        },
        { timeout: 10000 },
      )
      .toBeLessThan(0.4);
    await p.waitForTimeout(700);
    console.log("inside", await pos());
    await p.evaluate(async () =>
      (await import("/src/player/avatar.ts")).moveBus.send(25, -16),
    );
    await p.waitForTimeout(2000);
    const wall = await pos();
    console.log("glass", wall);
    expect(wall.x).toBeLessThan(20.62);
    expect(wall.y).toBeGreaterThanOrEqual(0.99);
    await p.screenshot({ path: ".local/building-house-walk.png" });
    await p.evaluate(async () =>
      (await import("/src/player/actions.ts")).playerAction.trigger("jump"),
    );
    let peak = 0;
    for (let i = 0; i < 12; i++) {
      await p.waitForTimeout(50);
      peak = Math.max(peak, (await pos()).y);
    }
    expect(peak).toBeLessThan(2.21);
    console.log("ceiling peak", peak);
    console.log("PASS actual player doorway/floor/glass/ceiling");
    await p.reload();
    await expect(
      p.getByRole("button", { name: "布置书屋", exact: true }),
    ).toBeEnabled();
    await move(6, 8);
    await move(26, 4);
    await move(26, -5);
    await p.evaluate(async () => {
      (await import("/src/player/actions.ts")).playerAction.trigger("jump");
      (await import("/src/player/avatar.ts")).moveBus.send(26, -6.5);
    });
    await expect.poll(async () => (await pos()).y).toBeGreaterThan(1);
    await p.waitForTimeout(1000);
    expect((await pos()).y).toBeCloseTo(1, 1);
    await p.evaluate(async () =>
      (await import("/src/player/actions.ts")).playerAction.trigger("sit"),
    );
    await expect.poll(async () => (await pos()).y).toBeCloseTo(2.575, 2);
    await p.waitForTimeout(300);
    expect((await pos()).z).toBeCloseTo(-8, 2);
    await p.screenshot({ path: ".local/building-raised-bench.png" });
    await move(26, -6.5);
    await p.waitForTimeout(800);
    expect((await pos()).y).toBeCloseTo(1, 1);
    console.log("PASS raised bench sitting and leaving");
  } finally {
    await b.close();
  }
});
