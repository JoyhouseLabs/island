import { expect, test, type Page } from "@playwright/test";

async function profile(page: Page, name: string) {
  await page.getByRole("navigation", { name: "全场景主菜单" }).getByRole("button", { name: "伙伴", exact: true }).click();
  await page.getByRole("dialog", { name: "伙伴", exact: true }).getByRole("button", { name: new RegExp("^" + name + ".*跟随中") }).click();
  return page.getByRole("dialog", { name: name + "的伙伴档案" });
}

test("caught birds can be ridden and dismounted, keeping the same team across scenes", async ({ page }) => {
  await page.goto("/island");
  await expect(page.locator(".bird-button")).toBeEnabled();
  // A local island fixture, created in this browser only.
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find(k => k.startsWith("island-birds.v1:local:"))!;
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), caught: ["zapdos", "fighter", "tuantuan"] }));
  });
  await page.reload();
  await (await profile(page, "闪电鸟")).getByRole("button", { name: "骑上", exact: true }).click();
  const down = page.locator(".dismount-button");
  await expect(down).toContainText("骑着闪电鸟");
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe("CANVAS");
  await page.keyboard.down("w");
  await page.waitForTimeout(400);
  await page.keyboard.up("w");
  await down.click();
  await expect(down).toHaveCount(0);
  const panda = await profile(page, "团团");
  await expect(panda.getByRole("button", { name: "骑上" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await (await profile(page, "格斗闪电鸟")).getByRole("button", { name: "骑上", exact: true }).click();
  await expect(down).toContainText("格斗闪电鸟");
  await page.getByRole("button", { name: "地图", exact: true }).click();
  await page.getByRole("button", { name: /^外围探索/ }).click();
  await expect(page.getByTestId("wilderness")).toBeVisible();
  await expect(down).toHaveCount(0);
  await (await profile(page, "格斗闪电鸟")).getByRole("button", { name: "骑上", exact: true }).click();
  await expect(down).toBeVisible();
  const walker = page.getByTestId("wilderness");
  const z = Number(await walker.getAttribute("data-z"));
  await page.keyboard.down("w");
  try { await expect.poll(async () => Number(await walker.getAttribute("data-z"))).toBeLessThan(z - 2); }
  finally { await page.keyboard.up("w"); }
  const rider = await profile(page, "格斗闪电鸟");
  await rider.getByRole("button", { name: "回家", exact: true }).click();
  await expect(down).toHaveCount(0);
  await page.goto("/library");
  const indoors = await profile(page, "闪电鸟");
  await expect(indoors.getByRole("button", { name: "骑上" })).toBeDisabled();
  await expect(indoors.getByRole("status")).toContainText("室外");
  await expect(down).toHaveCount(0);
});
