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
    await activities.getByRole("button", { name: "读书", exact: true }).click();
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
