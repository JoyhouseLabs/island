import { expect, test } from "@playwright/test";
import { startDecorating } from "./creation-helpers";
for (const mobile of [false, true]) {
  test(`scene activity menus and decoration flow (${mobile ? "mobile" : "desktop"})`, async ({
    page,
  }) => {
    await page.setViewportSize(
      mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
    );
    await page.goto("/library");
    const activitiesButton = page.getByRole("navigation", { name: "全场景主菜单" })
      .getByRole("button", { name: "书屋活动", exact: true });
    await expect(activitiesButton).toBeInViewport();
    await expect(page.getByRole("button", { name: "读书", exact: true })).toHaveCount(0);
    await activitiesButton.click();
    const activities = page.getByRole("navigation", {
      name: "场景活动",
      exact: true,
    });
    await expect(
      activities.getByRole("button", { name: "读书", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "种花", exact: true }),
    ).toHaveCount(0);
    await expect(activities.getByRole("button", { name: "做一盏灯" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(activities).toHaveCount(0);
    await activitiesButton.click();
    await activities.getByRole("button", { name: "读书", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "书屋活动" })).toHaveCount(0);
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    // Opening the palette pauses walking; finishing restores it.
    await startDecorating(page);
    await expect(
      page.getByRole("navigation", { name: "场景编辑工具" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "化身行走", exact: true }),
    ).toBeVisible();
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
    await page.screenshot({ path: `.local/menu-library-${mobile}.png` });
    await page.goto("/garden");
    await expect(activitiesButton).toHaveCount(0);
    await page.getByRole("button", { name: "种植", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "种花", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "完成布置", exact: true }).click();
    await page.goto("/dinosaur");
    const growthNotice = page.getByRole("status").filter({ hasText: "小旅人" });
    await expect(growthNotice).toBeVisible();
    await expect(growthNotice).toHaveCSS("pointer-events", "none");
    await page
      .getByRole("button", { name: "公园导览 · 四处发现", exact: true })
      .click();
    await expect(
      page.getByRole("navigation", { name: "公园观察区域" }),
    ).toBeVisible();
    await page
      .getByRole("navigation", { name: "公园观察区域" })
      .getByRole("button", { name: "迅猛龙林地" })
      .click();
    await expect(
      page.getByRole("heading", { name: "迅猛龙 · 有羽毛的恐龙" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "收起导览" }).click();
    await expect(growthNotice).toHaveCount(0, { timeout: 10000 });
    await page.getByRole("button", { name: "探索外围", exact: true }).click();
    await expect(page).toHaveURL(/dinosaur\/explore/);
    await expect(
      page.getByRole("navigation", { name: "探索活动" }),
    ).toBeVisible();
    await page.getByRole("button", { name: /探索手记 ·/ }).click();
    await expect(page.locator(".wild-journal")).toBeVisible();
    await page.screenshot({ path: `.local/menu-wilderness-${mobile}.png` });
    await page.goto("/island");
    await page.getByRole("button", { name: "地图", exact: true }).click();
    const map = page.getByRole("dialog", { name: "地图", exact: true });
    await expect(
      map.getByRole("button", { name: /^静水池塘/ }),
    ).toBeVisible();
    await map.getByRole("button", { name: "关闭菜单", exact: true }).click();
    await startDecorating(page);
    await expect(
      page.getByRole("region", { name: "布置家园" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "完成布置", exact: true }).click();
    await page.getByRole("button", { name: "更多", exact: true }).click();
    await page.getByRole("button", { name: "成长与小目标", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "成长", exact: true })).toBeVisible();
    await page.screenshot({ path: `.local/menu-island-${mobile}.png` });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  });
}

test("map travel waits for the new scene and resumes exploration after a reload", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 718 });
  const dock = page.getByRole("navigation", { name: "全场景主菜单" });
  const menu = (name: string) => page.getByRole("dialog", { name, exact: true });
  await page.goto("/island");
  await expect(page.getByRole("button", { name: /一起去林间书屋.*做一盏小灯/ })).toBeInViewport();
  const controls = await page.locator(".resident-controls").boundingBox();
  const header = await page.locator(".topbar").boundingBox();
  expect(controls!.y).toBeGreaterThanOrEqual(header!.y + header!.height);
  await expect(page.getByRole("button", { name: "停下脚步", exact: true })).toHaveCSS("height", "44px");
  await dock.getByRole("button", { name: "更多" }).click();
  await expect(menu("更多").getByRole("button", { name: /下一项小目标/ })).toBeInViewport();
  await menu("更多").getByRole("button", { name: "岛屿小铺 · Credit" }).click();
  await expect(menu("岛屿小铺")).toBeVisible();
  await page.keyboard.press("b");
  await expect(menu("背包")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(menu("岛屿小铺")).toBeHidden();
  await dock.getByRole("button", { name: "地图" }).click();
  await expect(menu("地图").getByRole("button", { name: "去哪里" })).toHaveAttribute("aria-pressed", "true");
  await expect(menu("地图").getByRole("button", { name: /^外围探索/ })).toBeInViewport();
  let release!: () => void;
  const slowChunk = new Promise<void>(resolve => { release = resolve; });
  // A production build lazy-loads the destination. Hold its chunk until we
  // have tried to reopen the old menu with the URL already pointing ahead.
  await page.route(/\/(?:assets\/WildernessPage-[^/]+\.js|src\/pages\/WildernessPage\.tsx)(?:\?.*)?$/, async route => {
    await slowChunk;
    await route.continue();
  });
  try {
    await menu("地图").getByRole("button", { name: /^外围探索/ }).click();
    await expect(page).toHaveURL(/dinosaur\/explore$/);
    await expect(page.getByText("正在打开这处小天地…")).toBeVisible();
    await page.keyboard.press("b");
    await expect(menu("背包")).toBeHidden();
  } finally { release(); }
  await page.getByRole("button", { name: /探索手记 ·/ }).click();
  await dock.getByRole("button", { name: "地图" }).click();
  await page.keyboard.press("Escape");
  await expect(menu("地图")).toBeHidden();
  await expect(menu("探索手记")).toBeVisible();
  await page.keyboard.press("b");
  await expect(menu("背包")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(menu("探索手记")).toBeHidden();
  await page.goto("/island");
  await dock.getByRole("button", { name: "更多" }).click();
  const resume = menu("更多").getByRole("button", { name: /继续上次活动.*寻找恐龙足迹/ });
  await expect(resume).toBeInViewport();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /继续上次活动.*寻找恐龙足迹/ }).click();
  await expect(page.getByRole("navigation", { name: "探索活动" })).toBeVisible();
});
