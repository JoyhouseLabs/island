import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
test("two browsers share authoritative objects, save, reconnect and lose revoked access", async ({
  browser,
}) => {
  const owner = await browser.newContext({ baseURL: "http://127.0.0.1:5207" }),
    visitor = await browser.newContext({ baseURL: "http://127.0.0.1:5207" });
  const errors: string[] = [];
  for (const context of [owner, visitor]) {
    const response = await context.request.post(
      "http://127.0.0.1:5207/api/auth/development",
      {
        headers: { origin: "http://127.0.0.1:5207" },
        data: { name: `online_${randomUUID().slice(0, 12)}` },
      },
    );
    expect(response.ok()).toBe(true);
  }
  const host = await owner.newPage(),
    guest = await visitor.newPage();
  host.on("pageerror", (error) => errors.push(error.message));
  guest.on("pageerror", (error) => errors.push(error.message));
  const state = async (page: typeof host) =>
    JSON.parse((await page.getByTestId("physics-online-state").textContent())!);
  try {
    await host.goto("/physics/online");
    await host.getByRole("button", { name: "创建物理世界" }).click();
    await expect(host.getByTestId("physics-online-status")).toHaveText(
      "在线 · 1 人",
    );
    await host.getByText("分享与互动", { exact: true }).click();
    await host.getByRole("checkbox", { name: "开放参观", exact: true }).check();
    const shareLink = host.getByRole("textbox", { name: "参观链接" });
    await expect(shareLink).toBeVisible();
    await host.getByRole("checkbox", { name: "允许物品互动" }).check();
    await expect(
      host.getByRole("checkbox", { name: "允许物品互动" }),
    ).toBeEnabled();
    await guest.goto(await shareLink.inputValue());
    await expect(guest.getByTestId("physics-online-status")).toHaveText(
      "在线 · 2 人",
    );
    await expect(host.getByTestId("physics-online-status")).toHaveText(
      "在线 · 2 人",
    );
    await host.getByText("分享与互动", { exact: true }).click();
    await host.bringToFront();
    await host
      .getByRole("combobox", { name: "观察物品" })
      .selectOption({ label: "圆柱" });
    await host.getByRole("button", { name: "拿起", exact: true }).click();
    await expect(host.getByRole("status")).toContainText("再靠近");
    await host.keyboard.down("w");
    await host.keyboard.down("d");
    await expect
      .poll(
        async () => {
          const s = await state(host);
          return s.frame.players.find((p: { id: string }) => p.id === s.you)
            .position.z;
        },
        { intervals: [20] },
      )
      .toBeLessThan(4.0);
    await host.keyboard.up("w");
    await host.keyboard.up("d");
    await writeFile(
      ".local/physics-two-player-approach.json",
      JSON.stringify(await state(host)),
    );
    await host.getByRole("button", { name: "拿起", exact: true }).click();
    await expect(
      host.getByRole("button", { name: "放下", exact: true }),
    ).toBeEnabled();
    const hostId = (await state(host)).you;
    const targetId = await host
      .getByRole("combobox", { name: "观察物品" })
      .inputValue();
    await expect
      .poll(
        async () =>
          (await state(guest)).frame.players.find(
            (p: { id: string }) => p.id === hostId,
          )?.held,
      )
      .toBe(targetId);
    await guest
      .getByRole("combobox", { name: "观察物品" })
      .selectOption({ label: "圆柱" });
    await guest.getByRole("button", { name: "拿起", exact: true }).click();
    await expect(guest.getByRole("status")).toContainText("其他人");
    await host.getByRole("button", { name: "放下", exact: true }).click();
    await expect(host.getByRole("status")).toHaveText("已放下");
    await host.getByRole("button", { name: "保存世界" }).click();
    await expect(host.getByTestId("physics-save-status")).toContainText(
      "已保存",
    );
    await host.reload();
    await expect(host.getByTestId("physics-online-status")).toHaveText(
      "在线 · 2 人",
    );
    await expect(host.getByTestId("physics-save-status")).toContainText(
      "已恢复保存",
    );
    await host.getByText("分享与互动", { exact: true }).click();
    await host
      .getByRole("checkbox", { name: "开放参观", exact: true })
      .uncheck();
    await expect(guest.getByRole("status")).toContainText("参观链接已失效");
    await expect(
      guest.getByRole("button", { name: "拿起", exact: true }),
    ).toBeDisabled();
    await expect(host.getByTestId("physics-online-status")).toHaveText(
      "在线 · 1 人",
    );
    expect(errors).toEqual([]);
    await host.screenshot({ path: ".local/physics-online-desktop.png" });
  } finally {
    await owner.close();
    await visitor.close();
  }
});

test("touch controls move and jump in a persisted online world", async ({
  browser,
}) => {
  const context = await browser.newContext({
    baseURL: "http://127.0.0.1:5207",
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  await context.request.post("http://127.0.0.1:5207/api/auth/development", {
    headers: { origin: "http://127.0.0.1:5207" },
    data: { name: `touch_${randomUUID().slice(0, 12)}` },
  });
  const page = await context.newPage(),
    errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const state = async () =>
    JSON.parse((await page.getByTestId("physics-online-state").textContent())!);
  try {
    await page.goto("/physics/online");
    await page.getByRole("button", { name: "创建物理世界" }).click();
    await expect(page.getByTestId("physics-online-status")).toHaveText(
      "在线 · 1 人",
    );
    const initial = await state(),
      start = initial.frame.players[0].position;
    const cdp = await context.newCDPSession(page);
    const button = page.getByRole("button", { name: "向前", exact: true });
    await button.scrollIntoViewIfNeeded();
    const box = (await button.boundingBox())!;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
    });
    await page.waitForTimeout(500);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await expect
      .poll(async () => {
        const p = (await state()).frame.players[0].position;
        return Math.hypot(p.x - start.x, p.z - start.z);
      })
      .toBeGreaterThan(0.5);
    const jump = (await page
      .getByRole("button", { name: "跳跃", exact: true })
      .boundingBox())!;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [
        { x: jump.x + jump.width / 2, y: jump.y + jump.height / 2 },
      ],
    });
    await expect
      .poll(async () => (await state()).frame.players[0].position.y)
      .toBeGreaterThan(1.3);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await cdp.detach();
    await page.getByRole("button", { name: "保存世界" }).tap();
    await expect(page.getByTestId("physics-save-status")).toContainText(
      "已保存",
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({ path: ".local/physics-online-mobile.png" });
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("100 ms message round trips with jitter and lost deltas recover a full baseline", async ({
  browser,
}) => {
  const context = await browser.newContext({
    baseURL: "http://127.0.0.1:5207",
  });
  await context.request.post("http://127.0.0.1:5207/api/auth/development", {
    headers: { origin: "http://127.0.0.1:5207" },
    data: { name: `network_${randomUUID().slice(0, 12)}` },
  });
  const page = await context.newPage(),
    timers = new Set<ReturnType<typeof setTimeout>>();
  let deltaCount = 0,
    dropped = 0,
    syncs = 0,
    serial = 0;
  await page.routeWebSocket("**/api/physics/scenes/*/socket*", (route) => {
    const server = route.connectToServer();
    const clocks = { up: 0, down: 0 };
    function forward(side: "up" | "down", message: string | Buffer) {
      const now = performance.now(),
        delay = 35 + ((++serial * 17) % 31);
      const due = Math.max(clocks[side] + 1, now + delay);
      clocks[side] = due;
      const timer = setTimeout(() => {
        timers.delete(timer);
        try {
          (side === "up" ? server : route).send(message);
        } catch {
          /* socket closed during delay */
        }
      }, due - now);
      timers.add(timer);
    }
    route.onMessage((message) => {
      if (JSON.parse(String(message)).type === "sync") syncs++;
      forward("up", message);
    });
    server.onMessage((message) => {
      const value = JSON.parse(String(message));
      // Deliberate application-message loss, not an assertion about TCP/IP
      // packet-loss emulation. Baselines and receipts remain deliverable.
      if (
        value.type === "frame" &&
        !value.frame.full &&
        ++deltaCount % 100 === 0
      ) {
        dropped++;
        return;
      }
      forward("down", message);
    });
  });
  const state = async () =>
    JSON.parse((await page.getByTestId("physics-online-state").textContent())!);
  const latencies: number[] = [],
    visibleLatencies: number[] = [];
  try {
    await page.goto("/physics/online");
    await page.getByRole("button", { name: "创建物理世界" }).click();
    await expect(page.getByTestId("physics-online-status")).toHaveText(
      "在线 · 1 人",
    );
    await page
      .getByRole("combobox", { name: "观察物品" })
      .selectOption({ label: "圆柱" });
    await page.getByRole("button", { name: "拿起", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("再靠近");
    await page.keyboard.down("w");
    await page.keyboard.down("d");
    await expect
      .poll(async () => (await state()).frame.players[0].position.z, {
        intervals: [20],
      })
      .toBeLessThan(4.0);
    await page.keyboard.up("w");
    await page.keyboard.up("d");
    await writeFile(
      ".local/physics-network-approach.json",
      JSON.stringify(await state()),
    );
    for (let n = 0; n < 20; n++) {
      const grab = n % 2 === 0;
      const button = page.getByRole("button", {
        name: grab ? "拿起" : "放下",
        exact: true,
      });
      await expect(button).toBeEnabled();
      await button.click();
      await expect(page.getByRole("status")).toHaveText(
        grab ? "已拿起" : "已放下",
      );
      await expect
        .poll(async () => (await state()).lastVisibleActionMs)
        .not.toBeNull();
      const current = await state();
      latencies.push(current.lastActionMs);
      visibleLatencies.push(current.lastVisibleActionMs);
      await page.waitForTimeout(350);
    }
    await expect.poll(() => deltaCount).toBeGreaterThanOrEqual(200);
    await expect.poll(() => dropped).toBeGreaterThanOrEqual(2);
    await expect.poll(() => syncs).toBeGreaterThanOrEqual(2);
    await expect(page.getByTestId("physics-online-status")).toHaveText(
      "在线 · 1 人",
    );
    const sorted = [...latencies].sort((a, b) => a - b),
      p95 = sorted[Math.ceil(sorted.length * 0.95) - 1]!;
    await writeFile(
      ".local/physics-network.json",
      JSON.stringify(
        {
          model:
            "35–65 ms each way, ordered messages, every 100th delta dropped",
          samples: latencies.length,
          confirmationP95Ms: p95,
          visibleFeedbackP95Ms: [...visibleLatencies].sort((a, b) => a - b)[
            Math.ceil(visibleLatencies.length * 0.95) - 1
          ],
          latenciesMs: latencies,
          maxObservedCorrectionMeters: (await state()).maxCorrectionMeters,
          inputToPredictedFrameMs: (await state()).inputVisibleMs,
          deltaCount,
          dropped,
          syncs,
        },
        null,
        2,
      ),
    );
    expect(p95).toBeLessThan(200);
    expect(
      [...visibleLatencies].sort((a, b) => a - b)[
        Math.ceil(visibleLatencies.length * 0.95) - 1
      ],
    ).toBeLessThan(200);
  } finally {
    for (const timer of timers) clearTimeout(timer);
    await context.close();
  }
});

for (const mobile of [false, true])
  test(`persistent layout editing, preview and device takeover (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      ...(mobile
        ? {
            viewport: { width: 390, height: 844 },
            isMobile: true,
            hasTouch: true,
          }
        : {}),
    });
    const login = await context.request.post("/api/auth/development", {
      headers: { origin: "http://127.0.0.1:5207" },
      data: { name: `edit_${randomUUID().slice(0, 12)}` },
    });
    expect(login.ok()).toBe(true);
    const page = await context.newPage(),
      errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const state = async (p = page) =>
      JSON.parse((await p.getByTestId("physics-online-state").textContent())!);
    const click = async (name: string) => {
      const b = page.getByRole("button", { name, exact: true });
      if (mobile) await b.tap();
      else await b.click();
    };
    try {
      await page.goto("/physics/online");
      await click("创建物理世界");
      await expect(page.getByTestId("physics-online-status")).toContainText(
        "在线",
      );
      const initial = (await state()).scene.objects.length;
      await click("布置家园");
      await expect(
        page.getByRole("button", { name: "完成布置" }),
      ).toBeVisible();
      await page
        .getByRole("combobox", { name: "新增物品" })
        .selectOption("core:block");
      await click("预览新物品");
      // Put a solid block in the actor, then correct it. A disabled button is not treated as a save.
      await page
        .getByRole("spinbutton", { name: "布置 X", exact: true })
        .fill("0");
      await page
        .getByRole("spinbutton", { name: "布置 Y", exact: true })
        .fill("1");
      await page
        .getByRole("spinbutton", { name: "布置 Z", exact: true })
        .fill("7");
      await expect(page.getByTestId("physics-placement-preview")).toContainText(
        "有人",
      );
      await expect(
        page.getByRole("button", { name: "确认布置", exact: true }),
      ).toBeDisabled();
      await page
        .getByRole("spinbutton", { name: "布置 X", exact: true })
        .fill("8");
      await page
        .getByRole("spinbutton", { name: "布置 Y", exact: true })
        .fill("0.5");
      await expect(
        page.getByRole("button", { name: "确认布置", exact: true }),
      ).toBeEnabled();
      await page.screenshot({
        path: `.local/physics-edit-${mobile ? "mobile" : "desktop"}.png`,
      });
      await click("确认布置");
      await expect
        .poll(async () => (await state()).frame.layoutRevision)
        .toBe(2);
      expect((await state()).scene.objects).toHaveLength(initial + 1);
      const block = (await state()).scene.objects.find(
        (o: { definitionId: string }) => o.definitionId === "core:block",
      ).id;
      await page
        .getByRole("combobox", { name: "观察物品" })
        .selectOption(block);
      await click("移动所选");
      await page
        .getByRole("spinbutton", { name: "布置 Z", exact: true })
        .fill("5");
      await click("旋转 90°");
      await click("确认布置");
      await expect
        .poll(async () => (await state()).frame.layoutRevision)
        .toBe(3);
      const second = await context.newPage();
      second.on("pageerror", (e) => errors.push(e.message));
      await second.goto(page.url());
      await expect(second.getByTestId("physics-online-status")).toContainText(
        "在线",
      );
      expect(
        (await state(second)).frame.bodies.find(
          (o: { id: string }) => o.id === block,
        ).position.z,
      ).toBeCloseTo(5, 2);
      await second
        .getByRole("button", { name: "接管布置", exact: true })
        .click();
      await expect(
        second.getByRole("button", { name: "完成布置", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "完成布置", exact: true }),
      ).toHaveCount(0);
      await second
        .getByRole("combobox", { name: "观察物品" })
        .selectOption(block);
      await second
        .getByRole("button", { name: "收起所选", exact: true })
        .click();
      await expect
        .poll(async () => (await state()).frame.layoutRevision)
        .toBe(4);
      await second.close();
      await page.reload();
      await expect(page.getByTestId("physics-online-status")).toContainText(
        "在线",
      );
      expect((await state()).scene.objects).toHaveLength(initial);
      expect(
        (await state()).frame.bodies.some(
          (o: { id: string }) => o.id === block,
        ),
      ).toBe(false);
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

for (const mobile of [false, true])
  test(`shop purchase and creator table versions enter the shared world (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const { readFileSync, existsSync } = await import("node:fs"),
      { parseEnv } = await import("node:util"),
      { default: pg } = await import("pg");
    const databaseUrl =
      process.env.TEST_DATABASE_URL ??
      (existsSync(".env")
        ? parseEnv(readFileSync(".env", "utf8")).TEST_DATABASE_URL
        : undefined);
    if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
      throw Error("isolated test database required");
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      ...(mobile
        ? {
            viewport: { width: 390, height: 844 },
            hasTouch: true,
            isMobile: true,
          }
        : {}),
    });
    const login = await context.request.post("/api/auth/development", {
      headers: { origin: "http://127.0.0.1:5207" },
      data: { name: `assets_${randomUUID().slice(0, 12)}` },
    });
    expect(login.ok()).toBe(true);
    const user = await login.json();
    const pool = new pg.Pool({ connectionString: databaseUrl });
    try {
      await pool.query(
        "INSERT INTO credit_wallets(user_id,credits) VALUES($1,1000)",
        [user.id],
      );
    } finally {
      await pool.end();
    }
    const page = await context.newPage(),
      errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const click = async (name: string) => {
      const button = page.getByRole("button", { name, exact: true });
      if (mobile) await button.tap();
      else await button.click();
    };
    const state = async () =>
      JSON.parse(
        (await page.getByTestId("physics-online-state").textContent())!,
      );
    async function locate(x: string, z: string) {
      await page
        .getByRole("spinbutton", { name: "布置 X", exact: true })
        .fill(x);
      await page
        .getByRole("spinbutton", { name: "布置 Z", exact: true })
        .fill(z);
    }
    try {
      await page.goto("/physics/online");
      await click("创建物理世界");
      await expect(page.getByTestId("physics-online-status")).toContainText(
        "在线",
      );
      await click("岛屿小铺");
      const shop = page.getByRole("region", { name: "岛屿小铺" });
      await expect(
        shop.getByText("1000 Credit", { exact: true }),
      ).toBeVisible();
      await click("购买 橡木茶桌");
      await expect(shop.getByText("900 Credit", { exact: true })).toBeVisible();
      await shop.getByText("积分充值与订单记录", { exact: true }).click();
      await expect(
        shop.getByText("橡木茶桌 × 1 · −100 Credit", { exact: true }),
      ).toBeVisible();
      await click("关闭小铺");
      await click("布置家园");
      const selector = page.getByRole("combobox", { name: "新增物品" });
      await expect(
        selector.locator("option").filter({ hasText: "家具 · 橡木茶桌" }),
      ).toHaveCount(1);
      const purchasedId = await selector
        .locator("option")
        .filter({ hasText: "家具 · 橡木茶桌" })
        .getAttribute("value");
      await selector.selectOption(purchasedId!);
      await click("预览新物品");
      await locate("8", "7");
      await click("确认布置");
      await expect
        .poll(async () => (await state()).frame.layoutRevision)
        .toBe(2);
      await expect(
        selector.locator(`option[value="${purchasedId}"]`),
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "确认布置", exact: true }),
      ).toHaveCount(0);
      await click("物品工坊");
      const workshop = page.getByRole("dialog", { name: "物品工坊" });
      await page.getByRole("textbox", { name: "作品名称" }).fill("我的承重桌");
      await page.getByRole("spinbutton", { name: "部件宽度" }).fill("2.5");
      await click("添加球");
      await click("删除部件");
      await page.screenshot({
        path: `.local/physics-workshop-${mobile ? "mobile" : "desktop"}.png`,
      });
      if (!mobile) {
        let lost = false;
        await page.route("**/api/physics/creations", async (route) => {
          const response = await route.fetch();
          if (!lost && route.request().method() === "POST" && response.ok()) {
            lost = true;
            await route.abort("failed");
          } else await route.fulfill({ response });
        });
        await click("保存作品");
        await expect(
          page.getByRole("button", { name: "重试原保存请求", exact: true }),
        ).toBeEnabled();
        await page.reload();
        await expect(page.getByTestId("physics-online-status")).toContainText(
          "在线",
        );
        await click("布置家园");
        await click("物品工坊");
        await expect(
          page.getByRole("textbox", { name: "作品名称" }),
        ).toHaveValue("我的承重桌");
        await click("重试原保存请求");
      } else await click("保存作品");
      await expect(workshop.getByText(/作品已保存 · 版本 1/)).toBeVisible();
      if (!mobile) await page.unroute("**/api/physics/creations");
      await click("摆放已保存版本");
      await locate("-8", "7");
      await click("确认布置");
      await expect
        .poll(async () => (await state()).frame.layoutRevision)
        .toBe(3);
      const current = await state(),
        created = current.scene.objects.find((o: { definitionId: string }) =>
          o.definitionId.startsWith("creation:"),
        );
      expect(created.definitionVersion).toBe(1);
      await click("物品工坊");
      await click("编辑 我的承重桌 · v1");
      await page.getByRole("textbox", { name: "作品名称" }).fill("我的红桌");
      await page.getByLabel("部件颜色", { exact: true }).fill("#ff0000");
      await click("保存作品");
      await expect(workshop.getByText(/作品已保存 · 版本 2/)).toBeVisible();
      await click("摆放已保存版本");
      await locate("-8", "-7");
      await click("确认布置");
      await expect
        .poll(async () => (await state()).frame.layoutRevision)
        .toBe(4);
      await page.reload();
      await expect(page.getByTestId("physics-online-status")).toContainText(
        "在线",
      );
      const restored = await state(),
        versions = restored.scene.objects
          .filter(
            (o: { definitionId: string }) =>
              o.definitionId === created.definitionId,
          )
          .map((o: { definitionVersion: number }) => o.definitionVersion)
          .sort();
      expect(versions).toEqual([1, 2]);
      expect(
        restored.scene.objects.some(
          (o: { id: string }) => o.id === purchasedId,
        ),
      ).toBe(true);
      await click("布置家园");
      await page
        .getByRole("combobox", { name: "观察物品" })
        .selectOption(purchasedId!);
      await click("收起所选");
      await expect
        .poll(async () => (await state()).frame.layoutRevision)
        .toBe(5);
      await expect(
        selector.locator(`option[value="${purchasedId}"]`),
      ).toHaveCount(1);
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

for (const mobile of [false, true])
  test(`content device keeps exact text versions and visitor reads (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      ...(mobile
        ? {
            viewport: { width: 390, height: 844 },
            hasTouch: true,
            isMobile: true,
          }
        : {}),
    });
    const visitor = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
    });
    const errors: string[] = [];
    for (const ctx of [context, visitor]) {
      expect(
        (
          await ctx.request.post("/api/auth/development", {
            headers: { origin: "http://127.0.0.1:5207" },
            data: { name: `text_${randomUUID().slice(0, 12)}` },
          })
        ).ok(),
      ).toBe(true);
    }
    const page = await context.newPage(),
      guest = await visitor.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    guest.on("pageerror", (e) => errors.push(e.message));
    const click = async (name: string) => {
      const b = page.getByRole("button", { name, exact: true });
      if (mobile) await b.tap();
      else await b.click();
    };
    const state = async () =>
      JSON.parse(
        (await page.getByTestId("physics-online-state").textContent())!,
      );
    try {
      await page.goto("/physics/online");
      await click("创建物理世界");
      await expect(page.getByTestId("physics-online-status")).toContainText(
        "在线",
      );
      await click("布置家园");
      await page
        .getByRole("combobox", { name: "新增物品" })
        .selectOption("core:sign");
      await click("预览新物品");
      await page
        .getByRole("spinbutton", { name: "布置 X", exact: true })
        .fill("8");
      await page
        .getByRole("spinbutton", { name: "布置 Z", exact: true })
        .fill("7");
      await click("确认布置");
      await expect
        .poll(async () => (await state()).frame.layoutRevision)
        .toBe(2);
      const sign = (await state()).scene.objects.find(
        (o: any) => o.definitionId === "core:sign",
      );
      await page
        .getByRole("combobox", { name: "观察物品" })
        .selectOption(sign.id);
      await click("正文库");
      await page
        .getByRole("textbox", { name: "正文标题", exact: true })
        .fill("我的岛屿日记");
      const text = "欢迎来到我的岛！\n<script>alert('plain text')</script>";
      await page
        .getByRole("textbox", { name: "正文文字", exact: true })
        .fill(text);
      if (!mobile) {
        let lost = false;
        await page.route("**/api/physics/texts", async (route) => {
          if (route.request().method() !== "POST") {
            await route.continue();
            return;
          }
          const response = await route.fetch();
          if (!lost && route.request().method() === "POST" && response.ok()) {
            lost = true;
            await route.abort("failed");
          } else await route.fulfill({ response });
        });
        await click("保存正文");
        await expect(
          page.getByRole("button", { name: "重试正文保存", exact: true }),
        ).toBeEnabled();
        await page.reload();
        await expect(page.getByTestId("physics-online-status")).toContainText(
          "在线",
        );
        await click("布置家园");
        await page
          .getByRole("combobox", { name: "观察物品" })
          .selectOption(sign.id);
        await click("正文库");
        await expect(
          page.getByRole("textbox", { name: "正文文字", exact: true }),
        ).toHaveValue(text);
        await click("重试正文保存");
      } else await click("保存正文");
      const library = page.getByRole("dialog", { name: "正文库", exact: true });
      await expect(library.getByRole("status")).toContainText(
        "正文已保存 · 版本 1",
      );
      if (!mobile) await page.unroute("**/api/physics/texts");
      await click("在所选装置展示此版本");
      await expect
        .poll(async () => (await state()).frame.layoutRevision)
        .toBe(3);
      await page.screenshot({
        path: `.local/physics-content-${mobile ? "mobile" : "desktop"}.png`,
      });
      await page
        .getByRole("textbox", { name: "正文文字", exact: true })
        .fill("这是第二版");
      await click("保存正文");
      await expect(library.getByRole("status")).toContainText(
        "正文已保存 · 版本 2",
      );
      await click("关闭正文库");
      await click("完成布置");
      await click("阅读所选正文");
      const reader = page.getByRole("dialog", {
        name: "装置正文",
        exact: true,
      });
      await expect(reader.getByText(text, { exact: true })).toBeVisible();
      await click("关闭阅读");
      await page.getByText("分享与互动", { exact: true }).click();
      await page
        .getByRole("checkbox", { name: "开放参观", exact: true })
        .check();
      await guest.goto(
        await page.getByRole("textbox", { name: "参观链接" }).inputValue(),
      );
      await expect(guest.getByTestId("physics-online-status")).toContainText(
        "在线",
      );
      await guest
        .getByRole("combobox", { name: "观察物品" })
        .selectOption(sign.id);
      await guest
        .getByRole("button", { name: "阅读所选正文", exact: true })
        .click();
      const guestReader = guest.getByRole("dialog", {
        name: "装置正文",
        exact: true,
      });
      await expect(guestReader.getByText(text, { exact: true })).toBeVisible();
      await page.bringToFront();
      await click("布置家园");
      await click("正文库");
      await click("我的岛屿日记 · v2");
      await click("在所选装置展示此版本");
      await expect
        .poll(async () => (await state()).frame.layoutRevision)
        .toBe(4);
      await expect(
        guestReader.getByText("这是第二版", { exact: true }),
      ).toBeVisible();
      await click("关闭正文库");
      await click("收起所选");
      await expect
        .poll(async () => (await state()).frame.layoutRevision)
        .toBe(5);
      await expect(guestReader.getByRole("status")).toContainText("装置已收起");
      await expect(
        guestReader.getByText("这是第二版", { exact: true }),
      ).toHaveCount(0);
      await click("正文库");
      await click("我的岛屿日记 · v2");
      // Scope to the account-version region: the editing textarea can hold
      // the same text and would trip strict mode.
      await expect(
        library
          .getByRole("region", { name: "账号正文版本" })
          .getByText("这是第二版", { exact: true }),
      ).toBeVisible();
      await click("关闭正文库");
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
      await visitor.close();
    }
  });

for (const mobile of [false, true])
  test(`world bundle export, replacement, retry and backup restore (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const { readFile } = await import("node:fs/promises");
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      acceptDownloads: true,
      ...(mobile
        ? {
            viewport: { width: 390, height: 844 },
            hasTouch: true,
            isMobile: true,
          }
        : {}),
    });
    expect(
      (
        await context.request.post("/api/auth/development", {
          headers: { origin: "http://127.0.0.1:5207" },
          data: { name: `bundle_${randomUUID().slice(0, 12)}` },
        })
      ).ok(),
    ).toBe(true);
    const page = await context.newPage(),
      errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const click = async (name: string) => {
      const b = page.getByRole("button", { name, exact: true });
      if (mobile) await b.tap();
      else await b.click();
    };
    const state = async () =>
      JSON.parse(
        (await page.getByTestId("physics-online-state").textContent())!,
      );
    try {
      await page.goto("/physics/online");
      await click("创建物理世界");
      await expect(page.getByTestId("physics-online-status")).toContainText(
        "在线",
      );
      await click("布置家园");
      await page
        .getByRole("combobox", { name: "新增物品" })
        .selectOption("core:block");
      await click("预览新物品");
      await page
        .getByRole("spinbutton", { name: "布置 X", exact: true })
        .fill("8");
      await page
        .getByRole("spinbutton", { name: "布置 Z", exact: true })
        .fill("7");
      await click("确认布置");
      await expect
        .poll(async () => (await state()).frame.layoutRevision)
        .toBe(2);
      const original = (await state()).scene.objects.find(
        (o: any) => o.definitionId === "core:block",
      );
      const exported = page.waitForEvent("download");
      await click("导出世界包");
      const download = await exported;
      const bytes = await readFile((await download.path())!);
      const bundle = JSON.parse(bytes.toString());
      expect(bundle.format).toBe("island-physics");
      expect(bundle.checkpoint.layoutRevision).toBe(2);
      await page
        .getByRole("combobox", { name: "观察物品" })
        .selectOption(original.id);
      await click("收起所选");
      await expect
        .poll(async () => (await state()).frame.layoutRevision)
        .toBe(3);
      await click("导入与备份");
      const dialog = page.getByRole("dialog", {
        name: "导入与备份",
        exact: true,
      });
      await page.getByLabel("选择世界包", { exact: true }).setInputFiles({
        name: "old-world.json",
        mimeType: "application/json",
        buffer: Buffer.from('{"schemaVersion":3}'),
      });
      await expect(dialog.getByRole("status")).toContainText("旧存档");
      await page.getByLabel("选择世界包", { exact: true }).setInputFiles({
        name: "world.json",
        mimeType: "application/json",
        buffer: bytes,
      });
      await expect(
        page.getByRole("button", { name: "确认替换当前布局", exact: true }),
      ).toBeEnabled();
      await page.screenshot({
        path: `.local/physics-import-${mobile ? "mobile" : "desktop"}.png`,
      });
      if (!mobile) {
        let lost = false;
        await page.route("**/api/physics/scenes/*/import", async (route) => {
          const response = await route.fetch();
          if (!lost && response.ok()) {
            lost = true;
            await route.abort("failed");
          } else await route.fulfill({ response });
        });
      }
      await click("确认替换当前布局");
      if (!mobile) {
        await expect(
          page.getByRole("button", { name: "核对并重试导入", exact: true }),
        ).toBeEnabled();
        await expect
          .poll(async () => (await state()).frame.layoutRevision)
          .toBe(4);
        await page.reload();
        await expect(page.getByTestId("physics-online-status")).toContainText(
          "在线",
        );
        await click("布置家园");
        await click("导入与备份");
        await expect(
          page.getByRole("button", { name: "核对并重试导入", exact: true }),
        ).toBeEnabled();
        await click("核对并重试导入");
      }
      await expect(dialog.getByRole("status")).toContainText(
        "导入已保存 · 布局版本 4",
      );
      if (!mobile) await page.unroute("**/api/physics/scenes/*/import");
      const objects = (await state()).scene.objects.filter(
        (o: any) => o.definitionId === "core:block",
      );
      expect(objects.length).toBe(1);
      expect(objects[0].id).not.toBe(original.id);
      const backupEvent = page.waitForEvent("download");
      await dialog
        .getByRole("button", { name: /下载版本 4 导入前备份/ })
        .click();
      const backup = await backupEvent,
        backupBytes = await readFile((await backup.path())!);
      expect(
        JSON.parse(backupBytes.toString()).scene.objects.some(
          (o: any) => o.definitionId === "core:block",
        ),
      ).toBe(false);
      await page.getByLabel("选择世界包", { exact: true }).setInputFiles({
        name: "backup.json",
        mimeType: "application/json",
        buffer: backupBytes,
      });
      await click("确认替换当前布局");
      await expect(dialog.getByRole("status")).toContainText(
        "导入已保存 · 布局版本 5",
      );
      await expect
        .poll(async () =>
          (await state()).scene.objects.some(
            (o: any) => o.definitionId === "core:block",
          ),
        )
        .toBe(false);
      await click("关闭导入窗口");
      await click("完成布置");
      await expect(
        page.getByRole("button", { name: "布置家园", exact: true }),
      ).toBeVisible();
      const before = (await state()).predicted.position;
      if (mobile) {
        const cdp = await context.newCDPSession(page);
        const forward = page.getByRole("button", { name: "向前", exact: true });
        await forward.scrollIntoViewIfNeeded();
        const box = (await forward.boundingBox())!;
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [
            { x: box.x + box.width / 2, y: box.y + box.height / 2 },
          ],
        });
        await page.waitForTimeout(300);
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
        await cdp.detach();
      } else {
        await page.keyboard.down("w");
        await page.waitForTimeout(300);
        await page.keyboard.up("w");
      }
      await expect
        .poll(async () => {
          const p = (await state()).predicted.position;
          return Math.hypot(p.x - before.x, p.z - before.z);
        })
        .toBeGreaterThan(0.3);
      await page.reload();
      await expect(page.getByTestId("physics-online-status")).toContainText(
        "在线",
      );
      expect((await state()).frame.layoutRevision).toBe(5);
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

for (const mobile of [false, true])
  test(`construction chunks preserve individual edits and checkpoints (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      ...(mobile
        ? {
            viewport: { width: 390, height: 844 },
            hasTouch: true,
            isMobile: true,
          }
        : {}),
    });
    await context.request.post("/api/auth/development", {
      headers: { origin: "http://127.0.0.1:5207" },
      data: { name: `chunks_${randomUUID().slice(0, 12)}` },
    });
    const page = await context.newPage(),
      errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const click = async (name: string) => {
      const b = page.getByRole("button", { name, exact: true });
      if (mobile) await b.tap();
      else await b.click();
    };
    const state = async () =>
      JSON.parse(
        (await page.getByTestId("physics-online-state").textContent())!,
      );
    async function position(x: number, z: number) {
      await page
        .getByRole("spinbutton", { name: "布置 X", exact: true })
        .fill(String(x));
      await page
        .getByRole("spinbutton", { name: "布置 Z", exact: true })
        .fill(String(z));
    }
    try {
      await page.goto("/physics/online");
      await click("创建物理世界");
      await expect(page.getByTestId("physics-online-status")).toContainText(
        "在线",
      );
      await click("布置家园");
      for (const [i, x] of [8, 9, -8].entries()) {
        await click("预览新物品");
        await position(x, 7);
        await click("确认布置");
        await expect
          .poll(async () => (await state()).frame.layoutRevision)
          .toBe(i + 2);
      }
      await expect
        .poll(async () => (await state()).blocks)
        .toMatchObject({ blocks: 3, chunks: 2, colliders: 2, rebuilds: 3 });
      const s = await state(),
        a = s.scene.objects.find(
          (o: any) => o.definitionId === "core:block" && o.position.x === 8,
        ),
        b = s.scene.objects.find(
          (o: any) => o.definitionId === "core:block" && o.position.x === 9,
        );
      await page.getByRole("combobox", { name: "观察物品" }).selectOption(a.id);
      await click("移动所选");
      await position(8.25, 7);
      await expect(page.getByTestId("physics-placement-preview")).toContainText(
        "方块重叠",
      );
      await expect(
        page.getByRole("button", { name: "确认布置", exact: true }),
      ).toBeDisabled();
      await click("取消预览");
      await click("收起所选");
      await expect
        .poll(async () => (await state()).frame.layoutRevision)
        .toBe(5);
      await expect
        .poll(async () => (await state()).blocks.lastRebuilt)
        .toEqual(["1:0:0"]);
      await page.getByRole("combobox", { name: "观察物品" }).selectOption(b.id);
      await click("移动所选");
      await position(-7, 7);
      await click("确认布置");
      await expect
        .poll(async () => (await state()).frame.layoutRevision)
        .toBe(6);
      await expect
        .poll(async () => (await state()).blocks)
        .toMatchObject({
          blocks: 2,
          chunks: 1,
          colliders: 1,
          lastRebuilt: ["-1:0:0", "1:0:0"],
        });
      await page.reload();
      await expect(page.getByTestId("physics-online-status")).toContainText(
        "在线",
      );
      await expect
        .poll(async () => (await state()).blocks)
        .toMatchObject({ blocks: 2, chunks: 1, colliders: 1 });
      const restored = await state(),
        poses = restored.scene.objects
          .filter((o: any) => o.definitionId === "core:block")
          .map((o: any) => o.position.x)
          .sort((a: number, b: number) => a - b);
      expect(poses).toEqual([-8, -7]);
      const exported = await context.request.get(
        `/api/physics/scenes/${restored.scene.id}/export?connectionId=${restored.you}`,
      );
      expect(exported.ok()).toBe(true);
      const pack = await exported.json();
      const ids = new Set(
        pack.scene.objects
          .filter((o: any) => o.definitionId === "core:block")
          .map((o: any) => o.id),
      );
      expect(
        pack.checkpoint.states
          .filter((v: any) => ids.has(v.id))
          .map((v: any) => v.position.x)
          .sort((a: number, b: number) => a - b),
      ).toEqual([-8, -7]);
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

for (const mobile of [false, true])
  test(`creator lighting keeps versioned emitters and night preview (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      ...(mobile
        ? {
            viewport: { width: 390, height: 844 },
            hasTouch: true,
            isMobile: true,
          }
        : {}),
    });
    const login = await context.request.post("/api/auth/development", {
      headers: { origin: "http://127.0.0.1:5207" },
      data: { name: `lights_${randomUUID().slice(0, 12)}` },
    });
    expect(login.ok()).toBe(true);
    const page = await context.newPage(),
      errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const click = async (name: string) => {
      const button = page.getByRole("button", { name, exact: true });
      if (mobile) await button.tap();
      else await button.click();
    };
    const state = async () =>
      JSON.parse(
        (await page.getByTestId("physics-online-state").textContent())!,
      );
    const locate = async (x: string, z: string) => {
      await page
        .getByRole("spinbutton", { name: "布置 X", exact: true })
        .fill(x);
      await page
        .getByRole("spinbutton", { name: "布置 Z", exact: true })
        .fill(z);
    };
    try {
      await page.goto("/physics/online");
      await click("创建物理世界");
      await expect(page.getByTestId("physics-online-status")).toContainText(
        "在线",
      );
      await click("布置家园");
      await click("物品工坊");
      await click("新建灯");
      const workshop = page.getByRole("dialog", { name: "物品工坊" });
      await expect(
        workshop.getByLabel("让作品发光", { exact: true }),
      ).toBeChecked();
      await expect(
        workshop.getByLabel("夜晚预览", { exact: true }),
      ).toBeChecked();
      await workshop
        .getByRole("spinbutton", { name: "灯光亮度", exact: true })
        .fill("31");
      await expect(
        workshop.getByRole("button", { name: "保存作品", exact: true }),
      ).toBeDisabled();
      await workshop
        .getByRole("spinbutton", { name: "灯光亮度", exact: true })
        .fill("24");
      await workshop.getByLabel("光色", { exact: true }).fill("#ffc76b");
      await page.screenshot({
        path: `.local/physics-lamp-workshop-${mobile ? "mobile" : "desktop"}.png`,
      });
      await click("保存作品");
      await expect(workshop.getByText(/作品已保存 · 版本 1/)).toBeVisible();
      await click("摆放已保存版本");
      await locate("8", "7");
      await click("确认布置");
      await expect
        .poll(async () => (await state()).frame.layoutRevision)
        .toBe(2);
      await click("物品工坊");
      await click("编辑 我的暖光灯 · v1");
      await expect(workshop.getByLabel("光色", { exact: true })).toHaveValue(
        "#ffc76b",
      );
      await click("删除部件"); // Opening a saved lamp selects its base, leaving bulb intact.
      // Restore by explicitly reopening the saved version; deleting the emitter clears its light.
      await click("编辑 我的暖光灯 · v1");
      await workshop
        .getByRole("combobox", { name: "选中部件", exact: true })
        .selectOption("bulb");
      await click("删除部件");
      await expect(
        workshop.getByLabel("让作品发光", { exact: true }),
      ).not.toBeChecked();
      await click("编辑 我的暖光灯 · v1");
      await workshop.getByLabel("光色", { exact: true }).fill("#71bfff");
      await workshop
        .getByRole("spinbutton", { name: "灯光范围", exact: true })
        .fill("8");
      await click("保存作品");
      await expect(workshop.getByText(/作品已保存 · 版本 2/)).toBeVisible();
      await click("摆放已保存版本");
      await locate("-8", "7");
      await click("确认布置");
      await expect
        .poll(async () => (await state()).frame.layoutRevision)
        .toBe(3);
      await click("完成布置");
      await page.getByLabel("夜晚预览（仅自己）", { exact: true }).check();
      await page.screenshot({
        path: `.local/physics-lamp-world-${mobile ? "mobile" : "desktop"}.png`,
      });
      const before = await state();
      const defs = before.scene.definitions
        .filter((d: { light?: unknown }) => d.light)
        .sort(
          (a: { version: number }, b: { version: number }) =>
            a.version - b.version,
        );
      expect(
        defs.map((d: { light: { color: string } }) => d.light.color),
      ).toEqual(["#ffc76b", "#71bfff"]);
      await page.reload();
      await expect(page.getByTestId("physics-online-status")).toContainText(
        "在线",
      );
      const after = await state();
      expect(
        after.scene.definitions.filter((d: { light?: unknown }) => d.light),
      ).toEqual(
        before.scene.definitions.filter((d: { light?: unknown }) => d.light),
      );
      expect(
        after.scene.objects.filter(
          (o: { definitionId: string }) => o.definitionId === defs[0].id,
        ),
      ).toHaveLength(2);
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

for (const mobile of [false, true])
  test(`seated players share occupancy and leave safely (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const options = {
      baseURL: "http://127.0.0.1:5207",
      ...(mobile
        ? {
            viewport: { width: 390, height: 844 },
            isMobile: true,
            hasTouch: true,
          }
        : {}),
    };
    const owner = await browser.newContext(options),
      visitor = await browser.newContext(options);
    for (const context of [owner, visitor])
      expect(
        (
          await context.request.post("/api/auth/development", {
            headers: { origin: options.baseURL },
            data: { name: `seat_${randomUUID().slice(0, 12)}` },
          })
        ).ok(),
      ).toBe(true);
    const host = await owner.newPage(),
      guest = await visitor.newPage(),
      errors: string[] = [];
    for (const p of [host, guest])
      p.on("pageerror", (e) => errors.push(e.message));
    const click = async (p: typeof host, name: string) => {
      const b = p.getByRole("button", { name, exact: true });
      if (mobile) await b.tap();
      else await b.click();
    };
    const state = async (p: typeof host) =>
      JSON.parse((await p.getByTestId("physics-online-state").textContent())!);
    const me = async (p: typeof host) => {
      const s = await state(p);
      return s.frame.players.find((v: { id: string }) => v.id === s.you);
    };
    try {
      await host.goto("/physics/online");
      await click(host, "创建物理世界");
      await expect(host.getByTestId("physics-online-status")).toContainText(
        "在线",
      );
      await host.getByText("分享与互动", { exact: true }).click();
      await host
        .getByRole("checkbox", { name: "开放参观", exact: true })
        .check();
      await host
        .getByRole("checkbox", { name: "允许物品互动", exact: true })
        .check();
      await expect(
        host.getByRole("checkbox", { name: "允许物品互动", exact: true }),
      ).toBeEnabled();
      await guest.goto(
        await host.getByRole("textbox", { name: "参观链接" }).inputValue(),
      );
      await expect(guest.getByTestId("physics-online-status")).toHaveText(
        "在线 · 2 人",
      );
      await host.getByText("分享与互动", { exact: true }).click();
      await host.bringToFront();
      await click(host, "布置家园");
      await click(host, "物品工坊");
      await click(host, "新建椅子");
      const workshop = host.getByRole("dialog", { name: "物品工坊" });
      await expect(
        workshop.getByLabel("可以坐下", { exact: true }),
      ).toBeChecked();
      await workshop
        .getByRole("combobox", { name: "座面部件", exact: true })
        .selectOption("back");
      await expect(
        workshop.getByRole("button", { name: "保存作品", exact: true }),
      ).toBeDisabled();
      await workshop
        .getByRole("combobox", { name: "座面部件", exact: true })
        .selectOption("seat");
      await host.screenshot({
        path: `.local/physics-chair-workshop-${mobile ? "mobile" : "desktop"}.png`,
      });
      await click(host, "保存作品");
      await expect(workshop.getByText(/作品已保存 · 版本 1/)).toBeVisible();
      await click(host, "摆放已保存版本");
      await host
        .getByRole("spinbutton", { name: "布置 X", exact: true })
        .fill("0");
      await host
        .getByRole("spinbutton", { name: "布置 Z", exact: true })
        .fill("5.4");
      await click(host, "确认布置");
      await expect
        .poll(async () => (await state(host)).frame.layoutRevision)
        .toBe(2);
      await click(host, "完成布置");
      for (const p of [host, guest])
        await p
          .getByRole("combobox", { name: "观察物品", exact: true })
          .selectOption({ label: "我的椅子" });
      const chair = await host
        .getByRole("combobox", { name: "观察物品", exact: true })
        .inputValue();
      if (mobile) await click(host, "坐下");
      else {
        await host.getByRole("button", { name: "坐下", exact: true }).focus();
        await host.keyboard.press("e");
      }
      await expect(host.getByRole("status")).toHaveText("已坐下");
      await expect.poll(async () => (await me(host)).seatId).toBe(chair);
      await click(guest, "坐下");
      await expect(guest.getByRole("status")).toContainText("已经有人");
      const before = (await me(host)).position;
      await host.bringToFront();
      if (!mobile) {
        await host.keyboard.press("w");
        await expect
          .poll(async () => (await me(host)).position)
          .toEqual(before);
      }
      await host.screenshot({
        path: `.local/physics-chair-seated-${mobile ? "mobile" : "desktop"}.png`,
      });
      if (mobile) await click(host, "起身");
      else {
        await host.getByRole("button", { name: "起身", exact: true }).focus();
        await host.keyboard.press("f");
      }
      await expect(host.getByRole("status")).toHaveText("已起身");
      await expect.poll(async () => (await me(host)).seatId).toBeNull();
      await click(guest, "坐下");
      await expect(guest.getByRole("status")).toHaveText("已坐下");
      await click(host, "布置家园");
      await click(host, "收起所选");
      await expect(
        host.getByRole("status").filter({ hasText: "有人坐" }),
      ).toBeVisible();
      await guest.close();
      await expect(host.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      await click(host, "收起所选");
      await expect
        .poll(
          async () => {
            const revision = (await state(host)).frame.layoutRevision;
            if (
              revision === 2 &&
              (await host.getByRole("status").textContent())?.includes(
                "操作太快",
              ) &&
              (await host
                .getByRole("button", { name: "收起所选", exact: true })
                .isEnabled())
            )
              await click(host, "收起所选");
            return revision;
          },
          { intervals: [1100], timeout: 6000 },
        )
        .toBe(3);
      await host.reload();
      await expect(host.getByTestId("physics-online-status")).toContainText(
        "在线",
      );
      expect((await me(host)).seatId).toBeNull();
      expect(
        (await state(host)).scene.objects.some(
          (o: { id: string }) => o.id === chair,
        ),
      ).toBe(false);
      expect(
        await host.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await owner.close();
      await visitor.close();
    }
  });

for (const mobile of [false, true]) {
  test(`versioned scenes save before switching and retain separate layouts ${mobile ? "touch" : "desktop"}`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      ...(mobile
        ? {
            viewport: { width: 390, height: 844 },
            isMobile: true,
            hasTouch: true,
          }
        : {}),
    });
    const visitorContext = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
    });
    for (const c of [context, visitorContext])
      expect(
        (
          await c.request.post("/api/auth/development", {
            headers: { origin: "http://127.0.0.1:5207" },
            data: { name: `scene_${randomUUID().slice(0, 12)}` },
          })
        ).ok(),
      ).toBe(true);
    const page = await context.newPage(),
      visitor = await visitorContext.newPage(),
      errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    visitor.on("pageerror", (e) => errors.push(e.message));
    let saveMode: "reject" | "drop" | "allow" = "reject";
    await page.routeWebSocket("**/api/physics/scenes/*/socket*", (route) => {
      const server = route.connectToServer();
      route.onMessage((raw) => {
        const message = JSON.parse(String(raw));
        if (message.type === "save" && saveMode === "reject") {
          route.send(
            JSON.stringify({
              type: "error",
              requestId: message.requestId,
              code: "SAVE_FAILED",
              message: "测试：保存暂不可用",
            }),
          );
        } else server.send(raw);
      });
      server.onMessage((raw) => {
        if (saveMode === "drop" && JSON.parse(String(raw)).type === "saved")
          return;
        route.send(raw);
      });
    });
    const state = async (p = page) =>
      JSON.parse((await p.getByTestId("physics-online-state").textContent())!);
    const click = async (name: string) => {
      const b = page.getByRole("button", { name, exact: true });
      if (mobile) await b.tap();
      else await b.click();
    };
    try {
      await page.goto("/physics/online");
      await click("创建物理世界");
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      const first = (await state()).scene;
      await click("建造庭院 · 开辟");
      await expect(page.getByRole("alert")).toHaveText("测试：保存暂不可用");
      expect((await state()).scene.id).toBe(first.id);
      expect(new URL(page.url()).searchParams.get("scene")).toBeNull();
      saveMode = "drop";
      await click("建造庭院 · 开辟");
      await expect(page.getByTestId("physics-save-status")).toHaveText(
        "正在保存…",
      );
      await expect(page.locator(".physics-controls")).toHaveAttribute(
        "inert",
        "",
      );
      await expect(page.getByTestId("physics-save-status")).toHaveText(
        "保存结果未确认，请重试",
        { timeout: 15000 },
      );
      expect((await state()).scene.id).toBe(first.id);
      expect(new URL(page.url()).searchParams.get("scene")).toBeNull();
      saveMode = "allow";
      await click("建造庭院 · 开辟");
      await expect(page).toHaveURL(/scene=building-yard/);
      await expect
        .poll(async () => (await state()).scene.template.id)
        .toBe("core:building-yard");
      const yard = (await state()).scene.id;
      expect((await state()).scene.objects).toHaveLength(0);
      expect((await state()).scene.terrain).toHaveLength(1);
      expect((await state()).scene.template.version).toBe(2);
      await click("布置家园");
      await expect(
        page.getByRole("button", { name: "完成布置", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "物理游乐场", exact: true }),
      ).toBeDisabled();
      await page
        .getByRole("combobox", { name: "新增物品" })
        .selectOption("core:block");
      await click("预览新物品");
      await page
        .getByRole("spinbutton", { name: "布置 Y", exact: true })
        .fill("4");
      const canvas = page.locator("canvas");
      const size = await canvas.boundingBox();
      const point = { x: size!.width * 0.6, y: size!.height * 0.6 };
      if (mobile) await canvas.tap({ position: point });
      else await canvas.click({ position: point });
      await expect(
        page.getByRole("spinbutton", { name: "布置 Y", exact: true }),
      ).toHaveValue("0.5");

      for (const [axis, value] of [
        ["X", "18"],
        ["Y", "0.5"],
        ["Z", "7"],
      ])
        await page
          .getByRole("spinbutton", { name: `布置 ${axis}`, exact: true })
          .fill(value!);
      await click("确认布置");
      await expect
        .poll(async () => (await state()).scene.objects.length)
        .toBe(1);
      await click("完成布置");
      await click("物理游乐场");
      await expect.poll(async () => (await state()).scene.id).toBe(first.id);
      expect((await state()).scene.objects).toHaveLength(first.objects.length);
      await click("建造庭院");
      await expect.poll(async () => (await state()).scene.id).toBe(yard);
      for (let repeat = 0; repeat < 3; repeat++) {
        await click("物理游乐场");
        await expect.poll(async () => (await state()).scene.id).toBe(first.id);
        await click("建造庭院");
        await expect.poll(async () => (await state()).scene.id).toBe(yard);
      }
      await page.reload();
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      expect((await state()).scene.objects).toHaveLength(1);
      await page.getByText("分享与互动", { exact: true }).click();
      await page
        .getByRole("checkbox", { name: "开放参观", exact: true })
        .check();
      const link = await page
        .getByRole("textbox", { name: "参观链接" })
        .inputValue();
      expect(new URL(link).searchParams.get("scene")).toBe("building-yard");
      await visitor.goto(link);
      await expect(visitor.getByTestId("physics-online-status")).toHaveText(
        "在线 · 2 人",
      );
      expect((await state(visitor)).scene.id).toBe(yard);
      await visitor
        .getByRole("button", { name: "物理游乐场", exact: true })
        .click();
      await expect
        .poll(async () => (await state(visitor)).scene.id)
        .toBe(first.id);
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      await page.getByText("分享与互动", { exact: true }).click();
      await page.screenshot({
        path: `.local/physics-scenes-${mobile ? "touch" : "desktop"}.png`,
      });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
      ).toBe(false);
      expect(
        await page
          .locator("canvas")
          .evaluate((el) => el.getBoundingClientRect().height),
      ).toBeGreaterThan(200);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
      await visitorContext.close();
    }
  });
}

for (const mobile of [false, true]) {
  test(`connected mechanisms persist signals and control doors and lights ${mobile ? "touch" : "desktop"}`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      ...(mobile
        ? {
            viewport: { width: 390, height: 844 },
            isMobile: true,
            hasTouch: true,
          }
        : {}),
    });
    const visitorContext = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
    });
    for (const c of [context, visitorContext])
      expect(
        (
          await c.request.post("/api/auth/development", {
            headers: { origin: "http://127.0.0.1:5207" },
            data: { name: `wiring_${randomUUID().slice(0, 12)}` },
          })
        ).ok(),
      ).toBe(true);
    const { physicsLampTemplate } =
      await import("../open/packages/contracts/dist/index.js");
    const created = await context.request.post("/api/physics/creations", {
      headers: { origin: "http://127.0.0.1:5207" },
      data: {
        id: randomUUID(),
        expectedVersion: 0,
        idempotencyKey: randomUUID(),
        blueprint: physicsLampTemplate(),
      },
    });
    expect(created.ok()).toBe(true);
    const lamp = await created.json();
    const page = await context.newPage(),
      visitor = await visitorContext.newPage(),
      errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    visitor.on("pageerror", (e) => errors.push(e.message));
    const state = async (p = page) =>
      JSON.parse((await p.getByTestId("physics-online-state").textContent())!);
    const click = async (name: string) => {
      const b = page.getByRole("button", { name, exact: true });
      if (mobile) await b.tap();
      else await b.click();
    };
    const settle = () => page.waitForTimeout(250);
    const objectId = async (def: string) =>
      (await state()).scene.objects.find(
        (o: { definitionId: string }) => o.definitionId === def,
      ).id;
    const active = async (id: string, p = page) =>
      (await state(p)).frame.behaviors.find((s: { id: string }) => s.id === id)
        ?.active;
    try {
      await page.goto("/physics/online");
      await click("创建物理世界");
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      await click("建造庭院 · 开辟");
      await expect
        .poll(async () => (await state()).scene.template.id)
        .toBe("core:building-yard");
      await click("布置家园");
      await expect(
        page.getByRole("button", { name: "完成布置", exact: true }),
      ).toBeVisible();
      let count = (await state()).scene.objects.length;
      for (const [key, x, y, z] of [
        ["core:switch", "0", "0", "5"],
        ["core:door", "4", "0", "4"],
        ["core:pressure", "-4", "0", "4"],
        ["core:ball", "-4", "1.5", "4"],
        [`${lamp.definition.id}@1`, "6", "0", "7"],
      ]) {
        await page
          .getByRole("combobox", { name: "新增物品" })
          .selectOption(key!);
        await click("预览新物品");
        for (const [axis, value] of [
          ["X", x],
          ["Y", y],
          ["Z", z],
        ])
          await page
            .getByRole("spinbutton", { name: `布置 ${axis}`, exact: true })
            .fill(value!);
        await click("确认布置");
        await expect
          .poll(async () => (await state()).scene.objects.length)
          .toBe(++count);
        await settle();
      }
      const sw = await objectId("core:switch"),
        door = await objectId("core:door"),
        plate = await objectId("core:pressure"),
        ball = await objectId("core:ball"),
        light = await objectId(lamp.definition.id);
      await page.getByText("机关连接 · 0 条", { exact: true }).click();
      let links = 0;
      for (const [from, to] of [
        [sw, door],
        [plate, door],
        [plate, light],
      ]) {
        if (links === 0) {
          await page
            .getByRole("combobox", { name: "观察物品" })
            .selectOption(from);
          await page
            .getByRole("combobox", { name: "观察物品" })
            .selectOption(to);
          await expect(
            page.getByRole("combobox", { name: "机关信号来源" }),
          ).toHaveValue(from);
          await expect(
            page.getByRole("combobox", { name: "机关控制目标" }),
          ).toHaveValue(to);
        }
        await page
          .getByRole("combobox", { name: "机关信号来源" })
          .selectOption(from);
        await page
          .getByRole("combobox", { name: "机关控制目标" })
          .selectOption(to);
        await click("连接机关");
        await expect
          .poll(async () => (await state()).scene.links.length)
          .toBe(++links);
        await settle();
      }
      await click("完成布置");
      await expect.poll(() => active(plate)).toBe(true);
      await expect.poll(() => active(light)).toBe(true);
      await expect
        .poll(
          async () =>
            (await state()).frame.bodies.find(
              (b: { id: string }) => b.id === door,
            ).position.y,
        )
        .toBeGreaterThan(2.4);
      await page.getByRole("combobox", { name: "观察物品" }).selectOption(sw);
      await click("拨动开关");
      await expect.poll(() => active(sw)).toBe(true);
      await click("布置家园");
      await page.getByRole("combobox", { name: "观察物品" }).selectOption(ball);
      await click("收起所选");
      await expect
        .poll(async () => (await state()).scene.objects.length)
        .toBe(5);
      await settle();
      await click("完成布置");
      await expect.poll(() => active(plate)).toBe(false);
      await expect.poll(() => active(light)).toBe(false);
      await expect.poll(() => active(door)).toBe(true);
      await page.getByRole("combobox", { name: "观察物品" }).selectOption(sw);
      await click("拨动开关");
      await expect.poll(() => active(sw)).toBe(false);
      await expect
        .poll(
          async () =>
            (await state()).frame.bodies.find(
              (b: { id: string }) => b.id === door,
            ).position.y,
        )
        .toBeLessThan(0.01);
      await click("拨动开关");
      await expect.poll(() => active(sw)).toBe(true);
      await click("保存世界");
      await expect(page.getByTestId("physics-save-status")).toContainText(
        "已保存",
      );
      await page.reload();
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      expect((await state()).scene.links).toHaveLength(3);
      expect(await active(sw)).toBe(true);
      await page.getByText("分享与互动", { exact: true }).click();
      await page
        .getByRole("checkbox", { name: "开放参观", exact: true })
        .check();
      await visitor.goto(
        await page.getByRole("textbox", { name: "参观链接" }).inputValue(),
      );
      await expect(visitor.getByTestId("physics-online-status")).toHaveText(
        "在线 · 2 人",
      );
      expect(await active(sw, visitor)).toBe(true);
      await visitor.getByText("机关连接 · 3 条", { exact: true }).click();
      expect(
        await visitor
          .locator(".physics-controls")
          .evaluate((el) => getComputedStyle(el).overflowY),
      ).toBe("auto");
      await visitor
        .getByRole("combobox", { name: "观察物品" })
        .selectOption(sw);
      await expect(
        visitor.getByRole("button", { name: "拨动开关", exact: true }),
      ).toBeDisabled();
      await page.getByText("分享与互动", { exact: true }).click();
      await page.getByText("机关连接 · 3 条", { exact: true }).click();
      await page.screenshot({
        path: `.local/physics-mechanisms-${mobile ? "touch" : "desktop"}.png`,
        fullPage: true,
      });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
      ).toBe(false);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
      await visitorContext.close();
    }
  });
}

for (const mobile of [false, true])
  test(`main island shared terrain, jump, save and scene round-trip (${mobile ? "mobile" : "desktop"})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const errors: string[] = [];
    const welcomes: Array<{
      scene: { id: string };
      checkpointRevision: number;
    }> = [];
    page.on("websocket", (socket) =>
      socket.on("framereceived", ({ payload }) => {
        const message = JSON.parse(String(payload));
        if (message.type === "welcome") welcomes.push(message);
      }),
    );
    page.on("pageerror", (error) => errors.push(error.message));
    expect(
      (
        await page.request.post("/api/auth/development", {
          headers: { origin: "http://127.0.0.1:5207" },
          data: { name: `island_${randomUUID().slice(0, 12)}` },
        })
      ).ok(),
    ).toBe(true);
    const state = async () =>
      JSON.parse(
        (await page.getByTestId("physics-online-state").textContent())!,
      );
    await page.goto("/physics/online");
    await page
      .getByRole("button", { name: "创建物理世界", exact: true })
      .click();
    await expect(page.getByTestId("physics-online-status")).toHaveText(
      "在线 · 1 人",
    );
    await page
      .getByRole("button", { name: "主岛 · 开辟", exact: true })
      .click();
    await expect(page).toHaveURL(/scene=island/);
    await expect(page.getByTestId("physics-online-status")).toHaveText(
      "在线 · 1 人",
    );
    await expect
      .poll(async () => (await state()).scene.template.id)
      .toBe("core:island");
    await expect
      .poll(async () => (await state()).predicted.grounded)
      .toBe(true);
    const before = (await state()).predicted.position;
    if (mobile) {
      const jump = page.getByRole("button", { name: "跳跃", exact: true });
      await jump.dispatchEvent("pointerdown", { pointerId: 1 });
      await expect
        .poll(async () => (await state()).predicted.position.y)
        .toBeGreaterThan(before.y + 0.6);
      await jump.dispatchEvent("pointerup", { pointerId: 1 });
    } else {
      // Space activates a focused button. Give game input focus after scene navigation.
      await page.locator("canvas").click({ position: { x: 12, y: 12 } });
      await page.keyboard.down("Space");
      await expect
        .poll(async () => (await state()).predicted.position.y)
        .toBeGreaterThan(before.y + 0.6);
      await page.keyboard.up("Space");
    }
    await expect
      .poll(async () => (await state()).predicted.grounded)
      .toBe(true);
    await page.getByRole("button", { name: "保存世界", exact: true }).click();
    await expect(page.getByTestId("physics-save-status")).toContainText(
      "已保存",
    );
    const savedScene = (await state()).scene;
    welcomes.length = 0;
    await page.reload();
    // The periodic save can replace the recovery label before rendering finishes.
    // Verify the server's restored checkpoint and the exact retained layout instead.
    await expect
      .poll(() => welcomes.at(-1)?.checkpointRevision ?? 0)
      .toBeGreaterThan(0);
    expect(welcomes.at(-1)?.scene.id).toBe(savedScene.id);
    await expect
      .poll(async () => (await state()).scene.template.id)
      .toBe("core:island");
    expect((await state()).scene).toEqual(savedScene);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `.local/physics-main-island-${mobile ? "mobile" : "desktop"}.png`,
    });
    await page.getByRole("button", { name: "物理游乐场", exact: true }).click();
    await expect(page).toHaveURL(/scene=playground/);
    await expect
      .poll(async () => (await state()).scene.template.id)
      .toBe("core:playground");
    await page.getByRole("button", { name: "主岛", exact: true }).click();
    await expect
      .poll(async () => (await state()).scene.template.id)
      .toBe("core:island");
    expect(errors).toEqual([]);
  });

for (const mobile of [false, true])
  test(`physical library reading, movement pause and learning return (${mobile ? "mobile" : "desktop"})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const errors: string[] = [],
      legacyRequests: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (new URL(r.url()).pathname.startsWith("/api/worlds"))
        legacyRequests.push(r.url());
    });
    expect(
      (
        await page.request.post("/api/auth/development", {
          headers: { origin: "http://127.0.0.1:5207" },
          data: { name: `reader_${randomUUID().slice(0, 12)}` },
        })
      ).ok(),
    ).toBe(true);
    const state = async () =>
      JSON.parse(
        (await page.getByTestId("physics-online-state").textContent())!,
      );
    await page.goto("/physics/online");
    await page
      .getByRole("button", { name: "创建物理世界", exact: true })
      .click();
    await expect(page.getByTestId("physics-online-status")).toHaveText(
      "在线 · 1 人",
    );
    await page
      .getByRole("button", { name: "林间书屋 · 开辟", exact: true })
      .click();
    await expect
      .poll(async () => (await state()).scene.template.id)
      .toBe("core:library");
    const libraryUrl = page.url(),
      worldId = new URL(libraryUrl).pathname.split("/").at(-1);
    await expect
      .poll(async () => (await state()).predicted.grounded)
      .toBe(true);
    const book = (await state()).scene.objects.find(
      (o: { definitionId: string }) => o.definitionId === "core:reading-book",
    );
    await expect
      .poll(
        async () =>
          (await state()).frame.bodies.find(
            (b: { id: string }) => b.id === book.id,
          ).position.y,
      )
      .toBeLessThan(0.96);
    await page.getByRole("button", { name: "读书", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "林间书屋的书架" });
    await expect(dialog).toBeVisible();
    await dialog.locator(".shelf-book").first().click();
    await expect(dialog.locator(".reader-page")).toBeVisible();
    await dialog
      .getByRole("textbox", { name: "这一页的笔记" })
      .fill("书页会落在桌面上。");
    const position = (await state()).predicted.position;
    await dialog.getByRole("button", { name: "合上书架", exact: true }).focus();
    await page.keyboard.down("w");
    await page.waitForTimeout(700); // Several authoritative ticks while the reading modal owns input.
    await page.keyboard.up("w");
    expect((await state()).predicted.position.z).toBeCloseTo(position.z, 2);
    await page.screenshot({
      path: `.local/physics-library-reading-${mobile ? "mobile" : "desktop"}.png`,
    });
    await page.getByRole("button", { name: "合上书架", exact: true }).click();
    await page.getByRole("button", { name: "小墨老师", exact: true }).click();
    await expect(dialog.locator(".tutor-pane")).toBeVisible();
    await expect(
      dialog.getByRole("textbox", { name: "这一页的笔记" }),
    ).toHaveValue("书页会落在桌面上。");
    await page.getByRole("button", { name: "合上书架", exact: true }).click();
    // Navigating waits for the authoritative save and unloads the world canvas.
    await page.getByRole("button", { name: "学习中心", exact: true }).click();
    await expect(page).toHaveURL(/\/learn$/);
    await expect(page.locator("canvas")).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "回到小岛 ↗", exact: true }),
    ).toHaveAttribute("href", `/physics/online/${worldId}?scene=library`);
    const start = page.waitForResponse(
      (r) =>
        r.url().endsWith("/learning/lessons/cat-shape-lab/start") &&
        r.request().method() === "POST",
    );
    await page
      .locator('[data-lesson-id="cat-shape-lab"]')
      .getByRole("button", { name: "接受任务", exact: true })
      .click();
    const started = await (await start).json();
    expect(started.returnContext).toEqual({
      destination: "physics",
      worldId,
      scene: "library",
      position: null,
    });
    await page.getByRole("link", { name: "继续学习 →", exact: true }).click();
    await page
      .getByRole("button", { name: "保存并回到小岛", exact: true })
      .click();
    await expect(page).toHaveURL(libraryUrl);
    await expect(page.getByTestId("physics-save-status")).toContainText(
      "已恢复保存",
    );
    await expect
      .poll(async () => (await state()).scene.template.id)
      .toBe("core:library");
    await page.reload();
    await expect(page.getByTestId("physics-online-status")).toHaveText(
      "在线 · 1 人",
    );
    await page.getByRole("button", { name: "读书", exact: true }).click();
    await expect(
      dialog.getByRole("textbox", { name: "这一页的笔记" }),
    ).toHaveValue("书页会落在桌面上。");
    await page.getByRole("button", { name: "合上书架", exact: true }).click();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `.local/physics-library-${mobile ? "mobile" : "desktop"}.png`,
    });
    await page.getByRole("button", { name: "物理游乐场", exact: true }).click();
    await expect
      .poll(async () => (await state()).scene.template.id)
      .toBe("core:playground");
    await page.getByRole("button", { name: "林间书屋", exact: true }).click();
    await expect
      .poll(async () => (await state()).scene.template.id)
      .toBe("core:library");
    if (!mobile) {
      // An already-active lesson must return to the newly visited world, not its original one.
      await page.getByRole("link", { name: "← 我的世界", exact: true }).click();
      await page
        .getByRole("button", { name: "创建物理世界", exact: true })
        .click();
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      await page
        .getByRole("button", { name: "林间书屋 · 开辟", exact: true })
        .click();
      await expect
        .poll(async () => (await state()).scene.template.id)
        .toBe("core:library");
      const secondUrl = page.url();
      expect(secondUrl).not.toBe(libraryUrl);
      await page.getByRole("button", { name: "学习中心", exact: true }).click();
      await page.getByRole("link", { name: "继续学习 →", exact: true }).click();
      await page
        .getByRole("button", { name: "保存并回到小岛", exact: true })
        .click();
      await expect(page).toHaveURL(secondUrl);
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
    }
    if (!mobile) {
      // Same browser, different signed-in reader: personal notes must not leak across accounts.
      expect(
        (
          await page.request.post("/api/auth/development", {
            headers: { origin: "http://127.0.0.1:5207" },
            data: { name: `other_reader_${randomUUID().slice(0, 8)}` },
          })
        ).ok(),
      ).toBe(true);
      await page.goto("/physics/online");
      await page
        .getByRole("button", { name: "创建物理世界", exact: true })
        .click();
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      await page
        .getByRole("button", { name: "林间书屋 · 开辟", exact: true })
        .click();
      await expect
        .poll(async () => (await state()).scene.template.id)
        .toBe("core:library");
      await page.getByRole("button", { name: "读书", exact: true }).click();
      await dialog.locator(".shelf-book").first().click();
      await expect(
        dialog.getByRole("textbox", { name: "这一页的笔记" }),
      ).toHaveValue("");
      await page.getByRole("button", { name: "合上书架", exact: true }).click();
    }
    expect(errors).toEqual([]);
    expect(legacyRequests).toEqual([]);
  });

for (const mobile of [false, true])
  for (const key of ["garden", "nursery"] as const)
    test(`physical ${key} planting, growth preview and saved scene round-trip (${mobile ? "mobile" : "desktop"})`, async ({
      browser,
    }) => {
      const context = await browser.newContext({
        baseURL: "http://127.0.0.1:5207",
        viewport: mobile
          ? { width: 390, height: 844 }
          : { width: 1440, height: 1000 },
        ...(mobile ? { isMobile: true, hasTouch: true } : {}),
      });
      const page = await context.newPage(),
        errors: string[] = [];
      const welcomes: Array<{
        scene: { id: string };
        checkpointRevision: number;
      }> = [];
      page.on("websocket", (socket) =>
        socket.on("framereceived", ({ payload }) => {
          const message = JSON.parse(String(payload));
          if (message.type === "welcome") welcomes.push(message);
        }),
      );
      page.on("pageerror", (e) => errors.push(e.message));
      const state = async () =>
        JSON.parse(
          (await page.getByTestId("physics-online-state").textContent())!,
        );
      const click = async (name: string) => {
        const button = page.getByRole("button", { name, exact: true });
        if (mobile) await button.tap();
        else await button.click();
      };
      try {
        expect(
          (
            await context.request.post("/api/auth/development", {
              headers: { origin: "http://127.0.0.1:5207" },
              data: { name: `plant_${randomUUID().slice(0, 12)}` },
            })
          ).ok(),
        ).toBe(true);
        await page.goto("/physics/online");
        await click("创建物理世界");
        await expect(page.getByTestId("physics-online-status")).toHaveText(
          "在线 · 1 人",
        );
        const title = key === "garden" ? "私家花园" : "实验种植园";
        await click(`${title} · 开辟`);
        await expect
          .poll(async () => (await state()).scene.template.id)
          .toBe(`core:${key}`);
        await expect
          .poll(async () => (await state()).predicted.grounded)
          .toBe(true);
        const initial = await state(),
          plant = initial.scene.objects.find(
            (o: { definitionId: string }) =>
              o.definitionId === "core:plant-daisy-1",
          );
        await click("布置家园");
        await page
          .getByRole("combobox", { name: "观察物品" })
          .selectOption(plant.id);
        for (const stage of [2, 3]) {
          await click("预览生长");
          await expect(
            page.getByRole("spinbutton", { name: "布置 X", exact: true }),
          ).toBeDisabled();
          await expect(
            page.getByTestId("physics-placement-preview"),
          ).toContainText("预览可放置");
          await click("确认生长");
          await expect
            .poll(
              async () =>
                (await state()).scene.objects.find(
                  (o: { id: string }) => o.id === plant.id,
                ).definitionId,
            )
            .toBe(`core:plant-daisy-${stage}`);
          await expect(
            page.getByRole("button", { name: "确认生长", exact: true }),
          ).toHaveCount(0);
        }
        await expect(
          page.getByRole("button", { name: "已经成熟", exact: true }),
        ).toBeDisabled();
        expect(
          (await state()).scene.objects.find(
            (o: { id: string }) => o.id === plant.id,
          ).position,
        ).toEqual(plant.position);
        await page
          .getByRole("combobox", { name: "新增物品" })
          .selectOption("core:plant-oak-1");
        await click("预览新物品");
        for (const [axis, value] of [
          ["X", key === "garden" ? 18 : 30],
          ["Y", 0.25],
          ["Z", key === "garden" ? 21 : 14],
        ])
          await page
            .getByRole("spinbutton", { name: `布置 ${axis}`, exact: true })
            .fill(String(value));
        await expect(
          page.getByTestId("physics-placement-preview"),
        ).toContainText("只种花");
        await expect(
          page.getByRole("button", { name: "确认布置", exact: true }),
        ).toBeDisabled();
        await click("取消预览");
        await page
          .getByRole("combobox", { name: "新增物品" })
          .selectOption("core:plant-daisy-1");
        await click("预览新物品");
        for (const [axis, value] of [
          ["X", key === "garden" ? 18 : 30],
          ["Y", 0.25],
          ["Z", key === "garden" ? 21 : 14],
        ])
          await page
            .getByRole("spinbutton", { name: `布置 ${axis}`, exact: true })
            .fill(String(value));
        await expect(
          page.getByTestId("physics-placement-preview"),
        ).toContainText("预览可放置");
        await click("确认布置");
        await expect
          .poll(async () => (await state()).scene.objects.length)
          .toBe(initial.scene.objects.length + 1);
        await expect(
          page.getByRole("button", { name: "确认布置", exact: true }),
        ).toHaveCount(0);
        const added = (await state()).scene.objects.find(
          (o: { id: string }) =>
            !initial.scene.objects.some((v: { id: string }) => v.id === o.id),
        );
        await page
          .getByRole("combobox", { name: "观察物品" })
          .selectOption(added.id);
        await click("收起所选");
        await expect
          .poll(async () => (await state()).scene.objects.length)
          .toBe(initial.scene.objects.length);
        await click("完成布置");
        await click("保存世界");
        await expect(page.getByTestId("physics-save-status")).toContainText(
          "已保存",
        );
        const savedScene = (await state()).scene;
        welcomes.length = 0;
        await page.reload();
        // A periodic checkpoint may replace the recovery label immediately.
        await expect
          .poll(() => welcomes.at(-1)?.checkpointRevision ?? 0)
          .toBeGreaterThan(0);
        expect(welcomes.at(-1)?.scene.id).toBe(savedScene.id);
        await expect
          .poll(async () => (await state()).scene)
          .toEqual(savedScene);
        expect(
          (await state()).scene.objects.find(
            (o: { id: string }) => o.id === plant.id,
          ).definitionId,
        ).toBe("core:plant-daisy-3");
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        // The save receipt can arrive before Canvas mounts. An acknowledged
        // prediction input proves the R3F frame loop has actually started.
        await expect
          .poll(async () => {
            const current = await state();
            return (
              current.frame.players.find(
                (player: { id: string }) => player.id === current.you,
              )?.ackInput ?? -1
            );
          })
          .toBeGreaterThan(4);
        await page.screenshot({
          path: `.local/physics-${key}-${mobile ? "mobile" : "desktop"}.png`,
        });
        await click("物理游乐场");
        await expect
          .poll(async () => (await state()).scene.template.id)
          .toBe("core:playground");
        await click(title);
        await expect
          .poll(async () => (await state()).scene.template.id)
          .toBe(`core:${key}`);
        expect(
          (await state()).scene.objects.find(
            (o: { id: string }) => o.id === plant.id,
          ).definitionId,
        ).toBe("core:plant-daisy-3");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });

for (const mobile of [false, true])
  test(`themed rooms render, jump, save and return (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 1000 },
      ...(mobile ? { isMobile: true, hasTouch: true } : {}),
    });
    const page = await context.newPage(),
      errors: string[] = [],
      legacy: string[] = [];
    const welcomes: Array<{
      scene: { id: string };
      checkpointRevision: number;
    }> = [];
    page.on("websocket", (socket) =>
      socket.on("framereceived", ({ payload }) => {
        const message = JSON.parse(String(payload));
        if (message.type === "welcome") welcomes.push(message);
      }),
    );
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (/\/api\/worlds(?:\?|\/|$)/.test(new URL(r.url()).pathname))
        legacy.push(r.url());
    });
    const state = async () =>
      JSON.parse(
        (await page.getByTestId("physics-online-state").textContent())!,
      );
    const click = async (name: string) => {
      const b = page.getByRole("button", { name, exact: true });
      if (mobile) await b.tap();
      else await b.click();
    };
    const themes = [
      ["home", "家园小院"],
      ["meadow", "风眠草地"],
      ["forest", "狐狸森林"],
      ["pond", "静水池塘"],
      ["lab", "自然实验室"],
      ["beach", "月牙沙滩"],
      ["starlight", "星光秘境"],
      ["mountain", "听风山"],
      ["dinosaur", "恐龙公园"],
    ];
    const savedScenes = new Map<string, { id: string; objects: string[] }>();
    try {
      expect(
        (
          await context.request.post("/api/auth/development", {
            headers: { origin: "http://127.0.0.1:5207" },
            data: { name: `themes_${randomUUID().slice(0, 12)}` },
          })
        ).ok(),
      ).toBe(true);
      await page.goto("/physics/online");
      await click("创建物理世界");
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      for (const [key, name] of themes) {
        await click(`${name} · 开辟`);
        await expect
          .poll(async () => (await state()).scene.template.id)
          .toBe(`core:${key}`);
        await expect
          .poll(async () => (await state()).predicted.grounded)
          .toBe(true);
        await expect
          .poll(async () => {
            const s = await state();
            return (
              s.frame.players.find((p: { id: string }) => p.id === s.you)
                ?.ackInput ?? -1
            );
          })
          .toBeGreaterThan(4);
        const initial = await state();
        savedScenes.set(key!, {
          id: initial.scene.id,
          objects: initial.scene.objects
            .map((o: { id: string }) => o.id)
            .sort(),
        });
        const jump = page.getByRole("button", { name: "跳跃", exact: true });
        await jump.scrollIntoViewIfNeeded();
        const cdp = mobile ? await context.newCDPSession(page) : null;
        if (cdp) {
          const box = (await jump.boundingBox())!;
          await cdp.send("Input.dispatchTouchEvent", {
            type: "touchStart",
            touchPoints: [
              { x: box.x + box.width / 2, y: box.y + box.height / 2 },
            ],
          });
        } else await page.keyboard.down("Space");
        await expect
          .poll(async () => (await state()).predicted.position.y, {
            timeout: 5000,
            intervals: [20, 40, 60],
          })
          .toBeGreaterThan(initial.predicted.position.y + 0.1);
        if (cdp) {
          await cdp.send("Input.dispatchTouchEvent", {
            type: "touchEnd",
            touchPoints: [],
          });
          await cdp.detach();
        } else await page.keyboard.up("Space");
        await expect
          .poll(async () => (await state()).predicted.grounded)
          .toBe(true);
        if (key === "dinosaur") {
          const before = (await state()).predicted.position;
          await click("公园导览 · 四处发现");
          const guide = page.getByRole("dialog", { name: "恐龙公园导览" });
          await expect(guide).toBeVisible();
          for (const [area, title] of [
            ["翼龙岩崖", "翼龙 · 乘风的邻居"],
            ["迅猛龙林地", "迅猛龙 · 有羽毛的恐龙"],
            ["蛋巢观察区", "蛋巢 · 安静观察"],
            ["孔雀湿地", "现代孔雀 · 羽屏里的眼睛"],
          ]) {
            await click(area!);
            await expect(
              guide.getByRole("heading", { name: title }),
            ).toBeVisible();
            await expect(
              guide.getByRole("button", { name: area, exact: true }),
            ).toHaveAttribute("aria-pressed", "true");
            if (area === "蛋巢观察区" || area === "翼龙岩崖") {
              await page.screenshot({
                animations: "disabled",
                path: `.local/physics-dinosaur-${area === "蛋巢观察区" ? "nests" : "cliffs"}-${mobile ? "touch" : "desktop"}.png`,
              });
            }
          }
          await page.keyboard.down("w");
          await page.waitForTimeout(400);
          await page.keyboard.up("w");
          const after = (await state()).predicted.position;
          expect(
            Math.hypot(after.x - before.x, after.z - before.z),
          ).toBeLessThan(0.1);
          await guide.evaluate((el) => {
            el.scrollTop = el.scrollHeight;
          });
          await expect(
            guide.getByRole("button", { name: "继续探索" }),
          ).toBeInViewport();
          await click("迅猛龙林地");
          await page.screenshot({
            animations: "disabled",
            path: `.local/physics-dinosaur-guide-${mobile ? "touch" : "desktop"}.png`,
          });
          if (mobile) await click("继续探索");
          else await page.keyboard.press("Escape");
          await expect(guide).toHaveCount(0);
          expect((await state()).scene.id).toBe(initial.scene.id);
        }
        if (key === "lab") {
          const samples = initial.scene.objects.filter(
            (o: { definitionId: string }) =>
              o.definitionId.startsWith("core:sample-bottle-"),
          );
          expect(samples).toHaveLength(12);
          await page
            .getByRole("combobox", { name: "观察物品" })
            .selectOption(samples[0].id);
          await expect(
            page.getByRole("button", { name: "拿起", exact: true }),
          ).toBeVisible();
        }
        await click("保存世界");
        await expect(page.getByTestId("physics-save-status")).toContainText(
          "已保存",
        );
        const receivedBeforeReload = welcomes.length;
        await page.reload();
        await expect
          .poll(() => welcomes.length)
          .toBeGreaterThan(receivedBeforeReload);
        expect(welcomes.at(-1)!.scene.id).toBe(initial.scene.id);
        expect(welcomes.at(-1)!.checkpointRevision).toBeGreaterThan(0);
        await expect(page.getByTestId("physics-save-status")).toContainText(
          /已(?:恢复)?保存/,
        );
        await expect
          .poll(async () => {
            const s = await state();
            return (
              s.frame.players.find((p: { id: string }) => p.id === s.you)
                ?.ackInput ?? -1
            );
          })
          .toBeGreaterThan(4);
        expect((await state()).scene.template.id).toBe(`core:${key}`);
        expect((await state()).scene.objects.length).toBe(
          initial.scene.objects.length,
        );
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        await page.evaluate(() => scrollTo(0, 0));
        await page.screenshot({
          path: `.local/physics-theme-${key}-${mobile ? "touch" : "desktop"}.png`,
        });
        if (key === "mountain") {
          await expect(
            page.getByText("沿真实坡面登上山顶，在观景台听风远眺", {
              exact: true,
            }),
          ).toBeVisible();
          if (!mobile) {
            await page.locator("canvas").hover();
            for (let i = 0; i < 30; i++) {
              await page.mouse.wheel(0, 120);
              await page.waitForTimeout(20);
            }
            // Let orbit damping settle for a stable overview artifact, not a functional assertion.
            await page.waitForTimeout(700);
            await page.screenshot({
              path: ".local/physics-mountain-overview.png",
            });
          }
        }
      }
      for (const [key, name] of [...themes].reverse()) {
        if ((await state()).scene.template.id !== `core:${key}`)
          await click(name!);
        // Periodic checkpoints may replace the welcome text with a fresh saved timestamp.
        // Assert the exact room and retained instances instead of that transient label.
        const saved = savedScenes.get(key!)!;
        await expect.poll(async () => (await state()).scene.id).toBe(saved.id);
        expect(
          (await state()).scene.objects.map((o: { id: string }) => o.id).sort(),
        ).toEqual(saved.objects);
        await expect(page.getByTestId("physics-online-status")).toHaveText(
          "在线 · 1 人",
        );
      }
      expect(errors).toEqual([]);
      expect(legacy).toEqual([]);
    } finally {
      await context.close();
    }
  });

for (const mobile of [false, true])
  test(`account avatar dressing persists and reaches visitors (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 1000 },
      ...(mobile ? { isMobile: true, hasTouch: true } : {}),
    });
    const visitorContext = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
    });
    const host = await context.newPage(),
      visitor = await visitorContext.newPage(),
      errors: string[] = [];
    for (const page of [host, visitor])
      page.on("pageerror", (e) => errors.push(e.message));
    const state = async (page = host) =>
      JSON.parse(
        (await page.getByTestId("physics-online-state").textContent())!,
      );
    const me = async (page = host) => {
      const s = await state(page);
      return s.frame.players.find((p: { id: string }) => p.id === s.you);
    };
    const click = async (name: string) => {
      const b = host.getByRole("button", { name, exact: true });
      if (mobile) await b.tap();
      else await b.click();
    };
    try {
      for (const c of [context, visitorContext])
        expect(
          (
            await c.request.post("/api/auth/development", {
              headers: { origin: "http://127.0.0.1:5207" },
              data: { name: `avatar_${randomUUID().slice(0, 10)}` },
            })
          ).ok(),
        ).toBe(true);
      await host.goto("/physics/online");
      await click("创建物理世界");
      await expect(host.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      await host.getByText("分享与互动", { exact: true }).click();
      await host
        .getByRole("checkbox", { name: "开放参观", exact: true })
        .check();
      const link = host.getByRole("textbox", { name: "参观链接" });
      await expect(link).toBeVisible();
      await visitor.goto(await link.inputValue());
      await expect(visitor.getByTestId("physics-online-status")).toHaveText(
        "在线 · 2 人",
      );
      await host.bringToFront();
      await click("我的形象");
      const dialog = host.getByRole("dialog", { name: "我的形象" });
      await expect(dialog).toBeVisible();
      for (const form of ["熊猫仔", "小岛民", "兔宝", "猫灵", "小狐灵"]) {
        await click(form);
        await expect(
          dialog.getByRole("button", { name: form, exact: true }),
        ).toHaveAttribute("aria-pressed", "true");
      }
      await click("猫灵");
      await click("主题色 #6f9fc4");
      await click("贝雷帽");
      const before = (await me()).position;
      await host.keyboard.down("w");
      await host.waitForTimeout(350);
      await host.keyboard.up("w");
      const after = (await me()).position;
      expect(Math.hypot(after.x - before.x, after.z - before.z)).toBeLessThan(
        0.1,
      );
      await click("保存形象");
      await expect(dialog.getByRole("status")).toHaveText("形象已保存到账号");
      await expect(dialog.getByRole("status")).toBeVisible();
      await expect
        .poll(async () => (await me()).appearance.avatar.form)
        .toBe("catbot");
      const self = (await state()).you;
      await expect
        .poll(
          async () =>
            (await state(visitor)).frame.players.find(
              (p: { id: string }) => p.id === self,
            )?.appearance.avatar.hat,
        )
        .toBe("beret");
      expect((await me(visitor)).appearance.avatar.form).toBe("foxbot");
      await dialog.evaluate((el) => {
        el.scrollTop = 0;
      });
      await host.screenshot({
        path: `.local/physics-avatar-dressing-${mobile ? "touch" : "desktop"}.png`,
        animations: "disabled",
      });
      await click("星星冠 · 3★兑换");
      await expect(dialog.getByRole("alert")).toContainText("还差");
      await expect(dialog.getByRole("alert")).toBeVisible();
      await click("关闭装扮");
      await expect(dialog).toHaveCount(0);
      await visitorContext.close();
      await expect(host.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      await host.reload();
      await expect
        .poll(async () => (await me()).appearance.avatar)
        .toEqual({ form: "catbot", accent: "#6f9fc4", hat: "beret" });
      await click("听风山 · 开辟");
      await expect
        .poll(async () => (await state()).scene.template.id)
        .toBe("core:mountain");
      await expect
        .poll(async () => (await me()).appearance.avatar.form)
        .toBe("catbot");
      await expect.poll(async () => (await me()).ackInput).toBeGreaterThan(5);
      await host.evaluate(() => scrollTo(0, 0));
      await host.screenshot({
        path: `.local/physics-avatar-world-${mobile ? "touch" : "desktop"}.png`,
        animations: "disabled",
      });
      await click("我的形象");
      await click("熊猫仔");
      const profile = await (
        await context.request.get("/api/physics/avatar")
      ).json();
      expect(
        (
          await context.request.put("/api/physics/avatar", {
            headers: { origin: "http://127.0.0.1:5207" },
            data: {
              expectedRevision: profile.revision,
              avatar: { form: "bunnybot", accent: "#5fa382", hat: "straw" },
            },
          })
        ).ok(),
      ).toBe(true);
      await click("保存形象");
      await expect(dialog.getByRole("alert")).toContainText("另一台设备");
      await expect(dialog.getByRole("alert")).toBeVisible();
      await click("重新载入形象");
      await expect(
        dialog.getByRole("button", { name: "兔宝", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      await click("关闭装扮");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
      await visitorContext.close();
    }
  });

for (const mobile of [false, true])
  test(`official home entry, scene routes, history save and visits (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 1000 },
      ...(mobile ? { isMobile: true, hasTouch: true } : {}),
    });
    const visitorContext = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
    });
    const page = await context.newPage(),
      visitor = await visitorContext.newPage();
    const errors: string[] = [],
      legacy: string[] = [];
    for (const p of [page, visitor]) {
      p.on("pageerror", (e) => errors.push(e.message));
      p.on("request", (r) => {
        if (/\/api\/worlds(?:\/|\?|$)/.test(r.url())) legacy.push(r.url());
      });
    }
    let rejectSave = false,
      saves = 0;
    await page.routeWebSocket("**/api/physics/scenes/*/socket*", (route) => {
      const server = route.connectToServer();
      route.onMessage((raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === "save") saves++;
        if (msg.type === "save" && rejectSave)
          route.send(
            JSON.stringify({
              type: "error",
              requestId: msg.requestId,
              code: "SAVE_FAILED",
              message: "测试：离开前保存失败",
            }),
          );
        else server.send(raw);
      });
      server.onMessage((raw) => route.send(raw));
    });
    const state = async (p = page) =>
      JSON.parse((await p.getByTestId("physics-online-state").textContent())!);
    const click = async (name: string) => {
      const b = page.getByRole("button", { name, exact: true });
      if (mobile) await b.tap();
      else await b.click();
    };
    try {
      expect(
        (
          await context.request.post("/api/auth/development", {
            headers: { origin: "http://127.0.0.1:5207" },
            data: { name: `entry_${randomUUID().slice(0, 10)}` },
          })
        ).ok(),
      ).toBe(true);
      await page.goto("/island");
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      const worldId = new URL(page.url()).searchParams.get("world")!;
      expect(worldId).toBeTruthy();
      expect((await state()).scene.template.id).toBe("core:island");
      expect(
        (await (await context.request.get("/api/physics/worlds")).json()).items,
      ).toHaveLength(1);
      const scenes = [
        ["home", "家园小院"],
        ["garden", "私家花园"],
        ["meadow", "风眠草地"],
        ["forest", "狐狸森林"],
        ["library", "林间书屋"],
        ["pond", "静水池塘"],
        ["lab", "自然实验室"],
        ["nursery", "实验种植园"],
        ["mountain", "听风山"],
        ["starlight", "星光秘境"],
        ["beach", "月牙沙滩"],
        ["dinosaur", "恐龙公园"],
      ];
      for (const [key, name] of scenes) {
        await click(`${name} · 开辟`);
        await expect(page).toHaveURL(
          `http://127.0.0.1:5207/${key}?world=${worldId}`,
        );
        await expect
          .poll(async () => (await state()).scene.template.id)
          .toBe(`core:${key}`);
        await expect(page.getByTestId("physics-online-status")).toHaveText(
          "在线 · 1 人",
        );
      }
      rejectSave = true;
      const before = saves;
      const historyIndex = await page.evaluate(() => history.state.idx);
      await page.evaluate(() => history.back());
      await expect(page.getByRole("alert")).toContainText("离开前保存失败");
      await expect(page).toHaveURL(
        `http://127.0.0.1:5207/dinosaur?world=${worldId}`,
      );
      expect(saves).toBeGreaterThan(before);
      await expect
        .poll(() => page.evaluate(() => history.state.idx))
        .toBe(historyIndex);
      await expect(page.locator(".physics-header")).not.toHaveAttribute(
        "inert",
        "",
      );
      rejectSave = false;
      await page.evaluate(() => history.back());
      await expect(page).toHaveURL(
        `http://127.0.0.1:5207/beach?world=${worldId}`,
      );
      await expect
        .poll(async () => (await state()).scene.template.id)
        .toBe("core:beach");
      await page.evaluate(() => history.forward());
      await expect
        .poll(async () => (await state()).scene.template.id)
        .toBe("core:dinosaur");
      await click("主岛");
      await page.getByText("分享与互动", { exact: true }).click();
      await page
        .getByRole("checkbox", { name: "开放参观", exact: true })
        .check();
      const link = page.getByRole("textbox", { name: "参观链接" });
      await expect(link).toBeVisible();
      const share = await link.inputValue();
      expect(share).toContain(`/visit/${worldId}?t=`);
      await visitor.goto(share);
      await visitor.getByRole("textbox", { name: "你的名字" }).fill("新朋友");
      await visitor.getByRole("button", { name: "以访客身份进入" }).click();
      await expect(visitor.getByTestId("physics-online-status")).toHaveText(
        "在线 · 2 人",
      );
      await visitor
        .getByRole("button", { name: "林间书屋", exact: true })
        .click();
      await expect(visitor).toHaveURL(
        new RegExp(`/visit/${worldId}/library\\?t=`),
      );
      await expect
        .poll(async () => (await state(visitor)).scene.template.id)
        .toBe("core:library");
      expect(
        (await (await visitorContext.request.get("/api/physics/worlds")).json())
          .items,
      ).toHaveLength(0);
      await visitorContext.close();
      await page.bringToFront();
      await click("林间书屋");
      await click("学习中心");
      await expect(page).toHaveURL(/\/learn$/);
      await expect(page.locator("canvas")).toHaveCount(0);
      await expect(
        page.getByRole("link", { name: "回到小岛 ↗", exact: true }),
      ).toHaveAttribute("href", `/library?world=${worldId}`);
      const response = page.waitForResponse(
        (r) =>
          r.url().endsWith("/learning/lessons/cat-shape-lab/start") &&
          r.request().method() === "POST",
      );
      await page
        .locator('[data-lesson-id="cat-shape-lab"]')
        .getByRole("button", { name: "接受任务", exact: true })
        .click();
      expect((await (await response).json()).returnContext).toEqual({
        destination: "physics-home",
        worldId,
        scene: "library",
        position: null,
      });
      await page.getByRole("link", { name: "继续学习 →", exact: true }).click();
      await page
        .getByRole("button", { name: "保存并回到小岛", exact: true })
        .click();
      await expect(page).toHaveURL(
        `http://127.0.0.1:5207/library?world=${worldId}`,
      );
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      await page.reload();
      await expect
        .poll(async () => (await state()).scene.template.id)
        .toBe("core:library");
      await page.screenshot({
        path: `.local/physics-official-entry-${mobile ? "touch" : "desktop"}.png`,
        animations: "disabled",
      });
      await click("退出登录");
      await expect(
        page.getByRole("heading", { name: "登录后进入世界" }),
      ).toBeVisible();
      expect((await context.request.get("/api/auth/me")).status()).toBe(401);
      await expect(page).toHaveURL("http://127.0.0.1:5207/island");
      await page.getByRole("textbox", { name: "你的名字" }).fill("新的朋友");
      await click("以访客身份进入");
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      expect(new URL(page.url()).searchParams.get("world")).not.toBe(worldId);
      expect(
        (await (await context.request.get("/api/physics/worlds")).json()).items,
      ).toHaveLength(1);
      expect(legacy).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
      await visitorContext.close();
    }
  });

test("home entry waits for an explicit runtime configuration and retries without legacy initialization", async ({
  page,
}) => {
  const legacy: string[] = [];
  page.on("request", (r) => {
    if (/\/api\/worlds(?:\/|\?|$)/.test(r.url())) legacy.push(r.url());
  });
  expect(
    (
      await page.request.post("/api/auth/development", {
        headers: { origin: "http://127.0.0.1:5207" },
        data: { name: `gate_${randomUUID().slice(0, 10)}` },
      })
    ).ok(),
  ).toBe(true);
  await page.route("**/api/physics/config", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "UNAVAILABLE", message: "测试：家园配置暂不可用" },
      }),
    }),
  );
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("家园配置暂不可用");
  await expect(page.locator("canvas")).toHaveCount(0);
  expect(
    (await (await page.request.get("/api/physics/worlds")).json()).items,
  ).toHaveLength(0);
  await page.unroute("**/api/physics/config");
  await page.getByRole("button", { name: "重新连接", exact: true }).click();
  await expect(page.getByTestId("physics-online-status")).toHaveText(
    "在线 · 1 人",
  );
  await expect(page).toHaveURL(/\/island\?world=/);
  expect(legacy).toEqual([]);
});

for (const mobile of [false, true])
  test(`new home wilderness journal, offline departure and cloud conflict (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 1000 },
      ...(mobile ? { isMobile: true, hasTouch: true } : {}),
    });
    const page = await context.newPage(),
      errors: string[] = [],
      legacy: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (/\/api\/worlds(?:\/|\?|$)/.test(r.url())) legacy.push(r.url());
    });
    const click = async (name: string) => {
      const b = page.getByRole("button", { name, exact: true });
      if (mobile) await b.tap();
      else await b.click();
    };
    const world = page.getByTestId("wilderness");
    const move = async (distance: number) => {
      const z = Number(await world.getAttribute("data-z"));
      if (mobile) {
        const cdp = await context.newCDPSession(page),
          b = page.getByRole("button", { name: "向前", exact: true });
        await b.scrollIntoViewIfNeeded();
        const r = (await b.boundingBox())!;
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }],
        });
        await expect
          .poll(async () => Number(await world.getAttribute("data-z")))
          .toBeLessThan(z - distance);
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
        await cdp.detach();
      } else {
        await page.keyboard.down("w");
        await expect
          .poll(async () => Number(await world.getAttribute("data-z")))
          .toBeLessThan(z - distance);
        await page.keyboard.up("w");
      }
    };
    try {
      expect(
        (
          await context.request.post("/api/auth/development", {
            headers: { origin: "http://127.0.0.1:5207" },
            data: { name: `wild_home_${randomUUID().slice(0, 8)}` },
          })
        ).ok(),
      ).toBe(true);
      await page.goto("/dinosaur");
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      const id = new URL(page.url()).searchParams.get("world")!,
        endpoint = `/api/physics/worlds/${id}/exploration`;
      await click("探索外围");
      await expect(page).toHaveURL(
        `http://127.0.0.1:5207/dinosaur/explore?world=${id}`,
      );
      await expect(world).toHaveAttribute("data-physics-ready", "true");
      await expect(world).toHaveAttribute("data-loaded", "25");
      await page
        .getByRole("button", { name: /^观察.*新发现/ })
        .first()
        .click();
      await expect(world).toHaveAttribute("data-discovered", "1");
      const number = await page.getByTestId("observation-number").innerText();
      await click("关闭观察");
      await move(5);
      await click("保存进度");
      await expect(world).toHaveAttribute("data-save-status", "synced");
      const record = await (await context.request.get(endpoint)).json();
      expect(record.state.discoveries).toHaveLength(1);
      const z = Number(await world.getAttribute("data-z"));
      await page.reload();
      await expect(world).toHaveAttribute("data-physics-ready", "true");
      expect(
        Math.abs(Number(await world.getAttribute("data-z")) - z),
      ).toBeLessThan(1);
      await expect(world).toHaveAttribute("data-discovered", "1");
      await page.getByRole("button", { name: /^探索手记/ }).click();
      await page.getByRole("button").filter({ hasText: number }).click();
      await expect(page.getByTestId("observation-number")).toHaveText(number);
      await click("关闭观察");
      await page.route(
        `**/api/physics/worlds/${id}/exploration`,
        async (route) => {
          if (route.request().method() === "PUT")
            await route.fulfill({
              status: 503,
              contentType: "application/json",
              body: JSON.stringify({
                error: { code: "UNAVAILABLE", message: "测试：暂时离线" },
              }),
            });
          else await route.continue();
        },
      );
      await move(3);
      await click("返回恐龙公园");
      await expect(
        page.getByRole("alert").filter({ hasText: "尚未同步" }),
      ).toBeVisible();
      await expect(world).not.toHaveAttribute("inert", "");
      await expect(page).toHaveURL(
        `http://127.0.0.1:5207/dinosaur/explore?world=${id}`,
      );
      await page.unroute(`**/api/physics/worlds/${id}/exploration`);
      await click("返回恐龙公园");
      await expect(page).toHaveURL(
        `http://127.0.0.1:5207/dinosaur?world=${id}`,
      );
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      await click("探索外围");
      await expect(world).toHaveAttribute("data-physics-ready", "true");
      const fresh = await (await context.request.get(endpoint)).json();
      expect(
        (
          await context.request.put(endpoint, {
            headers: { origin: "http://127.0.0.1:5207" },
            data: {
              revision: fresh.revision,
              mutationId: randomUUID(),
              state: {
                ...fresh.state,
                position: { chunk: { x: 0, z: 0 }, x: 48, z: 39 },
              },
            },
          })
        ).ok(),
      ).toBe(true);
      await move(2);
      await click("保存进度");
      await expect(world).toHaveAttribute("data-save-status", "conflict");
      await click("载入云端进度");
      await expect(world).toHaveAttribute("data-save-status", "synced");
      await expect
        .poll(async () => Number(await world.getAttribute("data-z")))
        .toBeCloseTo(39, 0);
      await expect(world).toHaveAttribute("data-physics-ready", "true");
      await expect(world).toHaveAttribute("data-loaded", "25");
      await expect(page.locator(".wild-loading")).toHaveCount(0);
      await expect
        .poll(async () =>
          Number(
            await world.locator("canvas").getAttribute("data-physics-tick"),
          ),
        )
        .toBeGreaterThan(10);
      await page.screenshot({
        path: `.local/physics-home-wilderness-${mobile ? "touch" : "desktop"}.png`,
        animations: "disabled",
      });
      await page.evaluate(() => history.back());
      await expect(page).toHaveURL(
        `http://127.0.0.1:5207/dinosaur?world=${id}`,
      );
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      expect(legacy).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

for (const mobile of [false, true])
  test(`wilderness forage collects on foot into account receipts (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 1000 },
      ...(mobile ? { isMobile: true, hasTouch: true } : {}),
    });
    const auth = await context.request.post("/api/auth/development", {
      headers: { origin: "http://127.0.0.1:5207" },
      data: { name: `wild_find_${randomUUID().slice(0, 12)}` },
    });
    expect(auth.ok()).toBe(true);
    const user = await auth.json();
    const page = await context.newPage(),
      errors: string[] = [],
      legacy: string[] = [];
    await page.addInitScript(() => {
      const w = window as typeof window & { __wildAudio: AudioContext[] };
      w.__wildAudio = [];
      const Base = window.AudioContext;
      window.AudioContext = class extends Base {
        constructor(options?: AudioContextOptions) {
          super(options);
          w.__wildAudio.push(this);
        }
      };
    });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (/\/api\/worlds(?:\/|\?|$)/.test(r.url())) legacy.push(r.url());
    });
    const world = page.getByTestId("wilderness");
    try {
      await page.goto("/dinosaur");
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      const id = new URL(page.url()).searchParams.get("world")!,
        offers = async () =>
          (
            await context.request.get(
              `/api/physics/worlds/${id}/exploration/forage?accountId=${user.id}&chunk=0,0`,
            )
          ).json();
      const available = await offers();
      expect(available.spots.length).toBeGreaterThan(0);
      await page.getByRole("button", { name: "探索外围", exact: true }).click();
      await expect(page).toHaveURL(
        `http://127.0.0.1:5207/dinosaur/explore?world=${id}`,
      );
      await expect(world).toHaveAttribute("data-physics-ready", "true");
      await page
        .getByRole("button", { name: "拾取提示音", exact: true })
        .click();
      await expect(
        page.getByRole("button", { name: "关闭拾取提示音", exact: true }),
      ).toBeEnabled();
      // Departure spawn sits at (48, 40) in absolute exploration coordinates.
      const target = available.spots.sort(
        (a: any, b: any) =>
          Math.hypot(a.position.x - 48, a.position.z - 40) -
          Math.hypot(b.position.x - 48, b.position.z - 40),
      )[0];
      const session = mobile ? await context.newCDPSession(page) : null;
      const buttons: Record<string, string> = {
        w: "向前",
        s: "向后",
        a: "向左",
        d: "向右",
      };
      let held = "";
      const release = async () => {
        if (!held) return;
        if (session)
          await session.send("Input.dispatchTouchEvent", {
            type: "touchEnd",
            touchPoints: [],
          });
        else await page.keyboard.up(held);
        held = "";
      };
      const begin = Date.now();
      try {
        while (Date.now() - begin < 40000) {
          const x = Number(await world.getAttribute("data-x")),
            z = Number(await world.getAttribute("data-z")),
            dx = target.position.x - x,
            dz = target.position.z - z;
          if (Math.hypot(dx, dz) < 0.65) break;
          // The follow camera keeps its initial (0, +20) offset.
          const forward = -20 * dz,
            right = 20 * dx;
          const key =
            Math.abs(forward) > Math.abs(right)
              ? forward > 0
                ? "w"
                : "s"
              : right > 0
                ? "d"
                : "a";
          if (key !== held) {
            await release();
            if (session) {
              const button = page.getByRole("button", {
                name: buttons[key],
                exact: true,
              });
              await button.scrollIntoViewIfNeeded();
              const box = (await button.boundingBox())!;
              await session.send("Input.dispatchTouchEvent", {
                type: "touchStart",
                touchPoints: [
                  { x: box.x + box.width / 2, y: box.y + box.height / 2 },
                ],
              });
            } else await page.keyboard.down(key);
            held = key;
          }
          await page.waitForTimeout(120);
        }
      } finally {
        await release();
        await session?.detach();
      }
      const inventory = async () =>
        (
          await context.request.get(`/api/inventory?accountId=${user.id}`)
        ).json();
      await expect
        .poll(async () => (await inventory()).collected[target.kind] ?? 0, {
          timeout: 8000,
        })
        .toBeGreaterThan(0);
      await expect(page.getByTestId("forage-message")).toContainText(
        "已放入背包",
      );
      const after = await offers(),
        cooled = after.spots.find((s: any) => s.id === target.id);
      expect(cooled.readyAt).toBeGreaterThan(Date.now() + 150000);
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (
                window as typeof window & { __wildAudio: AudioContext[] }
              ).__wildAudio.at(-1)?.state,
          ),
        )
        .toBe("running");
      await page.reload();
      await expect(world).toHaveAttribute("data-physics-ready", "true");
      expect(
        (await offers()).spots.find((s: any) => s.id === target.id).readyAt,
      ).toBe(cooled.readyAt);
      await page.screenshot({
        path: `.local/physics-wild-forage-${mobile ? "touch" : "desktop"}.png`,
        animations: "disabled",
      });
      expect(legacy).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

for (const mobile of [false, true])
  test(`resident deep chat opens from physics rooms and streams replies (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 1000 },
      ...(mobile ? { isMobile: true, hasTouch: true } : {}),
    });
    const auth = await context.request.post("/api/auth/development", {
      headers: { origin: "http://127.0.0.1:5207" },
      data: { name: `talk_${randomUUID().slice(0, 12)}` },
    });
    expect(auth.ok()).toBe(true);
    const page = await context.newPage(),
      errors: string[] = [],
      legacy: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (/\/api\/worlds(?:\/|\?|$)/.test(r.url())) legacy.push(r.url());
    });
    // The LLM itself is not exercised here; a canned SSE reply proves the
    // client stream, panel and input flow end to end.
    await page.route("**/api/intelligence/status", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          tutor: false,
          npc: true,
          speech: false,
          asr: false,
          model: "mock",
        }),
      });
    });
    await page.route("**/api/npc/chat", async (route) => {
      expect(route.request().method()).toBe("POST");
      await route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: [
          'event: delta\ndata: {"text":"你好"}\n\n',
          'event: delta\ndata: {"text":"呀，"}\n\n',
          'event: delta\ndata: {"text":"又见面啦。"}\n\n',
          'event: done\ndata: {"finish":"stop"}\n\n',
        ].join(""),
      });
    });
    const click = async (name: string) => {
      const b = page.getByRole("button", { name, exact: true });
      if (mobile) await b.tap();
      else await b.click();
    };
    const state = async () =>
      JSON.parse(
        (await page.getByTestId("physics-online-state").textContent())!,
      );
    try {
      await page.goto("/forest");
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      const canvas = page.locator("canvas");
      await expect
        .poll(async () => canvas.getAttribute("data-residents") ?? "")
        .toContain("团团");
      const button = page.getByRole("button", {
        name: "和团团说说话",
        exact: true,
      });
      const session = mobile ? await context.newCDPSession(page) : null;
      const buttons: Record<string, string> = {
        w: "向前",
        s: "向后",
        a: "向左",
        d: "向右",
      };
      let held = "";
      const release = async () => {
        if (!held) return;
        if (session)
          await session.send("Input.dispatchTouchEvent", {
            type: "touchEnd",
            touchPoints: [],
          });
        else await page.keyboard.up(held);
        held = "";
      };
      const begin = Date.now();
      try {
        while (Date.now() - begin < 40000) {
          const current = await state(),
            p = current.frame.players.find((v: any) => v.id === current.you)
              .position,
            trace = ((await canvas.getAttribute("data-residents")) ?? "").split(
              "|",
            ),
            panda = trace
              .find((entry) => entry.startsWith("团团:"))
              ?.split(":");
          if (!panda) continue;
          // Walk well inside talking range so the wandering panda cannot
          // leave it again before the chip is clicked.
          if (Math.hypot(Number(panda[1]) - p.x, Number(panda[2]) - p.z) < 2.4)
            break;
          const dx = Number(panda[1]) - p.x,
            dz = Number(panda[2]) - p.z;
          // The untouched follow camera looks along (-14, -17).
          const forward = -14 * dx - 17 * dz,
            right = 17 * dx - 14 * dz;
          const key =
            Math.abs(forward) > Math.abs(right)
              ? forward > 0
                ? "w"
                : "s"
              : right > 0
                ? "d"
                : "a";
          if (key !== held) {
            await release();
            if (session) {
              const target = page.getByRole("button", {
                name: buttons[key],
                exact: true,
              });
              await target.scrollIntoViewIfNeeded();
              const box = (await target.boundingBox())!;
              await session.send("Input.dispatchTouchEvent", {
                type: "touchStart",
                touchPoints: [
                  { x: box.x + box.width / 2, y: box.y + box.height / 2 },
                ],
              });
            } else await page.keyboard.down(key);
            held = key;
          }
          await page.waitForTimeout(150);
        }
      } finally {
        await release();
        await session?.detach();
      }
      await expect(button).toBeVisible();
      await click("和团团说说话");
      // The scripted greeting plays first; its 「再多聊聊」 opens deep chat.
      const greeting = page.getByRole("dialog", { name: "与团团对话" });
      await expect(greeting).toBeVisible();
      await page.keyboard.press("Space");
      await click("再多聊聊");
      const chat = page.getByRole("dialog", { name: "和团团聊天" });
      await expect(chat).toBeVisible();
      await chat.locator("input").fill("你还记得我吗？");
      await page.keyboard.press("Enter");
      await expect(chat.locator(".npc-chat-log")).toContainText(
        "又见面啦。",
      );
      await page.screenshot({
        path: `.local/physics-resident-chat-${mobile ? "touch" : "desktop"}.png`,
        fullPage: true,
      });
      await page.getByRole("button", { name: "结束聊天" }).click();
      await expect(chat).toHaveCount(0);
      expect(legacy).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

for (const mobile of [false, true])
  test(`fox companion follows into physics rooms and chats (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 1000 },
      ...(mobile ? { isMobile: true, hasTouch: true } : {}),
    });
    const auth = await context.request.post("/api/auth/development", {
      headers: { origin: "http://127.0.0.1:5207" },
      data: { name: `fox_${randomUUID().slice(0, 12)}` },
    });
    expect(auth.ok()).toBe(true);
    const page = await context.newPage(),
      errors: string[] = [],
      legacy: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (/\/api\/worlds(?:\/|\?|$)/.test(r.url())) legacy.push(r.url());
    });
    await page.route("**/api/intelligence/status", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          tutor: false,
          npc: true,
          speech: false,
          asr: false,
          model: "mock",
        }),
      });
    });
    await page.route("**/api/npc/chat", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: [
          'event: delta\ndata: {"text":"我一直"}\n\n',
          'event: delta\ndata: {"text":"跟着你呢。"}\n\n',
          'event: done\ndata: {"finish":"stop"}\n\n',
        ].join(""),
      });
    });
    const click = async (name: string) => {
      const b = page.getByRole("button", { name, exact: true });
      if (mobile) await b.tap();
      else await b.click();
    };
    const canvas = page.locator("canvas");
    const fox = async () =>
      ((await canvas.getAttribute("data-fox")) ?? "").split(",").map(Number);
    try {
      await page.goto("/meadow");
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      await expect
        .poll(async () => (await fox()).length)
        .toBe(3);
      const state = async () =>
        JSON.parse(
          (await page.getByTestId("physics-online-state").textContent())!,
        );
      const before = await state(),
        foxBefore = await fox();
      if (mobile) {
        const cdp = await context.newCDPSession(page),
          b = page.getByRole("button", { name: "向前", exact: true });
        await b.scrollIntoViewIfNeeded();
        const r = (await b.boundingBox())!;
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }],
        });
        await page.waitForTimeout(1800);
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
        await cdp.detach();
      } else {
        await page.keyboard.down("w");
        await page.waitForTimeout(1800);
        await page.keyboard.up("w");
      }
      await page.waitForTimeout(1200);
      const after = await state(),
        foxAfter = await fox();
      expect(
        Math.hypot(
          (after.frame.players[0] as { position: { x: number; z: number } })
            .position.x -
            before.frame.players[0].position.x,
          (after.frame.players[0] as { position: { x: number; z: number } })
            .position.z -
            before.frame.players[0].position.z,
        ),
      ).toBeGreaterThan(2);
      // The companion keeps up: its own trace moves with the player.
      expect(Math.abs(foxAfter[1] - foxBefore[1])).toBeGreaterThan(1);
      expect(Math.abs(foxAfter[0] - after.frame.players[0].position.x)).toBeLessThan(6);
      await click("小狐狸");
      const greeting = page.getByRole("dialog", { name: "与小狐狸对话" });
      await expect(greeting).toBeVisible();
      await page.keyboard.press("Space");
      await click("再多聊聊");
      const chat = page.getByRole("dialog", { name: "和小狐狸聊天" });
      await expect(chat).toBeVisible();
      await chat.locator("input").fill("你去哪儿了？");
      await page.keyboard.press("Enter");
      await expect(chat.locator(".npc-chat-log")).toContainText("跟着你呢");
      await page.screenshot({
        path: `.local/physics-fox-chat-${mobile ? "touch" : "desktop"}.png`,
        fullPage: true,
      });
      await page.getByRole("button", { name: "结束聊天" }).click();
      await expect(chat).toHaveCount(0);
      expect(legacy).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

for (const mobile of [false, true])
  test(`room weather preview drives visuals and the deep-chat env (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 1000 },
      ...(mobile ? { isMobile: true, hasTouch: true } : {}),
    });
    const auth = await context.request.post("/api/auth/development", {
      headers: { origin: "http://127.0.0.1:5207" },
      data: { name: `weather_${randomUUID().slice(0, 12)}` },
    });
    expect(auth.ok()).toBe(true);
    const page = await context.newPage(),
      errors: string[] = [],
      legacy: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (/\/api\/worlds(?:\/|\?|$)/.test(r.url())) legacy.push(r.url());
    });
    let seenEnv: Record<string, unknown> | null = null;
    await page.route("**/api/intelligence/status", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          tutor: false,
          npc: true,
          speech: false,
          asr: false,
          model: "mock",
        }),
      });
    });
    await page.route("**/api/npc/chat", async (route) => {
      seenEnv = route.request().postDataJSON();
      await route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: [
          'event: delta\ndata: {"text":"听，"}\n\n',
          'event: delta\ndata: {"text":"雨点也在说话。"}\n\n',
          'event: done\ndata: {"finish":"stop"}\n\n',
        ].join(""),
      });
    });
    const click = async (name: string) => {
      const b = page.getByRole("button", { name, exact: true });
      if (mobile) await b.tap();
      else await b.click();
    };
    try {
      await page.goto("/meadow");
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      await expect(page.locator("main")).toHaveAttribute("data-weather", "sun");
      await page.getByTestId("weather-preview").selectOption("thunder");
      await expect(page.locator("main")).toHaveAttribute(
        "data-weather",
        "thunder",
      );
      await click("小狐狸");
      const greeting = page.getByRole("dialog", { name: "与小狐狸对话" });
      await expect(greeting).toBeVisible();
      await page.keyboard.press("Space");
      await click("再多聊聊");
      const chat = page.getByRole("dialog", { name: "和小狐狸聊天" });
      await expect(chat).toBeVisible();
      await chat.locator("input").fill("外面在下雨吗？");
      await page.keyboard.press("Enter");
      await expect(chat.locator(".npc-chat-log")).toContainText("雨点也在说话");
      expect(seenEnv).not.toBeNull();
      expect((seenEnv as { env?: { weather?: string } }).env?.weather).toBe(
        "thunder",
      );
      expect((seenEnv as { env?: { season?: string } }).env?.season).toBe(
        undefined,
      );
      await page.screenshot({
        path: `.local/physics-weather-${mobile ? "touch" : "desktop"}.png`,
        fullPage: true,
      });
      await page.getByRole("button", { name: "结束聊天" }).click();
      expect(legacy).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

for (const mobile of [false, true])
  test(`room quick phrases reach every player as floating bubbles (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const hostContext = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 1000 },
      ...(mobile ? { isMobile: true, hasTouch: true } : {}),
    });
    const guestContext = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
    });
    for (const context of [hostContext, guestContext])
      expect(
        (
          await context.request.post("/api/auth/development", {
            headers: { origin: "http://127.0.0.1:5207" },
            data: {
              name: `phrase_${randomUUID().slice(0, 8)}`,
            },
          })
        ).ok(),
      ).toBe(true);
    const host = await hostContext.newPage(),
      guest = await guestContext.newPage(),
      errors: string[] = [];
    host.on("pageerror", (e) => errors.push(e.message));
    guest.on("pageerror", (e) => errors.push(e.message));
    const click = async (page: typeof host, name: string) => {
      const b = page.getByRole("button", { name, exact: true });
      if (mobile) await b.tap();
      else await b.click();
    };
    const document_text = async (page: typeof host) =>
      page.evaluate(() => document.body.innerText ?? "");
    try {
      await host.goto("/physics/online");
      await click(host, "创建物理世界");
      await expect(host.getByTestId("physics-online-status")).toContainText(
        "在线",
      );
      await host.getByText("分享与互动", { exact: true }).click();
      await host
        .getByRole("checkbox", { name: "开放参观", exact: true })
        .check();
      await guest.goto(
        await host.getByRole("textbox", { name: "参观链接" }).inputValue(),
      );
      for (const page of [host, guest])
        await expect(page.getByTestId("physics-online-status")).toHaveText(
          "在线 · 2 人",
        );
      await host.getByText("分享与互动", { exact: true }).click();
      await host.bringToFront();
      await click(host, "和朋友打招呼");
      const panel = host.getByRole("dialog", { name: /^和.+对话$/ });
      await expect(panel).toBeVisible();
      await click(host, "你好！");
      await expect(panel).toHaveCount(0);
      await expect
        .poll(async () =>
          host
            .locator(".bubble-chip.self")
            .allTextContents()
            .then((list) => list.join("|")),
        )
        .toContain("你好！");
      await expect
        .poll(async () =>
          guest
            .locator(".bubble-chip:not(.self)")
            .allTextContents()
            .then((list) => list.join("|")),
        )
        .toContain("你好！");
      // The per-connection cooldown surfaces as a room error message.
      await click(host, "和朋友打招呼");
      await click(host, "再见");
      await click(host, "和朋友打招呼");
      await click(host, "你好！");
      await expect
        .poll(async () => document_text(host))
        .toContain("慢慢说，再说一次");
      // The guest can answer in kind.
      await guest.getByRole("button", { name: "和朋友打招呼", exact: true }).click();
      await guest.getByRole("button", { name: "一起玩吧", exact: true }).click();
      await expect
        .poll(async () =>
          host
            .locator(".bubble-chip:not(.self)")
            .allTextContents()
            .then((list) => list.join("|")),
        )
        .toContain("一起玩吧");
      await host.screenshot({
        path: `.local/physics-phrase-${mobile ? "touch" : "desktop"}.png`,
        fullPage: true,
      });
      expect(errors).toEqual([]);
    } finally {
      await hostContext.close();
      await guestContext.close();
    }
  });

for (const mobile of [false, true])
  test(`wolf redemption moves 风哨 into the island roster (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const { readFileSync } = await import("node:fs"),
      { parseEnv } = await import("node:util"),
      { default: pg } = await import("pg");
    const databaseUrl =
      process.env.TEST_DATABASE_URL ??
      parseEnv(readFileSync(".env", "utf8")).TEST_DATABASE_URL;
    if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
      throw Error("isolated test database required");
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 1000 },
      ...(mobile ? { isMobile: true, hasTouch: true } : {}),
    });
    const auth = await context.request.post("/api/auth/development", {
      headers: { origin: "http://127.0.0.1:5207" },
      data: { name: `wolf_${randomUUID().slice(0, 12)}` },
    });
    expect(auth.ok()).toBe(true);
    const user = await auth.json(),
      page = await context.newPage(),
      errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
      await pool.query(
        "INSERT INTO growth_journals(user_id, stars) VALUES($1, 20) ON CONFLICT (user_id) DO UPDATE SET stars=20",
        [user.id],
      );
      await page.goto("/island");
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      const canvas = page.locator("canvas");
      await expect
        .poll(async () => (await canvas.getAttribute("data-residents")) ?? "")
        .toContain("团团");
      await expect
        .poll(async () => (await canvas.getAttribute("data-residents")) ?? "")
        .not.toContain("风哨");
      const click = async (name: string) => {
        const b = page.getByRole("button", { name, exact: true });
        if (mobile) await b.tap();
        else await b.click();
      };
      await click("我的背包");
      const pack = page.getByRole("dialog", { name: "我的背包" });
      await pack.getByRole("button", { name: "兑换", exact: true }).click();
      await page
        .getByRole("button", { name: "兑换风哨（小狼） · 8★", exact: true })
        .click();
      await expect(pack).toContainText("风哨已经搬来");
      await click("关闭背包");
      await expect
        .poll(async () => (await canvas.getAttribute("data-residents")) ?? "", {
          timeout: 10000,
        })
        .toContain("风哨");
      await page.screenshot({
        path: `.local/physics-wolf-${mobile ? "touch" : "desktop"}.png`,
        fullPage: true,
      });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
      await pool.end();
    }
  });

for (const mobile of [false, true])
  test(`standalone reading and studio keep account drafts and return to the same home (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 1000 },
      ...(mobile ? { isMobile: true, hasTouch: true } : {}),
    });
    const page = await context.newPage(),
      legacy: string[] = [],
      errors: string[] = [];
    page.on("request", (r) => {
      if (/\/api\/worlds(?:\/|\?|$)/.test(r.url())) legacy.push(r.url());
    });
    page.on("pageerror", (e) => errors.push(e.message));
    const click = async (name: string) => {
      const b = page.getByRole("button", { name, exact: true });
      if (mobile) await b.tap();
      else await b.click();
    };
    const auth = async () => {
      expect(
        (
          await context.request.post("/api/auth/development", {
            headers: { origin: "http://127.0.0.1:5207" },
            data: { name: `activity_${randomUUID().slice(0, 8)}` },
          })
        ).ok(),
      ).toBe(true);
    };
    try {
      await auth();
      await page.goto("/library");
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      const world = new URL(page.url()).searchParams.get("world")!;
      await click("共读书架");
      await expect(
        page.getByRole("heading", { name: "共读书架", exact: true }),
      ).toBeVisible();
      await expect(page.locator("canvas")).toHaveCount(0);
      await expect(page).toHaveURL(
        new RegExp(`/books\\?world=${world}&scene=library$`),
      );
      await page.locator(".book-card").first().click();
      const bookUrl = page.url();
      const draft = `新家园共读 ${randomUUID()}`;
      await page.locator(".note-editor").fill(draft);
      const title = await page.locator(".reader-title").textContent();
      await page.keyboard.press("ArrowRight");
      await expect(page.locator(".reader-title")).toHaveText(title!);
      await page.reload();
      await expect(page.locator(".note-editor")).toHaveValue(draft);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      if (mobile) {
        expect(
          (await page.locator(".reader-title").boundingBox())!.width,
        ).toBeGreaterThan(180);
        expect(
          (await page.locator(".left-page").boundingBox())!.width,
        ).toBeGreaterThan(300);
        await page
          .locator(".reader-body")
          .evaluate((el) => el.scrollTo({ top: 0 }));
      }
      await page.screenshot({
        path: `.local/physics-reading-${mobile ? "touch" : "desktop"}.png`,
        animations: "disabled",
      });
      await page.route("**/api/books/*/notes*", async (route) => {
        if (route.request().method() === "POST")
          await route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({ error: { message: "测试：暂时离线" } }),
          });
        else await route.continue();
      });
      await click("贴进书页");
      await expect(
        page.getByRole("status").filter({ hasText: "笔记尚未保存" }),
      ).toBeVisible();
      await page.reload();
      await expect(page.locator(".note-editor")).toHaveValue(draft);
      await page.unroute("**/api/books/*/notes*");
      await click("贴进书页");
      const note = page.locator(".note-list > li").filter({ hasText: draft });
      await expect(note).toBeVisible();
      await expect(page.locator(".note-editor")).toHaveValue("");
      await note.getByRole("button", { name: "删除笔记" }).click();
      await expect(note).toHaveCount(0);
      await page.getByRole("link", { name: "书架", exact: true }).click();
      await page.getByRole("link", { name: "回书屋", exact: true }).click();
      await expect(page).toHaveURL(
        `http://127.0.0.1:5207/library?world=${world}`,
      );
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      const taskId = `test_${randomUUID()}`;
      let started = false,
        complete = false,
        different = false,
        starts = 0,
        polls = 0;
      const output = "https://studio.test/fox.svg";
      await page.route(output, (route) =>
        route.fulfill({
          contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#f1d7a2"/><circle cx="160" cy="100" r="45" fill="#dc8339"/></svg>',
        }),
      );
      const task = () => ({
        taskId,
        status: complete ? "succeeded" : "running",
        outputs: complete ? [output] : [],
        error: null,
      });
      await page.route("**/api/studio/**", async (route) => {
        const request = route.request(),
          path = new URL(request.url()).pathname;
        let body: unknown;
        if (path.endsWith("/status"))
          body = {
            configured: true,
            imageModel: "test",
            videoModel: "test",
            voiceover: false,
          };
        else if (path.endsWith("/tasks") && request.method() === "POST") {
          starts++;
          started = true;
          body = task();
        } else if (path.endsWith("/tasks"))
          body = {
            tasks:
              started && !different
                ? [
                    {
                      kind: "image",
                      prompt: "狐狸提着灯笼",
                      task: task(),
                      createdAt: new Date().toISOString(),
                    },
                  ]
                : [],
          };
        else {
          polls++;
          body = task();
        }
        await route.fulfill({
          status: request.method() === "POST" ? 201 : 200,
          contentType: "application/json",
          body: JSON.stringify(body),
        });
      });
      await click("AI 工坊");
      await expect(
        page.getByRole("heading", { name: "AI 工坊", exact: true }),
      ).toBeVisible();
      await expect(page.locator("canvas")).toHaveCount(0);
      await page.locator(".studio-prompt").fill("狐狸提着灯笼");
      await page.reload();
      await expect(page.locator(".studio-prompt")).toHaveValue("狐狸提着灯笼");
      await click("开始生成");
      await expect.poll(() => starts).toBe(1);
      await expect.poll(() => polls).toBeGreaterThan(0);
      await page.reload();
      await expect(
        page.getByRole("button", { name: "工坊赶工中…", exact: true }),
      ).toBeDisabled();
      complete = true;
      await expect(page.locator(".studio-history .studio-card")).toHaveCount(
        1,
        { timeout: 10000 },
      );
      expect(starts).toBe(1);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: `.local/physics-activities-${mobile ? "touch" : "desktop"}.png`,
        animations: "disabled",
      });
      await page.getByRole("link", { name: "返回家园", exact: true }).click();
      await expect(page).toHaveURL(
        `http://127.0.0.1:5207/library?world=${world}`,
      );
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      await page.goto(bookUrl);
      await page.locator(".note-editor").fill("只属于原账号的草稿");
      await auth();
      different = true;
      await page.goto("/studio");
      await expect(page.locator(".studio-prompt")).toHaveValue("");
      await expect(page.locator(".studio-card")).toHaveCount(0);
      await page.goto(new URL(bookUrl).pathname);
      await expect(page.locator(".note-editor")).toHaveValue("");
      await expect(page.locator("canvas")).toHaveCount(0);
      await page.goto(bookUrl);
      await expect(page.getByRole("alert")).toBeVisible();
      await expect(page.locator(".note-editor")).toHaveCount(0);
      expect(legacy).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

for (const mobile of [false, true])
  test(`published places use physical account visits and preserve home return (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const { readFileSync } = await import("node:fs"),
      { parseEnv } = await import("node:util"),
      { default: pg } = await import("pg");
    const databaseUrl =
      process.env.TEST_DATABASE_URL ??
      parseEnv(readFileSync(".env", "utf8")).TEST_DATABASE_URL;
    if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
      throw Error("isolated test database required");
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 1000 },
      ...(mobile ? { hasTouch: true, isMobile: true } : {}),
    });
    const auth = await context.request.post("/api/auth/development", {
      headers: { origin: "http://127.0.0.1:5207" },
      data: { name: `place_${randomUUID().slice(0, 12)}` },
    });
    expect(auth.ok()).toBe(true);
    const user = await auth.json(),
      id = `quiet-${randomUUID().slice(0, 8)}`,
      audioId = randomUUID();
    const definition = {
      id,
      name: "风铃小天地",
      tagline: "走到树下，听一阵风",
      eyebrow: "A QUIET CORNER",
      accent: "#6f8d63",
      ground: { shape: mobile ? "square" : "disc", size: 40, color: "#a8b58c" },
      sky: { day: "#c5d5bb", night: "#172d39", stars: 300 },
      ambience: { assetId: audioId, volume: 0.2 },
      props: [
        { kind: "bench", x: -3, z: -1 },
        { kind: "tree", x: -7, z: -6 },
        { kind: "tree", x: 8, z: -9 },
        { kind: "rock", x: 7, z: 2 },
        { kind: "pond", x: 1, z: -10 },
        { kind: "lamp", x: -8, z: 5 },
        { kind: "flower", x: -5, z: 4 },
      ],
    };
    const page = await context.newPage(),
      errors: string[] = [],
      legacy: string[] = [];
    await page.addInitScript(() => {
      const w = window as typeof window & { __placeAudio: AudioContext[] };
      w.__placeAudio = [];
      const Base = window.AudioContext;
      window.AudioContext = class extends Base {
        constructor(options?: AudioContextOptions) {
          super(options);
          w.__placeAudio.push(this);
        }
      };
    });
    const wav = Buffer.alloc(44 + 1600);
    wav.write("RIFF", 0);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24);
    wav.writeUInt32LE(16000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(1600, 40);
    await page.route(`**/api/content/asset/${audioId}`, (r) =>
      r.fulfill({ contentType: "audio/wav", body: wav }),
    );
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (/\/api\/worlds(?:\/|\?|$)/.test(r.url())) legacy.push(r.url());
    });
    try {
      await pool.query(
        "INSERT INTO content_items(id,kind,status,latest_version,definition) VALUES($1,'place','published',1,$2)",
        [id, definition],
      );
      await pool.query(
        "INSERT INTO content_versions(item_id,version,definition) VALUES($1,1,$2)",
        [id, definition],
      );
      await pool.query(
        "INSERT INTO island_installs(user_id,item_id,version) VALUES($1,$2,1)",
        [user.id, id],
      );
      await page.goto("/garden");
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      const home = await context.request.post("/api/physics/home", {
        headers: { origin: "http://127.0.0.1:5207" },
        data: {},
      });
      expect(home.ok()).toBe(true);
      const world = (await home.json()).id;
      await page.getByText("我的小天地", { exact: true }).click();
      await page
        .getByRole("button", { name: "风铃小天地", exact: true })
        .click();
      await expect(page).toHaveURL(
        new RegExp(`/place/${id}\\?world=${world}&scene=garden$`),
      );
      await expect(
        page.getByRole("heading", { name: "风铃小天地" }),
      ).toBeVisible();
      const canvas = page.locator("canvas"),
        position = async () =>
          JSON.parse((await canvas.getAttribute("data-position"))!);
      await expect(canvas).toHaveAttribute("data-grounded", "true");
      expect(
        Number(await canvas.getAttribute("data-physics-colliders")),
      ).toBeGreaterThan(12);
      const start = await position();
      if (mobile) {
        const cdp = await context.newCDPSession(page),
          b = page.getByRole("button", { name: "向前", exact: true });
        await b.scrollIntoViewIfNeeded();
        const rect = (await b.boundingBox())!;
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [
            { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 },
          ],
        });
        await expect
          .poll(async () =>
            Math.hypot(
              (await position()).x - start.x,
              (await position()).z - start.z,
            ),
          )
          .toBeGreaterThan(1);
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchCancel",
          touchPoints: [],
        });
        const stopped = await position();
        await page.waitForTimeout(350);
        expect(
          Math.hypot(
            (await position()).x - stopped.x,
            (await position()).z - stopped.z,
          ),
        ).toBeLessThan(0.2);
      } else {
        await page.keyboard.down("w");
        await expect
          .poll(async () => (await position()).z)
          .toBeLessThan(start.z - 1);
        await page.keyboard.up("w");
        await page.keyboard.press("Space");
        await expect
          .poll(async () => (await position()).y, { intervals: [20] })
          .toBeGreaterThan(1.1);
      }
      await page.getByRole("button", { name: "回到入口", exact: true }).click();
      await expect.poll(async () => (await position()).z).toBeCloseTo(10, 1);
      await page.getByRole("button", { name: "看看夜晚", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "看看白天", exact: true }),
      ).toBeVisible();
      await page
        .getByRole("button", { name: "听听环境声", exact: true })
        .click();
      await expect(
        page.getByRole("button", { name: "关闭环境声", exact: true }),
      ).toBeEnabled();
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (
                window as typeof window & { __placeAudio: AudioContext[] }
              ).__placeAudio.at(-1)?.state,
          ),
        )
        .toBe("running");
      await page
        .getByRole("button", { name: "关闭环境声", exact: true })
        .click();
      await page
        .getByRole("button", { name: "听听环境声", exact: true })
        .click();
      await expect(
        page.getByRole("button", { name: "关闭环境声", exact: true }),
      ).toBeEnabled();
      await page.screenshot({
        path: `.local/physics-place-${mobile ? "touch" : "desktop"}.png`,
        fullPage: true,
      });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.getByRole("link", { name: "返回家园", exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/garden\\?world=${world}$`));
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      expect(
        await page.evaluate(() =>
          (
            window as typeof window & { __placeAudio: AudioContext[] }
          ).__placeAudio.every((ctx) => ctx.state === "closed"),
        ),
      ).toBe(true);
      await page.goBack();
      await expect(
        page.getByRole("heading", { name: "风铃小天地" }),
      ).toBeVisible();
      await pool.query(
        "DELETE FROM island_installs WHERE user_id=$1 AND item_id=$2",
        [user.id, id],
      );
      await page.reload();
      await expect(page.getByRole("alert")).toContainText("尚未安装");
      await expect(canvas).toHaveCount(0);
      const outsider = await context.request.post("/api/auth/development", {
        headers: { origin: "http://127.0.0.1:5207" },
        data: { name: `place_other_${randomUUID().slice(0, 10)}` },
      });
      expect(outsider.ok()).toBe(true);
      await page.reload();
      await expect(page.getByRole("alert")).toBeVisible();
      await expect(canvas).toHaveCount(0);
      expect(legacy).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
      await pool.query("DELETE FROM island_installs WHERE item_id=$1", [id]);
      await pool.query("DELETE FROM content_versions WHERE item_id=$1", [id]);
      await pool.query("DELETE FROM content_items WHERE id=$1", [id]);
      await pool.end();
    }
  });

for (const mobile of [false, true])
  test(`published place forage collects on foot into account receipts (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const { readFileSync } = await import("node:fs"),
      { parseEnv } = await import("node:util"),
      { default: pg } = await import("pg");
    const databaseUrl =
      process.env.TEST_DATABASE_URL ??
      parseEnv(readFileSync(".env", "utf8")).TEST_DATABASE_URL;
    if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
      throw Error("isolated test database required");
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 1000 },
      ...(mobile ? { hasTouch: true, isMobile: true } : {}),
    });
    const auth = await context.request.post("/api/auth/development", {
      headers: { origin: "http://127.0.0.1:5207" },
      data: { name: `find_place_${randomUUID().slice(0, 12)}` },
    });
    expect(auth.ok()).toBe(true);
    const user = await auth.json(),
      id = `field-${randomUUID().slice(0, 8)}`;
    const definition = {
      id,
      name: "拾取小天地",
      tagline: "走到空地上捡点小物件",
      eyebrow: "A FIELD DAY",
      accent: "#778855",
      ground: { shape: "disc", size: 44, color: "#a8b58c" },
      sky: { day: "#c5d5bb", night: "#172d39", stars: 300 },
      props: [],
    };
    const page = await context.newPage(),
      errors: string[] = [],
      legacy: string[] = [];
    await page.addInitScript(() => {
      const w = window as typeof window & { __placeAudio: AudioContext[] };
      w.__placeAudio = [];
      const Base = window.AudioContext;
      window.AudioContext = class extends Base {
        constructor(options?: AudioContextOptions) {
          super(options);
          w.__placeAudio.push(this);
        }
      };
    });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (/\/api\/worlds(?:\/|\?|$)/.test(r.url())) legacy.push(r.url());
    });
    try {
      for (const [sql, args] of [
        [
          "INSERT INTO content_items(id,kind,status,latest_version,definition) VALUES($1,'place','published',1,$2)",
          [id, definition],
        ],
        [
          "INSERT INTO content_versions(item_id,version,definition) VALUES($1,1,$2)",
          [id, definition],
        ],
        [
          "INSERT INTO island_installs(user_id,item_id,version) VALUES($1,$2,1)",
          [user.id, id],
        ],
      ] as [string, unknown[]][])
        await pool.query(sql, args);
      const home = await context.request.post("/api/physics/home", {
        headers: { origin: "http://127.0.0.1:5207" },
        data: {},
      });
      expect(home.ok()).toBe(true);
      const world = (await home.json()).id;
      // The activity session requires an opened scene of the visitor's own
      // world, so open the garden first like the in-product entry does.
      await page.goto(`/garden?world=${world}`);
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      await page.goto(`/place/${id}?world=${world}&scene=garden`);
      await expect(
        page.getByRole("heading", { name: "拾取小天地" }),
      ).toBeVisible();
      const canvas = page.locator("canvas"),
        position = async () =>
          JSON.parse((await canvas.getAttribute("data-position"))!);
      await expect(canvas).toHaveAttribute("data-grounded", "true");
      const offers = async () =>
        (
          await context.request.get(
            `/api/physics/activities/places/${id}/forage?accountId=${user.id}`,
          )
        ).json();
      const available = await offers();
      expect(available.spots.length).toBeGreaterThan(0);
      const target = available.spots.sort(
        (a: any, b: any) =>
          Math.hypot(a.position.x, a.position.z - 11) -
          Math.hypot(b.position.x, b.position.z - 11),
      )[0];
      await page
        .getByRole("button", { name: "拾取提示音", exact: true })
        .click();
      await expect(
        page.getByRole("button", { name: "关闭拾取提示音", exact: true }),
      ).toBeEnabled();
      const session = mobile ? await context.newCDPSession(page) : null;
      if (!mobile)
        // Move focus off the sound button so WASD reaches the page; a corner
        // click cannot hit a forage spot.
        await canvas.click({ position: { x: 12, y: 12 } });
      const buttons: Record<string, string> = {
        w: "向前",
        s: "向后",
        a: "向左",
        d: "向右",
      };
      let held = "";
      const release = async () => {
        if (!held) return;
        if (session)
          await session.send("Input.dispatchTouchEvent", {
            type: "touchEnd",
            touchPoints: [],
          });
        else await page.keyboard.up(held);
        held = "";
      };
      const begin = Date.now();
      try {
        while (Date.now() - begin < 30000) {
          const p = await position(),
            dx = target.position.x - p.x,
            dz = target.position.z - p.z;
          if (Math.hypot(dx, dz) < 0.65) break;
          // The follow camera keeps its initial (10, 16) offset; project the
          // target into that fixed frame.
          const forward = -10 * dx - 16 * dz,
            right = 16 * dx - 10 * dz;
          const key =
            Math.abs(forward) > Math.abs(right)
              ? forward > 0
                ? "w"
                : "s"
              : right > 0
                ? "d"
                : "a";
          if (key !== held) {
            await release();
            if (session) {
              const button = page.getByRole("button", {
                name: buttons[key],
                exact: true,
              });
              await button.scrollIntoViewIfNeeded();
              const box = (await button.boundingBox())!;
              await session.send("Input.dispatchTouchEvent", {
                type: "touchStart",
                touchPoints: [
                  { x: box.x + box.width / 2, y: box.y + box.height / 2 },
                ],
              });
            } else await page.keyboard.down(key);
            held = key;
          }
          await page.waitForTimeout(120);
        }
      } finally {
        await release();
        await session?.detach();
      }
      const inventory = async () =>
        (
          await context.request.get(`/api/inventory?accountId=${user.id}`)
        ).json();
      await expect
        .poll(async () => (await inventory()).collected[target.kind] ?? 0, {
          timeout: 8000,
        })
        .toBeGreaterThan(0);
      await expect(page.getByTestId("forage-message")).toContainText(
        "已放入背包",
      );
      const after = await offers(),
        cooled = after.spots.find((s: any) => s.id === target.id);
      expect(cooled.readyAt).toBeGreaterThan(Date.now() + 150000);
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (
                window as typeof window & { __placeAudio: AudioContext[] }
              ).__placeAudio.at(-1)?.state,
          ),
        )
        .toBe("running");
      const cards = await context.request.get(
        `/api/physics/activities/places/${id}/cards?accountId=${user.id}`,
      );
      expect(cards.ok()).toBe(true);
      expect(
        (await cards.json()).cards.some(
          (c: any) => c.subject === `forage:${target.kind}`,
        ),
      ).toBe(true);
      await page.reload();
      await expect(canvas).toHaveAttribute("data-grounded", "true");
      expect(
        (await offers()).spots.find((s: any) => s.id === target.id).readyAt,
      ).toBe(cooled.readyAt);
      await page.screenshot({
        path: `.local/physics-place-forage-${mobile ? "touch" : "desktop"}.png`,
        fullPage: true,
      });
      expect(legacy).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
      await pool.query("DELETE FROM island_installs WHERE item_id=$1", [id]);
      await pool.query("DELETE FROM content_versions WHERE item_id=$1", [id]);
      await pool.query("DELETE FROM content_items WHERE id=$1", [id]);
      await pool.end();
    }
  });

for (const mobile of [false, true])
  test(`account backpack records trusted play, recovers purchases and isolates offline tabs (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 1000 },
      ...(mobile ? { hasTouch: true, isMobile: true } : {}),
    });
    const name = `pack_${randomUUID().slice(0, 12)}`;
    const login = async (n: string) => {
      const response = await context.request.post("/api/auth/development", {
        headers: { origin: "http://127.0.0.1:5207" },
        data: { name: n },
      });
      expect(response.ok()).toBe(true);
      return response.json();
    };
    const user = await login(name),
      page = await context.newPage(),
      errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const click = async (label: string) => {
      const target = page.getByRole("button", { name: label, exact: true });
      if (mobile) await target.tap();
      else await target.click();
    };
    const inventory = async () => {
      const response = await context.request.get(
        `/api/inventory?accountId=${user.id}`,
      );
      expect(response.ok()).toBe(true);
      return response.json();
    };
    const state = async () =>
      JSON.parse(
        (await page.getByTestId("physics-online-state").textContent())!,
      );
    try {
      await page.goto("/island");
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      await page.locator("canvas").click();
      await page.keyboard.down("w");
      await expect
        .poll(async () => (await inventory()).done["first-steps"])
        .toBe(true);
      await page.keyboard.up("w");
      await click("我的背包");
      let dialog = page.getByRole("dialog", { name: "我的背包" });
      await expect(dialog.locator(".backpack-balance")).toContainText("星星 1");
      await context.route("**/api/inventory?accountId=*", (route) =>
        route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "OFFLINE", message: "背包读取暂时离线" },
          }),
        }),
      );
      await click("同步背包");
      await expect(dialog.getByRole("alert")).toContainText("暂时离线");
      await expect(dialog.locator(".backpack-sync")).toContainText(
        "同步未完成",
      );
      await context.unroute("**/api/inventory?accountId=*");
      await click("同步背包");
      await expect(dialog.getByRole("alert")).toHaveCount(0);
      await page.waitForTimeout(200);
      const before = (await state()).frame.players[0].position;
      await page.keyboard.down("w");
      await page.waitForTimeout(300);
      await page.keyboard.up("w");
      const after = (await state()).frame.players[0].position;
      expect(Math.hypot(before.x - after.x, before.z - after.z)).toBeLessThan(
        0.1,
      );
      await click("关闭背包");
      const world =
        (await state()).worldId ??
        (
          await (
            await context.request.post("/api/physics/home", {
              headers: { origin: "http://127.0.0.1:5207" },
              data: {},
            })
          ).json()
        ).id;
      for (const scene of ["garden", "library"]) {
        await page.goto(`/${scene}?world=${world}`);
        await expect(page.getByTestId("physics-online-status")).toHaveText(
          "在线 · 1 人",
        );
      }
      await expect
        .poll(async () => (await inventory()).done.wanderer)
        .toBe(true);
      await click("我的背包");
      await expect(dialog.locator(".backpack-balance")).toContainText("星星 3");
      await click("兑换");
      let lost = false;
      const purchaseKeys: string[] = [];
      await context.route("**/api/inventory/act", async (route) => {
        const body = route.request().postDataJSON();
        if (body.action.op === "buy") {
          purchaseKeys.push(body.idempotencyKey);
          if (!lost) {
            lost = true;
            const response = await route.fetch();
            expect(response.ok()).toBe(true);
            await route.fulfill({
              status: 503,
              contentType: "application/json",
              body: JSON.stringify({
                error: { code: "TEMPORARY", message: "结果尚未确认，请重试" },
              }),
            });
            return;
          }
        }
        await route.continue();
      });
      await click("兑换星星冠 · 3★");
      await expect(dialog.getByRole("alert")).toContainText("结果尚未确认");
      expect((await inventory()).owned["hat-starcrown"]).toBe(true);
      await page.reload();
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      await click("我的背包");
      await click("兑换");
      await expect(
        dialog.getByRole("button", { name: "已拥有星星冠" }),
      ).toBeDisabled();
      await expect(dialog.locator(".backpack-balance")).toContainText("星星 0");
      expect(new Set(purchaseKeys).size).toBe(1);
      expect(purchaseKeys.length).toBeGreaterThanOrEqual(2);
      await click("去我的形象穿戴");
      await click("星星冠");
      await click("保存形象");
      await expect(
        page.getByRole("dialog", { name: "我的形象" }).getByRole("status"),
      ).toContainText("已保存");
      await click("关闭装扮");
      expect(
        (await (await context.request.get("/api/physics/avatar")).json()).avatar
          .hat,
      ).toBe("starcrown");
      await context.unroute("**/api/inventory/act");
      // Two tabs append distinct offline records into the same account outbox.
      await context.route("**/api/inventory/act", (route) =>
        route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "OFFLINE", message: "离线测试" },
          }),
        }),
      );
      const a = await context.newPage(),
        b = await context.newPage();
      for (const p of [a, b]) {
        p.on("pageerror", (e) => errors.push(e.message));
        await p.goto(`/books/qianziwen?world=${world}&scene=library`);
        await expect(p.locator(".reader-title")).toBeVisible();
        await p.getByRole("button", { name: "下一页", exact: true }).click();
      }
      const prefix = `island-account-action-v2:${user.id}:`;
      const pending = async () =>
        page.evaluate(
          (prefix) =>
            Object.keys(localStorage).filter((k) => k.startsWith(prefix))
              .length,
          prefix,
        );
      await expect.poll(pending).toBeGreaterThanOrEqual(4);
      const requestsBefore = await page.evaluate(
        (prefix) =>
          Object.keys(localStorage)
            .filter((k) => k.startsWith(prefix))
            .map((k) => JSON.parse(localStorage.getItem(k)!).request),
        prefix,
      );
      await a.close();
      await b.close();
      const outsider = await login(`pack_other_${randomUUID().slice(0, 8)}`);
      await context.unroute("**/api/inventory/act");
      await page.goto("/island");
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      await click("我的背包");
      await expect(dialog.locator(".backpack-balance")).toContainText("星星 0");
      const theirs = await (
        await context.request.get(`/api/inventory?accountId=${outsider.id}`)
      ).json();
      expect(theirs.owned).toEqual({});
      expect(theirs.counts["book.page_read:qianziwen"]).toBeUndefined();
      expect(await pending()).toBeGreaterThanOrEqual(4);
      const denied = await context.request.post("/api/inventory/act", {
        headers: { origin: "http://127.0.0.1:5207" },
        data: requestsBefore[0],
      });
      expect(denied.status()).toBe(409);
      await login(name);
      await page.goto(`/library?world=${world}`);
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      await expect.poll(pending).toBe(0);
      expect((await inventory()).counts["book.page_read:qianziwen"]).toBe(2);
      await click("我的背包");
      await expect(dialog.locator(".backpack-balance")).toContainText("星星 1");
      await page.screenshot({
        path: `.local/physics-backpack-${mobile ? "touch" : "desktop"}.png`,
        fullPage: true,
      });
      expect(await dialog.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(
        true,
      );
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

for (const mobile of [false, true])
  test(`physical forage walks into account inventory and opens field cards (${mobile ? "touch" : "desktop"})`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:5207",
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 1000 },
      ...(mobile ? { isMobile: true, hasTouch: true } : {}),
    });
    const user = await (
      await context.request.post("/api/auth/development", {
        headers: { origin: "http://127.0.0.1:5207" },
        data: { name: `find_${randomUUID().slice(0, 12)}` },
      })
    ).json();
    const page = await context.newPage(),
      errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const click = async (name: string) => {
      const b = page.getByRole("button", { name, exact: true });
      if (mobile) await b.tap();
      else await b.click();
    };
    const state = async () =>
      JSON.parse(
        (await page.getByTestId("physics-online-state").textContent())!,
      );
    const inventory = async () =>
      (await context.request.get(`/api/inventory?accountId=${user.id}`)).json();
    try {
      await page.goto("/meadow");
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      const initial = await state(),
        path = `/api/physics/scenes/${initial.scene.id}/forage`;
      const offers = async () =>
        (
          await context.request.get(
            `${path}?${new URLSearchParams({ accountId: user.id, connectionId: (await state()).you })}`,
          )
        ).json();
      const available = await offers(),
        spawn = initial.scene.spawn;
      expect(available.spots.length).toBeGreaterThan(0);
      const target = available.spots.sort(
        (a: any, b: any) =>
          Math.hypot(a.position.x - spawn.x, a.position.z - spawn.z) -
          Math.hypot(b.position.x - spawn.x, b.position.z - spawn.z),
      )[0];
      let lost = false;
      await context.route(`**${path}`, async (route) => {
        if (route.request().method() === "POST" && !lost) {
          const response = await route.fetch();
          expect(response.ok()).toBe(true);
          lost = true;
          await route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({
              error: { code: "LOST_ACK", message: "拾取结果尚未确认" },
            }),
          });
        } else await route.continue();
      });
      const session = mobile ? await context.newCDPSession(page) : null;
      let held = "";
      const buttons: Record<string, string> = {
        w: "向前",
        s: "向后",
        a: "向左",
        d: "向右",
      };
      const release = async () => {
        if (!held) return;
        if (session)
          await session.send("Input.dispatchTouchEvent", {
            type: "touchEnd",
            touchPoints: [],
          });
        else await page.keyboard.up(held);
        held = "";
      };
      const begin = Date.now();
      try {
        while (Date.now() - begin < 30000) {
          const current = await state(),
            p = current.frame.players.find(
              (v: any) => v.id === current.you,
            ).position;
          const dx = target.position.x - p.x,
            dz = target.position.z - p.z;
          if (Math.hypot(dx, dz) < 0.65) break;
          // The untouched follow camera looks along (-14, -17); project the target into its movement axes.
          const forward = -14 * dx - 17 * dz,
            right = 17 * dx - 14 * dz;
          const key =
            Math.abs(forward) > Math.abs(right)
              ? forward > 0
                ? "w"
                : "s"
              : right > 0
                ? "d"
                : "a";
          if (key !== held) {
            await release();
            if (session) {
              const button = page.getByRole("button", {
                name: buttons[key],
                exact: true,
              });
              await button.scrollIntoViewIfNeeded();
              const box = (await button.boundingBox())!;
              await session.send("Input.dispatchTouchEvent", {
                type: "touchStart",
                touchPoints: [
                  { x: box.x + box.width / 2, y: box.y + box.height / 2 },
                ],
              });
            } else await page.keyboard.down(key);
            held = key;
          }
          await page.waitForTimeout(120);
        }
      } finally {
        await release();
        await session?.detach();
      }
      await expect
        .poll(async () => (await inventory()).collected[target.kind] ?? 0, {
          timeout: 8000,
        })
        .toBeGreaterThan(0);
      expect(lost).toBe(true);
      await expect(page.getByTestId("forage-message")).toContainText("已恢复");
      const after = await inventory(),
        next = (await offers()).spots.find((s: any) => s.id === target.id);
      expect(next.readyAt).toBeGreaterThan(Date.now() + 150000);
      await page.reload();
      await expect(page.getByTestId("physics-online-status")).toHaveText(
        "在线 · 1 人",
      );
      expect((await inventory()).collected).toEqual(after.collected);
      expect(
        (await offers()).spots.find((s: any) => s.id === target.id).readyAt,
      ).toBe(next.readyAt);
      await click("我的背包");
      await click("收集");
      const pack = page.getByRole("dialog", { name: "我的背包" });
      await expect(pack.locator(".backpack-collection article")).toHaveCount(8);
      await click("查看贝壳图鉴");
      const card = page.getByRole("dialog", { name: "小小图鉴" });
      await expect(
        card.getByRole("heading", { name: "贝壳", exact: true }),
      ).toBeVisible();
      await expect(
        card.getByRole("button", { name: "读给我听" }),
      ).toBeVisible();
      const before = (await state()).frame.players[0].position;
      await page.keyboard.down("w");
      await page.waitForTimeout(300);
      await page.keyboard.up("w");
      const stopped = (await state()).frame.players[0].position;
      expect(
        Math.hypot(stopped.x - before.x, stopped.z - before.z),
      ).toBeLessThan(0.1);
      expect(
        await card.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      await page.screenshot({
        path: `.local/physics-forage-card-${mobile ? "touch" : "desktop"}.png`,
        fullPage: true,
      });
      await click("关闭图鉴");
      await expect(card).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

test('a second accepted phrase replaces the first bubble promptly', async ({ browser }) => {
  const owner = await browser.newContext({baseURL:'http://127.0.0.1:5207'});
  const visitor = await browser.newContext({baseURL:'http://127.0.0.1:5207'});
  try {
    for (const context of [owner,visitor]) {
      expect((await context.request.post('/api/auth/development',{
        headers:{origin:'http://127.0.0.1:5207'},data:{name:'review_'+randomUUID().slice(0,10)}
      })).ok()).toBe(true);
    }
    const page = await owner.newPage(), guest = await visitor.newPage();
    const sent: any[] = [];
    page.on('websocket', socket => socket.on('framereceived', event => {
      try { const message = JSON.parse(String(event.payload)); if(message.type === 'bubble') sent.push(message); } catch {}
    }));
    await page.goto('/physics/online');
    await page.getByRole('button',{name:'创建物理世界',exact:true}).click();
    await expect(page.getByTestId('physics-online-status')).toContainText('在线');
    await page.getByText('分享与互动',{exact:true}).click();
    await page.getByRole('checkbox',{name:'开放参观',exact:true}).check();
    await guest.goto(await page.getByRole('textbox',{name:'参观链接'}).inputValue());
    await expect(page.getByTestId('physics-online-status')).toHaveText('在线 · 2 人');
    await page.getByText('分享与互动',{exact:true}).click();
    await page.bringToFront();
    const say = async (name: string) => {
      await page.getByRole('button',{name:'和朋友打招呼',exact:true}).click();
      await page.getByRole('button',{name,exact:true}).click();
    };
    await say('你好！');
    await expect(page.locator('.bubble-chip.self')).toContainText('你好！');
    await page.waitForTimeout(1700);
    await say('一起玩吧');
    await expect.poll(() => sent.filter(m => m.phrase === 'play').length).toBe(1);
    console.log('Server accepted both phrases:', JSON.stringify(sent));
    await expect(page.locator('.bubble-chip.self')).toContainText('一起玩吧',{timeout:1000});
    await expect(guest.locator('.bubble-chip:not(.self)')).toContainText('一起玩吧',{timeout:1000});
  } finally { await owner.close(); await visitor.close(); }
});
