import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { pickCreationGround } from "./creation-helpers";

async function signIn(page: Page) {
  const r = await page.request.post("/api/auth/development", {
    data: { name: `explorer_${randomUUID().slice(0, 8)}` },
  });
  expect(r.ok()).toBeTruthy();
  page.on("dialog", (dialog) => void dialog.accept());
}

const mainMenu = (page: Page) =>
  page.getByRole("navigation", { name: "全场景主菜单" });
async function openMap(page: Page) {
  await mainMenu(page)
    .getByRole("button", { name: "地图", exact: true })
    .click();
  const map = page.getByRole("dialog", { name: "地图", exact: true });
  await map.getByRole("button", { name: "做什么", exact: true }).click();
  return map;
}

async function openGiraffe(page: Page) {
  await mainMenu(page)
    .getByRole("button", { name: "伙伴", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "伙伴", exact: true })
    .getByRole("button", { name: /^高高/ })
    .click();
  return page.getByRole("dialog", { name: /高高的伙伴档案/ });
}

async function openCreations(page: Page) {
  await mainMenu(page)
    .getByRole("button", { name: "背包", exact: true })
    .click();
  const bag = page.getByRole("dialog", { name: "背包", exact: true });
  await bag.getByRole("button", { name: "我的作品", exact: true }).click();
  return bag;
}

/** Clicks something that asks the server for a question, and returns what
 *  was asked with and what came back. */
async function askFor(page: Page, click: () => Promise<void>) {
  const waiting = page.waitForResponse((r) => r.url().includes("/api/study/offer"));
  await click();
  const response = await waiting;
  return {
    body: response.request().postDataJSON() as Record<string, unknown>,
    question: (await response.json()) as { offerId?: string; reason?: string },
  };
}

test("the owner's animal card opens a real question, and goes straight on to the next", async ({
  page,
}) => {
  await signIn(page);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/island");
  const profile = await openGiraffe(page);
  await profile.getByRole("button", { name: "摸摸", exact: true }).click();
  await expect(profile.getByRole("status")).toContainText("收到了你的摸摸");
  const study = () => profile.getByRole("button", { name: "学一学", exact: true });
  const question = page.getByRole("dialog", { name: "高高的小问题" });
  /** Answers with the first option, and returns what the server judged. */
  const answer = async () => {
    const judged = page.waitForResponse((r) => r.url().endsWith("/api/study/answer"));
    await question
      .getByRole("group", { name: "选项" })
      .getByRole("button")
      .first()
      .click();
    return (await judged).json();
  };

  const first = await askFor(page, () => study().click());
  expect(first.body.intent).toBe("practice");
  expect(first.question.offerId).toBeTruthy();
  await expect(question).toBeVisible();
  await expect(profile).toBeHidden();

  const result = await answer();
  await expect(question.getByText(result.remark, { exact: true })).toBeVisible();

  // "继续学习": the same partner's next question takes the answer's place, at once.
  const second = await askFor(page, () =>
    question.getByRole("button", { name: "继续学习", exact: true }).click(),
  );
  expect(second.body).toEqual({ ...first.body });
  expect(second.question.offerId).toBeTruthy();
  expect(second.question.offerId).not.toBe(first.question.offerId);
  await expect(question.getByText(result.remark, { exact: true })).toBeHidden();
  await expect(question.getByRole("button", { name: "读给我听" })).toBeVisible();
  await expect(
    question.getByRole("group", { name: "选项" }).getByRole("button"),
  ).toHaveCount(4);
  for (const option of await question
    .getByRole("group", { name: "选项" })
    .getByRole("button")
    .all())
    await expect(option).toBeEnabled();

  // Answered again, and this time back to the island.
  await answer();
  await expect(question.getByRole("button", { name: "继续学习", exact: true })).toBeVisible();
  await question.getByRole("button", { name: "先去玩", exact: true }).click();
  await expect(question).toBeHidden();

  // Asked for again from the card a moment later: no cooldown, a question comes.
  await openGiraffe(page);
  const third = await askFor(page, () => study().click());
  expect(third.question.offerId).toBeTruthy();
  await expect(question).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(question).toBeHidden();
  expect(errors).toEqual([]);
});

test("the map marks an activity, opens the actual book and lets the player clear the mark", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/island");
  let map = await openMap(page);
  await expect(
    map.getByRole("button", { name: /^做个形状实验/ }),
  ).toBeVisible();
  await expect(map.getByRole("button", { name: /^找闪电鸟/ })).toBeVisible();
  await map.getByRole("button", { name: /^读一段《千字文》/ }).click();
  await expect(map.getByRole("status")).toContainText(
    "已标记「读一段《千字文》」",
  );
  await map.getByRole("button", { name: "去哪里" }).click();
  await expect(map.getByRole("button", { name: /^林间书屋/ })).toContainText(
    "已标记",
  );
  await map.getByRole("button", { name: "做什么", exact: true }).click();
  await map.getByRole("button", { name: "出发", exact: true }).click();
  await expect(page).toHaveURL(/\/books\/qianziwen$/);
  await page.goBack();
  map = await openMap(page);
  await expect(map.getByRole("status")).toContainText(
    "已标记「读一段《千字文》」",
  );
  await map.getByRole("button", { name: "清除标记" }).click();
  await map.getByRole("button", { name: "去哪里" }).click();
  await expect(
    map.getByRole("button", { name: /^林间书屋/ }),
  ).not.toContainText("已标记");
  await map.getByRole("button", { name: "做什么" }).click();
  await map.getByRole("button", { name: /^做个形状实验/ }).click();
  await map.getByRole("button", { name: "出发", exact: true }).click();
  await expect(page).toHaveURL(/\/learn\/lessons\/geometry-01-solids$/);
  await expect(
    page.getByRole("heading", { name: "认识立体朋友", exact: true }),
  ).toBeVisible();
  const started = page.waitForRequest((request) =>
    request.url().endsWith("/api/learning/lessons/geometry-01-solids/start"),
  );
  await page.getByRole("button", { name: "接受任务", exact: true }).click();
  expect((await started).postDataJSON().returnContext).toMatchObject({
    scene: "island",
    worldId: expect.any(String),
  });
});

test.describe("phone viewport", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  test("a lamp made in the library travels from the backpack to a saved island placement", async ({
    page,
  }) => {
    await signIn(page);
    await page.goto("/island");
    await page.getByRole("button", { name: /一起去林间书屋.*做一盏小灯/ }).click();
    await expect(page).toHaveURL(/\/library$/);
    const workshop = page.getByRole("dialog", { name: "物品工坊" });
    const name = workshop.getByRole("textbox", { name: "造物名称" });
    await expect(name).toHaveValue("我的小灯");
    await name.fill("我的萤火小灯");
    await expect(workshop.getByLabel("灯罩颜色")).toBeInViewport();
    expect(
      await workshop.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    await workshop.getByRole("button", { name: "调整部件" }).click();
    await expect(
      workshop.getByRole("combobox", { name: "选中部件" }).locator("option"),
    ).toHaveCount(3);
    await workshop
      .getByRole("button", { name: "保存造物", exact: true })
      .click();
    await expect(
      workshop.getByRole("heading", { name: "我的萤火小灯" }),
    ).toBeVisible();
    await workshop.getByRole("button", { name: "关闭物品工坊" }).click();
    const bag = await openCreations(page);
    const lamp = bag.getByRole("article").filter({ hasText: "我的萤火小灯" });
    await expect(lamp).toContainText("第 1 版 · 3 个部件");
    await lamp.getByRole("button", { name: "回主岛摆放" }).click();
    await expect(page).toHaveURL(/\/island$/);
    await expect(page.getByRole("region", { name: "摆放造物" })).toBeVisible();
    await expect(page.getByRole("button", { name: /继续上次活动/ })).toBeHidden();
    await pickCreationGround(page);
    await page.getByRole("button", { name: "确认摆放造物" }).click();
    const saved = async () => {
      const worlds = await (await page.request.get("/api/worlds")).json();
      return (
        worlds.find(
          (world: { snapshot: { scene: string } }) =>
            world.snapshot.scene === "island",
        )?.snapshot.creations ?? []
      );
    };
    await expect.poll(async () => (await saved()).length).toBe(1);
    await page.reload();
    await expect(mainMenu(page)).toBeVisible();
    await expect(page.getByRole("button", { name: /继续上次活动.*做一盏小灯/ })).toBeVisible();
    expect((await saved())[0]).toMatchObject({
      definitionVersion: 1,
      blueprint: { name: "我的萤火小灯" },
    });
    await expect(
      (await openCreations(page)).getByRole("heading", {
        name: "我的萤火小灯",
      }),
    ).toBeVisible();
  });
});
