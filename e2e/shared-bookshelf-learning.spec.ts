import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test("a book published in admin appears in both player shelves until retired", async ({ page, browser }) => {
  const admin = "http://127.0.0.1:5197";
  const player = await browser.newPage();
  const id = "shelf-browser-" + randomUUID().slice(0, 8);
  const title = "共读书架验证 " + id;
  try {
    const login = await page.request.post(admin + "/api/auth/development", {
      headers: { origin: admin },
      data: { name: "learning_test_admin" },
    });
    expect(login.ok()).toBe(true);
    await page.goto(admin + "/books");
    await expect(page.getByRole("link", { name: "千字文", exact: true })).toBeVisible();
    await page.getByRole("link", { name: "新书", exact: true }).click();
    await page.getByLabel("id（小写字母、数字、连字符）").fill(id);
    await page.getByLabel("书名", { exact: true }).fill(title);
    await page.getByLabel("作者", { exact: true }).fill("书屋");
    await page.getByLabel("内容（每行一句）").fill("发到两处书架的第一篇。");
    await expect(page.getByLabel("发布后放上全岛共读书架")).toBeChecked();
    await page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(id + "$"));

    const game = "http://127.0.0.1:5196";
    await player.goto(game + "/books");
    await expect(player.getByRole("button", { name: /唐诗 · 四季选读/ })).toBeVisible();
    await expect(player.getByText(title, { exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "保存并发布新版", exact: true }).click();
    await expect(page.getByText(/已发布新版本/)).toBeVisible();
    await player.reload();
    await player.getByRole("button", { name: new RegExp(title) }).click();
    await expect(player.getByText("发到两处书架的第一篇。", { exact: true })).toBeVisible();
    await player.goto(game + "/library");
    await player.getByRole("button", { name: "书屋活动", exact: true }).click();
    await player.getByRole("button", { name: "读书", exact: true }).click();
    await player.getByRole("button", { name: new RegExp(title) }).click();
    await expect(player.getByText("发到两处书架的第一篇。", { exact: true })).toBeVisible();

    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "下架", exact: true }).click();
    await expect(page.getByText(/已下架/).first()).toBeVisible();
    await player.goto(game + "/books/" + id);
    await expect(player.getByRole("heading", { name: "这本书不在架上" })).toBeVisible();
  } finally {
    await player.close();
  }
});
