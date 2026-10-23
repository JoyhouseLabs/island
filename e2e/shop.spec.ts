import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import pg from "pg";
const url =
  process.env.TEST_DATABASE_URL ??
  (existsSync(".env")
    ? parseEnv(readFileSync(".env", "utf8")).TEST_DATABASE_URL
    : undefined);
if (!url || !new URL(url).pathname.endsWith("_test"))
  throw Error("test db required");
for (const mobile of [false, true])
  test(`Credit shop purchase, place, restore and records (${mobile ? "mobile" : "desktop"})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const login = await page.request.post("/api/auth/development", {
      data: { name: `shop_e2e_${randomUUID().slice(0, 8)}` },
    });
    expect(login.ok()).toBeTruthy();
    const user = await login.json();
    // Explicit isolated-test fixture; no production account or real payment is used.
    const pool = new pg.Pool({ connectionString: url });
    try {
      await pool.query(
        "INSERT INTO credit_wallets(user_id,credits) VALUES($1,1000)",
        [user.id],
      );
      await pool.query(
        "INSERT INTO credit_ledger(id,user_id,kind,reference,delta,balance_after,description) VALUES($1,$2,'recharge',$3,1000,1000,'隔离浏览器测试积分')",
        [randomUUID(), user.id, randomUUID()],
      );
    } finally {
      await pool.end();
    }
    await page.goto("/island");
    await expect(
      page.getByRole("button", { name: "岛屿小铺", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "岛屿小铺", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "岛屿小铺" });
    await expect(
      dialog.getByText("1000 Credit", { exact: true }),
    ).toBeVisible();
    await expect(dialog.locator(".shop-card")).toHaveCount(12);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `.local/shop-catalog-${mobile ? "mobile" : "desktop"}.png`,
    });
    await dialog
      .locator(".shop-card")
      .filter({
        has: page.getByRole("heading", { name: "橡木小椅", exact: true }),
      })
      .getByRole("button", { name: "购买 · 60 Credit" })
      .click();
    await expect(dialog.getByText("940 Credit", { exact: true })).toBeVisible();
    await expect(dialog.locator(".shop-bag-item")).toHaveCount(1);
    await dialog.getByRole("button", { name: "摆放", exact: true }).click();
    await expect(page.getByRole("region", { name: "摆放家具" })).toBeVisible();
    const confirm = page.getByRole("button", { name: "确认摆放", exact: true });
    // Exercise the real raycast on ground rather than injecting an editor callback.
    const size = page.viewportSize()!;
    let found = false;
    for (const yy of [0.42, 0.5, 0.58, 0.35, 0.65, 0.3]) {
      for (const xx of [0.5, 0.42, 0.58, 0.35, 0.65, 0.28, 0.72]) {
        await page.mouse.click(size.width * xx, size.height * yy);
        if (await confirm.isEnabled()) {
          found = true;
          break;
        }
      }
      if (found) break;
    }
    expect(found, "find a valid placement via ground raycast").toBe(true);
    await page.getByRole("button", { name: /旋转 0°/ }).click();
    if (!(await confirm.isEnabled()))
      await page.getByRole("button", { name: /旋转 90°/ }).click();
    await confirm.click();
    await expect
      .poll(async () => {
        const list = await (await page.request.get("/api/worlds")).json();
        return list[0]?.snapshot.furniture?.length ?? 0;
      })
      .toBe(1);
    await page.screenshot({
      path: `.local/shop-placed-${mobile ? "mobile" : "desktop"}.png`,
    });
    await page.reload();
    await page.getByRole("button", { name: "岛屿小铺", exact: true }).click();
    await dialog.getByRole("button", { name: /家具背包/ }).click();
    await expect(
      dialog.getByText("已摆在当前主岛", { exact: true }),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "收起", exact: true }).click();
    await expect
      .poll(async () => {
        const list = await (await page.request.get("/api/worlds")).json();
        return list[0]?.snapshot.furniture?.length ?? 0;
      })
      .toBe(0);
    await expect(
      dialog.getByText("背包中 · 可以摆放", { exact: true }),
    ).toBeVisible();
    await dialog
      .getByRole("button", { name: "积分与订单", exact: true })
      .click();
    await expect(
      dialog.getByText("微信支付充值暂未开放。已有 Credit 仍可用于购买。"),
    ).toBeVisible();
    await expect(
      dialog.getByText("橡木小椅 × 1 · −60 Credit", { exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: `.local/shop-orders-${mobile ? "mobile" : "desktop"}.png`,
    });
    expect(errors).toEqual([]);
  });

test("recharge UI confirms the price, displays a QR, and waits for server confirmation (mock gateway)", async ({ page }) => {
  // Browser-only payment fixture. No provider request and no wallet credit is issued.
  const id = "IC" + "a".repeat(30);
  const pending = { id, credits: 600, amountFen: 600, channel: "native", status: "PENDING", payUrl: "weixin://wxpay/bizpayurl?pr=isolated-browser-fixture", createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 1800000).toISOString(), paidAt: null, transactionId: null };
  let requestBody: any;
  await page.route("**/api/credits/options", route => route.fulfill({ json: { enabled: true, h5: false, packs: [{ id: "credit-6", credits: 600, amountFen: 600 }] } }));
  await page.route("**/api/credits/recharges", async route => {
    requestBody = route.request().postDataJSON();
    await route.fulfill({ json: pending });
  });
  await page.route(`**/api/credits/recharges/${id}/check`, route => route.fulfill({ json: { ...pending, status: "PAID", payUrl: null, paidAt: new Date().toISOString(), transactionId: "42000000000000000000" } }));
  const login = await page.request.post("/api/auth/development", { data: { name: `shop_qr_${randomUUID().slice(0, 8)}` } });
  expect(login.ok()).toBeTruthy();
  await page.goto("/island");
  await page.getByRole("button", { name: "岛屿小铺", exact: true }).click();
  await page.getByRole("button", { name: "积分与订单", exact: true }).click();
  await page.getByRole("button", { name: "确认充值 600 Credit · ¥6.00", exact: true }).click();
  await expect(page.getByRole("img", { name: "微信充值付款二维码" })).toBeVisible();
  expect(requestBody).toMatchObject({ packId: "credit-6", channel: "native" });
  expect(requestBody.idempotencyKey).toMatch(/^[a-f0-9-]{36}$/);
  await expect(page.getByText("等待支付确认", { exact: true })).toBeVisible();
  await page.screenshot({ path: ".local/shop-recharge-mock.png" });
  await page.getByRole("button", { name: "我已支付，查询结果" }).click();
  await expect(page.getByText("已到账", { exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: "微信充值付款二维码" })).toHaveCount(0);
});
