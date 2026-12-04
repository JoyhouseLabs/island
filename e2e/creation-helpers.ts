import { expect, type Page } from "@playwright/test";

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

/** Opens a scene's decoration tools the way a player does since the menu of
 *  every scene: 建造 in the main menu, then 自由布置. (Before that menu each
 *  scene had its own 「布置…」 button in its toolbar.) */
export async function startDecorating(page: Page) {
  const menu = page.getByRole("navigation", { name: "全场景主菜单" });
  await menu.getByRole("button", { name: "建造", exact: true }).click();
  await page
    .getByRole("dialog", { name: "建造", exact: true })
    .getByRole("button", { name: /^自由布置/ })
    .click();
}

/** Waits until the player could start decorating: the scene is up and the
 *  main menu's 建造 is available. */
export async function decoratingReady(page: Page) {
  await expect(
    page
      .getByRole("navigation", { name: "全场景主菜单" })
      .getByRole("button", { name: "建造", exact: true }),
  ).toBeEnabled();
}
