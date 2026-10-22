import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
async function login(page: Page, suffix = "") {
  const r = await page.request.post("/api/auth/development", {
    data: { name: `creator_${randomUUID().slice(0, 8)}${suffix}` },
  });
  expect(r.ok()).toBeTruthy();
  return r.json();
}
async function placements(page: Page) {
  const list = await (await page.request.get("/api/worlds")).json();
  return (
    list.find((w: any) => w.snapshot.scene === "island")?.snapshot.creations ??
    []
  );
}
async function pickGround(page: Page) {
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
test.beforeEach(async ({page}) => { page.on("dialog", d => void d.accept()); });
for (const mobile of [false, true])
  test(`create, save, place, version and restore (${mobile ? "mobile" : "desktop"})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await login(page);
    await page.goto("/island");
    const button = page.getByRole("button", { name: "物品工坊", exact: true }),
      dialog = page.getByRole("dialog", { name: "物品工坊", exact: true });
    await button.click();
    await dialog.getByRole("button", { name: "开始创作" }).click();
    await dialog.getByRole("textbox", { name: "造物名称" }).fill("薄荷小积木");
    await dialog.getByRole("button", { name: "添加球体" }).click();
    await dialog
      .getByRole("spinbutton", { name: "中心高度", exact: true })
      .fill("1.5");
    await dialog
      .getByRole("spinbutton", { name: "中心高度", exact: true })
      .press("Tab");
    await expect(
      dialog.getByRole("combobox", { name: "选中部件" }),
    ).toHaveValue(/.+/);
    await dialog.getByRole("button", { name: "复制部件" }).click();
    await dialog.getByRole("button", { name: "撤销", exact: true }).click();
    await expect(
      dialog.getByRole("combobox", { name: "选中部件" }).locator("option"),
    ).toHaveCount(2);
    expect(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `.local/creations-editor-${mobile ? "mobile" : "desktop"}.png`,
    });
    // Local draft survives closing the modal and a page reload.
    await dialog.getByRole("button", { name: "关闭物品工坊" }).click();
    await page.reload();
    await button.click();
    await expect(dialog.getByRole("textbox", { name: "造物名称" })).toHaveValue(
      "薄荷小积木",
    );
    await dialog.getByRole("button", { name: "保存造物", exact: true }).click();
    await expect(
      dialog.getByRole("heading", { name: "薄荷小积木", exact: true }),
    ).toBeVisible();
    const definitions = await (await page.request.get("/api/creations")).json();
    expect(definitions.items).toHaveLength(1);
    expect(definitions.items[0].blueprint.parts).toHaveLength(2);
    await dialog.getByRole("button", { name: "摆进家园" }).click();
    await pickGround(page);
    await page
      .getByRole("button", { name: "确认摆放造物", exact: true })
      .click();
    await expect.poll(async () => (await placements(page)).length).toBe(1);
    const first = (await placements(page))[0];
    expect(first.definitionVersion).toBe(1);
    await button.click();
    await dialog.getByRole("button", { name: "编辑造物" }).click();
    await dialog
      .getByRole("textbox", { name: "造物名称" })
      .fill("薄荷小积木二代");
    await dialog.getByRole("button", { name: "保存新版本" }).click();
    await expect(
      dialog.getByRole("heading", { name: "薄荷小积木二代", exact: true }),
    ).toBeVisible();
    expect((await placements(page))[0]).toEqual(first);
    await dialog.getByRole("button", { name: "摆进家园" }).click();
    await pickGround(page);
    await page
      .getByRole("button", { name: "确认摆放造物", exact: true })
      .click();
    await expect.poll(async () => (await placements(page)).length).toBe(2);
    const instances = await placements(page);
    expect(instances.map((f: any) => f.definitionVersion).sort()).toEqual([
      1, 2,
    ]);
    expect(new Set(instances.map((f: any) => f.id)).size).toBe(2);
    await page.reload();
    await button.click();
    await expect(dialog.locator(".creation-placed>div")).toHaveCount(2);
    await dialog
      .locator(".creation-placed>div")
      .first()
      .getByRole("button", { name: "移动", exact: true })
      .click();
    await page.getByRole("button", { name: "旋转 0°", exact: true }).click();
    await page
      .getByRole("button", { name: "确认摆放造物", exact: true })
      .click();
    await expect
      .poll(
        async () =>
          (await placements(page)).find((f: any) => f.id === first.id)
            ?.rotation,
      )
      .toBe(1);
    await button.click();
    await dialog
      .locator(".creation-placed>div")
      .first()
      .getByRole("button", { name: "收起", exact: true })
      .click();
    await expect.poll(async () => (await placements(page)).length).toBe(1);
    await page.screenshot({
      path: `.local/creations-library-${mobile ? "mobile" : "desktop"}.png`,
    });
    await dialog.getByRole("button", { name: "关闭物品工坊" }).click();
    expect(errors).toEqual([]);
  });
test("uncertain save retries the same immutable version after reload and drafts do not cross accounts", async ({
  page,
}) => {
  await login(page);
  await page.goto("/island");
  const button = page.getByRole("button", { name: "物品工坊", exact: true });
  const dialog = page.getByRole("dialog", { name: "物品工坊", exact: true });
  await button.click();
  await dialog.getByRole("button", { name: "开始创作" }).click();
  await dialog.getByRole("textbox", { name: "造物名称" }).fill("待确认的造物");
  let body: any;
  await page.route("**/api/creations", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    body = route.request().postDataJSON();
    await route.fetch();
    await route.abort("failed");
  });
  await dialog.getByRole("button", { name: "保存造物", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: "重试保存", exact: true }).first(),
  ).toBeEnabled();
  await page.unroute("**/api/creations");
  await page.reload();
  await button.click();
  await dialog
    .getByRole("button", { name: "重试保存", exact: true })
    .first()
    .click();
  await expect(
    dialog.getByRole("heading", { name: "待确认的造物", exact: true }),
  ).toBeVisible();
  const result = await (await page.request.get("/api/creations")).json();
  expect(result.items).toHaveLength(1);
  expect(result.items[0].id).toBe(body.id);
  expect(result.items[0].version).toBe(1);
  await dialog.getByRole("button", { name: "编辑造物" }).click();
  await dialog
    .getByRole("textbox", { name: "造物名称" })
    .fill("账号一的私人草稿");
  await login(page, "b");
  await page.reload();
  await button.click();
  await expect(
    dialog.getByText("从一个小方块开始", { exact: true }),
  ).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "造物名称" })).toHaveCount(
    0,
  );
});
