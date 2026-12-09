import { expect, test, type Page } from "@playwright/test";

const enter = (page: Page) =>
  page.getByRole("button", { name: "我是成年人，进入练习室" }).click();
const pick = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" }).click();

test("island menu opens a separate adult session and leaving preserves family resume", async ({
  page,
}) => {
  await page.goto("/island");
  const familyActivity = page.locator(".home-activity");
  const previous = await familyActivity.innerText();
  await pick(page, "更多");
  await pick(page, "成人练习室");
  await expect(page).toHaveURL(/\/adult$/);
  await enter(page);
  await pick(page, "权衡取舍");
  await pick(page, /集市的第一张订单/);
  await pick(page, "先算材料和时间");
  await pick(page, "我想把这盏灯当礼物");
  const bill = page.getByRole("region", { name: "这次的练习账单" });
  await expect(bill.getByText("-14 枚")).toBeVisible();
  await pick(page, "上一步");
  await pick(page, "提议做 10 枚的素面灯");
  await expect(bill.getByText("10 枚", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "回主岛" }).click();
  await expect(familyActivity).toHaveText(
    previous.replace(/\s+/g, " ").trim(),
    { useInnerText: true },
  );
  await page.goBack();
  await expect(page.getByText("第二天，素面灯亮了")).toHaveCount(0);
});

test("mobile learners choose a goal, change roles, and transfer it to another topic", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/adult");
  await enter(page);
  await pick(page, "换位理解");
  await expect(
    page.getByRole("button", { name: /集市的第一张订单/ }),
  ).toHaveCount(0);
  await pick(page, /合奏漏掉的一拍/);
  await pick(page, "当第一次参加的鼓手");
  await expect(
    page.getByRole("heading", { name: "我听不清从哪里进来" }),
  ).toBeVisible();
  await pick(page, "上一步");
  await pick(page, "当带大家排练的领奏");
  await pick(page, "问鼓手希望得到什么信号");
  await pick(page, /换个场景练「换位理解」/);
  await expect(
    page.getByText("饭桌旁的一通电话", { exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "我是成年人，进入练习室" }),
  ).toBeVisible();
  await expect(page.getByText("饭桌旁的一通电话", { exact: true })).toHaveCount(
    0,
  );
});

test("a private visit never transmits choices or writes them to browser storage", async ({
  page,
  context,
}) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/"))
      requests.push(
        request.method() +
          " " +
          new URL(request.url()).pathname +
          new URL(request.url()).search,
      );
  });
  await page.goto("/adult");
  const storage = () =>
    page.evaluate(() => [
      JSON.stringify(localStorage),
      JSON.stringify(sessionStorage),
    ]);
  const before = await storage();
  await enter(page);
  await pick(page, /花房里的一把椅子/);
  await pick(page, "把花挪到窗边");
  await pick(page, "留着空处，今天就好");
  await expect(
    page.getByRole("heading", { name: "这一会儿已经很好" }),
  ).toBeVisible();
  const shared = await context.newPage();
  await shared.goto(page.url());
  await expect(
    shared.getByRole("button", { name: "我是成年人，进入练习室" }),
  ).toBeVisible();
  await shared.close();
  await page.bringToFront();
  // A headless Chromium context doesn't always generate native window focus changes.
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(
    page.getByRole("button", { name: "我是成年人，进入练习室" }),
  ).toBeVisible();
  expect(await storage()).toEqual(before);
  expect(requests).toEqual(["GET /api/content/adult-practices"]);
});

test("the island login shortcut opens on a fresh visit and going forward starts a fresh adult session", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/island?voiceLogin=1");
  await pick(page, "关闭登录");
  await pick(page, "更多");
  await pick(page, "成人练习室");
  await enter(page);
  await pick(page, /长椅该放在哪里/);
  await pick(page, "当负责摆放的志愿者");
  await page.goBack();
  await expect(page).toHaveURL(/\/island\?voiceLogin=1$/);
  await page.goForward();
  await expect(
    page.getByRole("button", { name: "我是成年人，进入练习室" }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});
