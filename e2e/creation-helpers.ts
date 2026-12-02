import type { Page } from "@playwright/test";

export async function openCreationWorkshop(page: Page) {
  await page
    .getByRole("navigation", { name: "全场景主菜单" })
    .getByRole("button", { name: "建造", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "建造", exact: true })
    .getByRole("button", { name: /^物品工坊/ })
    .click();
}

export async function pickCreationGround(page: Page) {
  const confirm = page.getByRole("button", {
    name: "确认摆放造物",
    exact: true,
  });
  const size = page.viewportSize()!;
  for (const yy of [0.42, 0.5, 0.58, 0.35, 0.65, 0.3])
    for (const xx of [0.5, 0.42, 0.58, 0.35, 0.65, 0.28, 0.72, 0.22, 0.78]) {
      await page.mouse.click(size.width * xx, size.height * yy);
      if (await confirm.isEnabled()) return;
    }
  throw Error("no valid ground pick");
}
