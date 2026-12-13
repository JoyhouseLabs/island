import { expect, test, type Page } from "@playwright/test";
import { openPanel, startDecorating } from "./creation-helpers";

const dock = (page: Page) =>
  page.getByRole("navigation", { name: "全场景主菜单" });
const menu = (page: Page, name: string) =>
  page.getByRole("dialog", { name, exact: true });
/** What the dock offers, in order. A scene lists its own entries as it mounts. */
const expectEntries = (page: Page, names: string[]) =>
  expect
    .poll(async () =>
      (await dock(page).getByRole("button").allTextContents()).map((text) =>
        text.trim(),
      ),
    )
    .toEqual(names);

/** Nothing a scene keeps at its bottom may sit on the dock. */
async function expectNothingOnTheDock(page: Page) {
  const onDock = await page.evaluate(() => {
    const dock = document.querySelector(".game-nav")!.getBoundingClientRect();
    const meets = (other: DOMRect) =>
      Math.min(dock.right, other.right) - Math.max(dock.left, other.left) >
        0.5 &&
      Math.min(dock.bottom, other.bottom) - Math.max(dock.top, other.top) >
        0.5;
    return [
      ...document.querySelectorAll<HTMLElement>(
        ".bottom-center, .view-controls, .star-launch, .star-panel, .wild-pad, .furniture-tray, .building-controls, .dino-guide, .visit-toolbar, .visit-note",
      ),
    ]
      .filter(
        (element) =>
          element.getClientRects().length &&
          meets(element.getBoundingClientRect()),
      )
      .map((element) => element.className);
  });
  expect(onDock).toEqual([]);
}

/** Every name keeps clear of its neighbours' in the dock. */
async function expectNamesApart(page: Page) {
  const crowded = await dock(page)
    .locator("button")
    .evaluateAll((buttons) =>
      buttons
        .filter((button) => {
          const name = button.querySelector("span")!.getBoundingClientRect();
          const own = button.getBoundingClientRect();
          return name.left < own.left + 1 || name.right > own.right - 1;
        })
        .map((button) => button.textContent!.trim()),
    );
  expect(crowded).toEqual([]);
}

for (const mobile of [false, true]) {
  test(`the dock of each scene holds what can be done there (${mobile ? "mobile" : "desktop"})`, async ({
    page,
  }) => {
    await page.setViewportSize(
      mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
    );
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await page.goto("/library");
    const activities = dock(page).getByRole("button", {
      name: "书屋活动",
      exact: true,
    });
    await expect(activities).toBeInViewport();
    await expectEntries(page, ["书屋活动", "布置", "地图", "背包", "更多"]);
    await expect(page.getByRole("button", { name: "读书", exact: true })).toHaveCount(0);
    await activities.click();
    const shelf = page.getByRole("navigation", {
      name: "场景活动",
      exact: true,
    });
    await expect(
      shelf.getByRole("button", { name: "读书", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "种花", exact: true }),
    ).toHaveCount(0);
    await expect(shelf.getByRole("button", { name: "做一盏灯" })).toBeVisible();
    // An entry that opens a panel says so for as long as it is open.
    await expect(activities).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(shelf).toHaveCount(0);
    await expect(activities).toHaveAttribute("aria-expanded", "false");
    await activities.click();
    await shelf.getByRole("button", { name: "读书", exact: true }).click();
    await expect(menu(page, "书屋活动")).toHaveCount(0);
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    // Decorating opens from the dock, pauses walking, and finishes back where it was.
    await startDecorating(page);
    await expect(
      page.getByRole("navigation", { name: "场景编辑工具" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "化身行走", exact: true }),
    ).toBeVisible();
    // The palette above holds the tools, so the dock keeps only what every scene shares.
    await expectEntries(page, ["地图", "背包", "更多"]);
    await expectNothingOnTheDock(page);
    await page.getByRole("button", { name: "种花", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "种花", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await page.screenshot({ path: `.local/menu-library-edit-${mobile}.png` });
    await page.getByRole("button", { name: "完成布置", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "停止行走", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "种花", exact: true }),
    ).toHaveCount(0);
    await expectEntries(page, ["书屋活动", "布置", "地图", "背包", "更多"]);
    await page.screenshot({ path: `.local/menu-library-${mobile}.png` });

    await page.goto("/garden");
    await expectEntries(page, ["种植", "逛一逛", "地图", "背包", "更多"]);
    await page.getByRole("button", { name: "种植", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "种花", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expectNothingOnTheDock(page);
    await page.getByRole("button", { name: "完成布置", exact: true }).click();

    // In a room 建造 and 伙伴 are a step away under 更多, not on the dock.
    await page.goto("/pond");
    await expectEntries(page, ["布置", "逛一逛", "地图", "背包", "更多"]);
    // The third scene visited completes 小旅人. Its note floats over the page
    // and must not come between the player and the dock.
    const growthNotice = page.getByRole("status").filter({ hasText: "小旅人" });
    await expect(growthNotice).toBeVisible();
    await expect(growthNotice).toHaveCSS("pointer-events", "none");
    const stop = page.getByRole("button", { name: "停止行走", exact: true });
    if (await stop.isVisible()) await stop.click();
    await expect(
      page.getByRole("button", { name: "化身行走", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "逛一逛", exact: true }).click();
    await expect(stop).toBeVisible();
    await expect(growthNotice).toHaveCount(0, { timeout: 10000 });
    await openPanel(page, "伙伴");
    await expect(menu(page, "伙伴")).toBeVisible();
    await page.keyboard.press("Escape");
    await openPanel(page, "建造");
    await expect(
      menu(page, "建造").getByRole("button", { name: /^自由布置/ }),
    ).toBeEnabled();
    await page.keyboard.press("Escape");

    await page.goto("/dinosaur");
    await expectEntries(page, [
      "公园导览",
      "探索外围",
      "布置",
      "地图",
      "背包",
      "更多",
    ]);
    await dock(page)
      .getByRole("button", { name: "公园导览", exact: true })
      .click();
    const guide = page.getByRole("navigation", { name: "公园观察区域" });
    await expect(guide).toBeVisible();
    await expectNothingOnTheDock(page);
    await guide.getByRole("button", { name: "迅猛龙林地" }).click();
    await expect(
      page.getByRole("heading", { name: "迅猛龙 · 有羽毛的恐龙" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "收起导览" }).click();
    await dock(page)
      .getByRole("button", { name: "探索外围", exact: true })
      .click();
    await expect(page).toHaveURL(/dinosaur\/explore/);
    // The wilderness lists what can be done there on the dock; its own bar is gone.
    await expect(
      page.getByRole("navigation", { name: "探索活动" }),
    ).toHaveCount(0);
    await expectEntries(page, ["小地图", "探索手记", "回到营地", "地图", "背包", "更多"]);
    await expectNamesApart(page);
    const journal = dock(page).getByRole("button", { name: /^探索手记/ });
    await journal.click();
    await expect(page.locator(".wild-journal")).toBeVisible();
    await expect(journal).toHaveAttribute("aria-expanded", "true");
    await expectNothingOnTheDock(page);
    await page.screenshot({ path: `.local/menu-wilderness-${mobile}.png` });
    if (mobile) {
      // A narrow screen has room for one of the map and the journal.
      await dock(page)
        .getByRole("button", { name: "小地图", exact: true })
        .click();
      await expect(page.locator(".wild-map")).toBeVisible();
      await expect(page.locator(".wild-journal")).toHaveCount(0);
      await expect(journal).toHaveAttribute("aria-expanded", "false");
    }

    await page.goto("/island");
    await expectEntries(page, ["地图", "背包", "建造", "伙伴", "更多"]);
    await page.getByRole("button", { name: "地图", exact: true }).click();
    const map = menu(page, "地图");
    await expect(
      map.getByRole("button", { name: /^静水池塘/ }),
    ).toBeVisible();
    await map.getByRole("button", { name: "关闭菜单", exact: true }).click();
    await startDecorating(page);
    await expect(
      page.getByRole("region", { name: "布置家园" }),
    ).toBeVisible();
    await expectNothingOnTheDock(page);
    await page.getByRole("button", { name: "完成布置", exact: true }).click();
    // On the island the dock holds 建造 and 伙伴, so 更多 does not repeat them.
    await page.getByRole("button", { name: "更多", exact: true }).click();
    await expect(
      menu(page, "更多").getByRole("button", { name: /^建造/ }),
    ).toHaveCount(0);
    // The island's top bar has a button of the same name: this one is the menu's.
    await menu(page, "更多")
      .getByRole("button", { name: "成长档案", exact: true })
      .click();
    await expect(menu(page, "成长档案")).toBeVisible();
    await page.screenshot({ path: `.local/menu-island-${mobile}.png` });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(errors).toEqual([]);
  });

  test(`a visit keeps the dock to what a visitor can do, and the planting tools clear of it (${mobile ? "mobile" : "desktop"})`, async ({
    page,
    browser,
    baseURL,
  }) => {
    await page.setViewportSize(
      mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
    );
    const origin = baseURL!;
    const headers = { origin };
    expect(
      (
        await page.request.post("/api/auth/development", {
          headers,
          data: { name: `dock_host_${Date.now()}` },
        })
      ).status(),
    ).toBe(201);
    const created = await page.request.post("/api/worlds", {
      headers,
      data: { seed: 717, name: "参观底栏浏览器测试" },
    });
    expect(created.status()).toBe(201);
    const { id } = (await created.json()) as { id: string };
    expect(
      (
        await page.request.post(`/api/worlds/${id}/scenes/pond`, {
          headers,
          data: {},
        })
      ).status(),
    ).toBe(201);
    const shared = await page.request.put(`/api/worlds/${id}/sharing`, {
      headers,
      data: { sharing: "link", plant: true },
    });
    expect(shared.ok()).toBe(true);
    const { shareToken } = (await shared.json()) as { shareToken: string };
    // Someone else's island, open to a visitor who may plant.
    const visitor = await browser.newContext({
      baseURL: origin,
      viewport: page.viewportSize()!,
    });
    try {
      expect(
        (
          await visitor.request.post("/api/auth/development", {
            headers,
            data: { name: `dock_guest_${Date.now()}` },
          })
        ).status(),
      ).toBe(201);
      const guest = await visitor.newPage();
      const visit = (scene = "") =>
        `/visit/${id}${scene}?t=${encodeURIComponent(shareToken)}`;

      await guest.goto(visit());
      const tools = guest.getByRole("navigation", { name: "参观种植工具" });
      await expect(tools).toBeVisible();
      // The same island, the same dock.
      await expectEntries(guest, ["地图", "背包", "建造", "伙伴", "更多"]);
      await dock(guest)
        .getByRole("button", { name: "建造", exact: true })
        .click();
      // 建造 says what cannot be done here, rather than offering a way to do it.
      await expect(
        menu(guest, "建造").getByRole("button", { name: /^自由布置/ }),
      ).toBeDisabled();
      await expect(menu(guest, "建造")).toContainText("这里只能参观");
      await guest.keyboard.press("Escape");
      await expectNothingOnTheDock(guest);
      // Whoever is near is greeted above the tools, clear of them. (A host
      // walking up to the visitor would show the real one.)
      await guest.evaluate(() => {
        const prompt = document.createElement("button");
        prompt.className = "talk-prompt";
        prompt.textContent = "空格 · 和朋友打个招呼";
        document.querySelector("main")!.append(prompt);
      });
      const greeting = await guest.locator(".talk-prompt").boundingBox();
      expect((await tools.boundingBox())!.y).toBeGreaterThanOrEqual(
        greeting!.y + greeting!.height,
      );

      await guest.goto(visit("/pond"));
      await expect(tools).toBeVisible();
      await expectEntries(guest, ["地图", "背包", "更多"]);
      await expectNothingOnTheDock(guest);
      await expectNamesApart(guest);
    } finally {
      await visitor.close();
    }
  });
}

test("map travel waits for the new scene and resumes exploration after a reload", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 718 });
  await page.goto("/island");
  await expect(page.getByRole("button", { name: /一起去林间书屋.*做一盏小灯/ })).toBeInViewport();
  const controls = await page.locator(".resident-controls").boundingBox();
  const header = await page.locator(".topbar").boundingBox();
  expect(controls!.y).toBeGreaterThanOrEqual(header!.y + header!.height);
  await expect(page.getByRole("button", { name: "停下脚步", exact: true })).toHaveCSS("height", "44px");
  await dock(page).getByRole("button", { name: "更多" }).click();
  await expect(menu(page, "更多").getByRole("button", { name: /下一项小目标/ })).toBeInViewport();
  await menu(page, "更多").getByRole("button", { name: "岛屿小铺 · Credit" }).click();
  await expect(menu(page, "岛屿小铺")).toBeVisible();
  await page.keyboard.press("b");
  await expect(menu(page, "背包")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(menu(page, "岛屿小铺")).toBeHidden();
  await dock(page).getByRole("button", { name: "地图", exact: true }).click();
  await expect(menu(page, "地图").getByRole("button", { name: "去哪里" })).toHaveAttribute("aria-pressed", "true");
  await expect(menu(page, "地图").getByRole("button", { name: /^外围探索/ })).toBeInViewport();
  let release!: () => void;
  const slowChunk = new Promise<void>(resolve => { release = resolve; });
  // A production build lazy-loads the destination. Hold its chunk until we
  // have tried to reopen the old menu with the URL already pointing ahead.
  await page.route(/\/(?:assets\/WildernessPage-[^/]+\.js|src\/pages\/WildernessPage\.tsx)(?:\?.*)?$/, async route => {
    await slowChunk;
    await route.continue();
  });
  try {
    await menu(page, "地图").getByRole("button", { name: /^外围探索/ }).click();
    await expect(page).toHaveURL(/dinosaur\/explore$/);
    await expect(page.getByText("正在打开这处小天地…")).toBeVisible();
    await page.keyboard.press("b");
    await expect(menu(page, "背包")).toBeHidden();
  } finally { release(); }
  // Six entries on the narrowest screen, each name still on its own.
  await expectEntries(page, ["小地图", "探索手记", "回到营地", "地图", "背包", "更多"]);
  await expectNamesApart(page);
  await page.getByRole("button", { name: /^探索手记/ }).click();
  await dock(page).getByRole("button", { name: "地图", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(menu(page, "地图")).toBeHidden();
  await expect(menu(page, "探索手记")).toBeVisible();
  await page.keyboard.press("b");
  await expect(menu(page, "背包")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(menu(page, "探索手记")).toBeHidden();
  await page.goto("/island");
  await dock(page).getByRole("button", { name: "更多" }).click();
  const resume = menu(page, "更多").getByRole("button", { name: /继续上次活动.*寻找恐龙足迹/ });
  await expect(resume).toBeInViewport();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /继续上次活动.*寻找恐龙足迹/ }).click();
  await expect(page.getByTestId("wilderness")).toBeVisible();
  await expectEntries(page, ["小地图", "探索手记", "回到营地", "地图", "背包", "更多"]);
});
