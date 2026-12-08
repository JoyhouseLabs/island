import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";

test("a console editor can preview the bill and release a new scenario to a real player", async ({
  page,
  browser,
}) => {
  const admin = "http://127.0.0.1:5197";
  const game = "http://127.0.0.1:5196";
  const headers = { origin: admin };
  expect(
    (
      await page.request.post(admin + "/api/auth/development", {
        headers,
        data: { name: "learning_test_admin" },
      })
    ).ok(),
  ).toBe(true);
  const seed = (
    await (await page.request.get(game + "/api/content/adult-practices")).json()
  ).find((item: { id: string }) => item.id === "practice-order");
  const id = "practice-web-" + randomUUID().slice(0, 8);
  const path = admin + "/api/admin/adult-practices/" + id;
  expect(
    (
      await page.request.put(path, {
        headers,
        data: { expectedRevision: null, definition: { ...seed, id } },
      })
    ).ok(),
  ).toBe(true);
  await page.goto(admin + "/adult-practices/" + id);
  const title = "集市试玩 " + id;
  await page.getByLabel("标题", { exact: true }).fill(title);
  await page.getByLabel("题材", { exact: true }).fill("手作经营");
  await page.getByLabel("练习意图（每行一项）").fill("为作品定价\n开口协商");
  await page.getByLabel("正在编辑的情节").selectOption("gift");
  await page.getByLabel("每小时工价").fill("7");
  await page.getByRole("button", { name: "从头试玩草稿" }).click();
  const preview = page.getByRole("region", { name: "草稿试玩" });
  await preview.getByRole("button", { name: "先算材料和时间" }).click();
  await preview.getByRole("button", { name: "我想把这盏灯当礼物" }).click();
  await expect(preview.getByText("-20 枚")).toBeVisible();
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await expect(page.getByText("草稿已保存。")).toBeVisible();
  const catalog = async () =>
    (await (
      await page.request.get(game + "/api/content/adult-practices")
    ).json()) as { id: string }[];
  expect((await catalog()).some((ex) => ex.id === id)).toBe(false);
  await page.getByRole("button", { name: "保存并发布新版" }).click();
  await expect(page.getByText("新版已发布。")).toBeVisible();
  const player = await browser.newPage();
  try {
    await player.goto(game + "/adult");
    await player
      .getByRole("button", { name: "我是成年人，进入练习室" })
      .click();
    await player
      .getByRole("button", { name: "为作品定价", exact: true })
      .click();
    await player.getByRole("button", { name: new RegExp(id) }).click();
    await player.getByRole("button", { name: "先算材料和时间" }).click();
    await page.getByRole("button", { name: "下架", exact: true }).click();
    await expect(page.getByText("已下架。")).toBeVisible();
    await player.getByRole("button", { name: "我想把这盏灯当礼物" }).click();
    await expect(
      player
        .getByRole("region", { name: "这次的练习账单" })
        .getByText("-20 枚"),
    ).toBeVisible();
    await player.getByRole("button", { name: "换个练习" }).click();
    await expect(
      player.getByRole("button", { name: "随意逛逛" }),
    ).toBeVisible();
    await expect(
      player.getByRole("button", { name: "为作品定价" }),
    ).toHaveCount(0);
  } finally {
    await player.close();
  }
});
