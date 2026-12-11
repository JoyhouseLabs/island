import { expect, test } from "@playwright/test";

for (const mobile of [false, true]) {
  test(`dinosaur park navigation, guide and refresh (${mobile ? "mobile" : "desktop"})`, async ({
    page,
  }) => {
    await page.setViewportSize(
      mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
    );
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (message) => {
      const text = message.text(), url = message.location().url;
      // 401 is the anonymous player; the test servers also run without the
      // knowledge-card switch, so the cards are refused.
      if (
        message.type() === "error" &&
        !/Failed to load resource:.*401/.test(text) &&
        !(/Failed to load resource:.*403/.test(text) && url.endsWith("/api/content/cards")) &&
        !url.endsWith("/favicon.ico")
      )
        errors.push(`${text} ${url}`);
    });
    await page.goto("/dinosaur");
    await expect(
      page.getByRole("heading", { name: "恐龙公园", exact: true }),
    ).toBeVisible();
    await expect(page.locator("canvas")).toBeVisible();
    await expect(page.getByText("公园暂时无法绘制")).toHaveCount(0);
    const stop = page.getByRole("button", { name: "停止行走", exact: true });
    if (await stop.isVisible()) await stop.click();
    await page
      .getByRole("navigation", { name: "全场景主菜单" })
      .getByRole("button", { name: "公园导览", exact: true })
      .click();
    const guide = page.getByRole("navigation", { name: "公园观察区域" });
    await guide.getByRole("button", { name: "迅猛龙林地" }).click();
    await expect(
      page.getByRole("heading", { name: "迅猛龙 · 有羽毛的恐龙" }),
    ).toBeVisible();
    await page.screenshot({
      path: `.local/dinosaur-${mobile ? "mobile" : "raptor"}.png`,
    });
    await guide.getByRole("button", { name: "孔雀湿地" }).click();
    await expect(
      page.getByRole("heading", { name: "现代孔雀 · 羽屏里的眼睛" }),
    ).toBeVisible();
    await page.screenshot({
      path: `.local/dinosaur-${mobile ? "mobile-peacock" : "peacock"}.png`,
    });
    await guide.getByRole("button", { name: "蛋巢观察区" }).click();
    await expect(page.getByText("数一数，每个巢里有几枚蛋？")).toBeVisible();
    await page.getByRole("button", { name: "查看全园", exact: true }).click();
    await page.getByRole("button", { name: "收起导览" }).click();
    await page.screenshot({
      path: `.local/dinosaur-${mobile ? "mobile-overview" : "overview"}.png`,
    });
    await page.reload();
    await expect(page.locator("canvas")).toBeVisible();
    await page.locator(".room-back").click();
    await expect(page).toHaveURL(/\/island$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/dinosaur$/);
    await expect(page.locator("canvas")).toBeVisible();
    await page.goForward();
    await expect(page).toHaveURL(/\/island$/);
    await page.getByRole("button", { name: "地图", exact: true }).click();
    await page
      .getByRole("dialog", { name: "地图", exact: true })
      .getByRole("button", { name: /^恐龙公园/ })
      .click();
    await expect(page).toHaveURL(/\/dinosaur$/);
    await expect(page.locator("canvas")).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("cloud park opens for its owner and an authenticated share visitor", async ({
  page,
  browser,
  baseURL,
}) => {
  const origin = baseURL!,
    suffix = Date.now();
  const login = await page.request.post("/api/auth/development", {
    headers: { origin },
    data: { name: `dino_host_${suffix}` },
  });
  expect(login.status()).toBe(201);
  const created = await page.request.post("/api/worlds", {
    headers: { origin },
    data: { seed: 717, name: "恐龙公园浏览器测试" },
  });
  expect(created.status()).toBe(201);
  const parent = await created.json();
  const room = await page.request.post(
    `/api/worlds/${parent.id}/scenes/dinosaur`,
    { headers: { origin }, data: {} },
  );
  expect(room.status()).toBe(201);
  await page.goto("/dinosaur");
  await expect(page.locator(".sync-pill")).toContainText("公园已保存");
  await expect(page.locator("canvas")).toBeVisible();
  const shared = await page.request.put(`/api/worlds/${parent.id}/sharing`, {
    headers: { origin },
    data: { sharing: "link" },
  });
  expect(shared.ok()).toBe(true);
  const { shareToken } = await shared.json();
  const context = await browser.newContext({ baseURL: origin });
  try {
    expect(
      (
        await context.request.post("/api/auth/development", {
          headers: { origin },
          data: { name: `dino_guest_${suffix}` },
        })
      ).status(),
    ).toBe(201);
    const visitor = await context.newPage();
    const errors: string[] = [];
    visitor.on("pageerror", (e) => errors.push(e.message));
    await visitor.goto(
      `/visit/${parent.id}/dinosaur?t=${encodeURIComponent(shareToken)}`,
    );
    await expect(visitor.locator(".visit-title")).toContainText("恐龙公园");
    await expect(visitor.locator("canvas")).toBeVisible();
    await visitor.getByRole("button", { name: "公园导览 · 四处发现" }).click();
    await visitor
      .getByRole("navigation", { name: "公园观察区域" })
      .getByRole("button", { name: "翼龙岩崖" })
      .click();
    await expect(
      visitor.getByRole("heading", { name: "翼龙 · 乘风的邻居" }),
    ).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
