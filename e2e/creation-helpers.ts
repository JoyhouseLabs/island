import { expect, type Page } from "@playwright/test";

const dock = (page: Page) =>
  page.getByRole("navigation", { name: "全场景主菜单" });
const dialog = (page: Page, name: string) =>
  page.getByRole("dialog", { name, exact: true });

/** Opens 建造 or 伙伴 the way a player does: on the dock of the island, and
 *  under 更多 in every other scene (see docs/106). */
export async function openPanel(page: Page, entry: "建造" | "伙伴") {
  // The shared entries are all there as soon as the dock is.
  await expect(dock(page)).toBeVisible();
  const onDock = dock(page).getByRole("button", { name: entry, exact: true });
  if (await onDock.count()) {
    await onDock.click();
    return;
  }
  await dock(page).getByRole("button", { name: "更多", exact: true }).click();
  await dialog(page, "更多")
    .getByRole("button", { name: new RegExp(`^${entry}`) })
    .click();
}

export async function openCreationWorkshop(page: Page) {
  await openPanel(page, "建造");
  await dialog(page, "建造")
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

/** Opens a scene's decoration tools the way a player does: 布置 on the dock of
 *  a room (种植 in the two gardens), and on the island 建造 in the main menu,
 *  then 自由布置. */
export async function startDecorating(page: Page) {
  const room = dock(page).getByRole("button", { name: /^(布置|种植)$/ });
  if (await room.count()) {
    await room.click();
    return;
  }
  await openPanel(page, "建造");
  await dialog(page, "建造")
    .getByRole("button", { name: /^自由布置/ })
    .click();
}

/** Waits until the player could start decorating: the scene is up and the
 *  dock's way into decorating is available. */
export async function decoratingReady(page: Page) {
  await expect(
    dock(page).getByRole("button", { name: /^(建造|布置|种植)$/ }),
  ).toBeEnabled();
}
