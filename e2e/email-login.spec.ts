import { test, expect } from "@playwright/test";
// Email sign-up and sign-in in the browser, against a dedicated API on the
// *_test database whose mail goes to a sink on the same machine
// (scripts/email-login-test-server.mjs). Nothing is delivered anywhere.
const shots = ".local/email-login-shots";

for (const mobile of [false, true]) {
  const size = mobile ? "mobile" : "desktop";
  test(`sign up, sign out, sign in and ask for a reset through the login window (${size})`, async ({
    page,
  }) => {
    await page.setViewportSize(
      mobile ? { width: 390, height: 844 } : { width: 1360, height: 900 },
    );
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const fits = () =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

    await page.goto("/island");
    await expect(page.getByRole("button", { name: "登录家园" })).toBeVisible();
    await page.getByRole("button", { name: "登录家园" }).click();
    const dialog = page.getByRole("dialog", { name: /家园都在/ });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("tab", { name: "注册" })).toHaveAttribute("aria-selected", "false");
    await page.screenshot({ path: `${shots}/${size}-login.png`, animations: "disabled" });

    // Signing up: the island on screen becomes the account's first one.
    const email = `ui-${Date.now()}@example.com`;
    await dialog.getByRole("tab", { name: "注册" }).click();
    await dialog.getByLabel("邮箱").fill(email);
    await dialog.getByLabel("密码", { exact: true }).fill("a fine password");
    await dialog.getByLabel(/昵称/).fill("小岛测试员");
    await page.screenshot({ path: `${shots}/${size}-register.png`, animations: "disabled" });
    await dialog.getByRole("button", { name: "注册并登录" }).click();
    await expect(dialog).toBeHidden();

    const me = await (await page.request.get("/api/auth/me")).json();
    expect(me.provider).toBe("email");
    expect(me.name).toBe("小岛测试员");
    expect(me.email).toEqual({ address: email, verified: false });
    await page.getByRole("button", { name: "查看账号与存档" }).click();
    await expect(page.getByText("小岛测试员 · 邮箱账号")).toBeVisible();
    await expect(page.getByText(/还没有确认/)).toBeVisible();
    await page.screenshot({ path: `${shots}/${size}-account.png`, animations: "disabled" });

    // Signing out: the page starts over as a local island, and the session is gone.
    await page.getByRole("button", { name: "退出登录" }).click();
    await expect(page.getByRole("button", { name: "登录家园" })).toBeVisible();
    expect((await page.request.get("/api/auth/me")).status()).toBe(401);

    // A wrong password is answered in the window, which stays open.
    await page.getByRole("button", { name: "登录家园" }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("邮箱").fill(email);
    await dialog.getByLabel("密码", { exact: true }).fill("a wrong password");
    await dialog.getByRole("button", { name: "登录", exact: true }).click();
    await expect(dialog.getByRole("alert")).toHaveText("邮箱或密码不对。");
    expect((await page.request.get("/api/auth/me")).status()).toBe(401);

    // Asking for a reset says the same whoever is asked about.
    await dialog.getByRole("button", { name: "忘记密码？" }).click();
    await expect(dialog.getByLabel("密码", { exact: true })).toHaveCount(0);
    await page.screenshot({ path: `${shots}/${size}-forgot.png`, animations: "disabled" });
    await dialog.getByRole("button", { name: "发送重置邮件" }).click();
    await expect(dialog.getByRole("status")).toContainText("如果这个邮箱注册过");
    await dialog.getByRole("button", { name: "回到登录" }).click();

    await dialog.getByLabel("密码", { exact: true }).fill("a fine password");
    await dialog.getByRole("button", { name: "登录", exact: true }).click();
    await expect(dialog).toBeHidden();
    const again = await (await page.request.get("/api/auth/me")).json();
    expect(again.id).toBe(me.id);
    expect(again.email.address).toBe(email);

    expect(await fits()).toBe(true);
    expect(errors).toEqual([]);
  });
}

test("the learning centre's gate takes the same form", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/learn");
  await expect(page.getByRole("heading", { name: "登录后，继续你的探索" })).toBeVisible();
  await page.screenshot({ path: `${shots}/desktop-learn-gate.png`, animations: "disabled" });
  const email = `learn-ui-${Date.now()}@example.com`;
  await page.getByRole("tab", { name: "注册" }).click();
  await page.getByLabel("邮箱").fill(email);
  await page.getByLabel("密码", { exact: true }).fill("a fine password");
  await page.getByRole("button", { name: "注册并登录" }).click();
  await expect(page.getByRole("heading", { name: "登录后，继续你的探索" })).toHaveCount(0);
  const me = await (await page.request.get("/api/auth/me")).json();
  expect(me.provider).toBe("email");
  expect(me.email.address).toBe(email);
  expect(errors).toEqual([]);
});
