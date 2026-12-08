import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

test.use({
  viewport: { width: 390, height: 844 },
  launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] },
});

async function openTeacher(page: Page) {
  await page.route("**/api/tutor/status", route => route.fulfill({ json: {
    chat: true, asr: true, speech: true, model: "test",
  } }));
  await page.goto("/library");
  await page.getByRole("button", { name: "书屋活动", exact: true }).click();
  const activities = page.getByRole("navigation", { name: "场景活动" });
  await activities.getByRole("button", { name: "读书", exact: true }).click();
  const shelf = page.getByRole("dialog", { name: "林间书屋的书架" });
  await shelf.getByRole("button", { name: /千字文/ }).click();
  await shelf.getByRole("button", { name: "问老师", exact: true }).click();
  await shelf.getByRole("button", { name: "语音聊天", exact: true }).click();
  return shelf.getByRole("region", { name: "语音聊天" });
}

test("anonymous players can read the voice login prompt without opening the microphone", async ({ page }) => {
  await page.route("**/api/voice-chat/quote", route => route.fulfill({
    status: 401, json: { error: { code: "UNAUTHENTICATED", message: "请先登录" } },
  }));
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: () => { document.documentElement.dataset.micRequested = "yes"; throw new Error("Unexpected microphone"); },
    });
  });
  const voice = await openTeacher(page);
  await expect(voice.getByText("请先登录正式账号，再使用语音聊天。")).toBeVisible();
  await expect(voice.getByRole("link", { name: "登录家园" })).toHaveAttribute("href", "/island?voiceLogin=1");
  await expect(voice.getByRole("button", { name: "开始录音" })).toHaveCount(0);
  expect(await page.locator("html").getAttribute("data-mic-requested")).toBeNull();
});

test("players see the price, send explicitly and receive a reply they can replay", async ({ page }) => {
  const accountId = randomUUID();
  let sent = 0;
  let replied: { id: string; state: string; credits: number; hasAudio: boolean; transcript: string; reply: string; message: null } | null = null;
  await page.route("**/api/voice-chat/quote", route => route.fulfill({ json: {
    accountId, enabled: true, available: true, version: 1, price: 6,
    balance: sent ? 34 : 40, remainingToday: sent ? 44 : 50, dailyLimit: 50,
    family: { enabled: true, dailyLimit: null },
  } }));
  await page.route("**/api/voice-chat/turns/*", async route => {
    const request = route.request();
    if (request.method() === "GET") {
      expect(replied).toBeTruthy();
      await route.fulfill({ json: replied });
      return;
    }
    expect(request.method()).toBe("POST");
    const multipart = request.postDataBuffer()?.toString() ?? "";
    expect(multipart).toContain('"kind":"tutor"');
    expect(multipart).toContain(accountId);
    expect(multipart).toContain('name="recording"');
    sent += 1;
    replied = {
      id: request.url().split("/").at(-1), state: "charged", credits: 6, hasAudio: true,
      transcript: "天空是什么颜色？", reply: "一起看看天空吧。", message: null,
    };
    await route.fulfill({ json: replied });
  });
  const voice = await openTeacher(page);
  await expect(voice.getByText(/6 Credit／轮/)).toBeVisible();
  await voice.getByRole("button", { name: "了解，进入语音模式" }).click();
  await voice.getByRole("button", { name: "开始录音" }).click();
  await expect(voice.getByRole("button", { name: "停止录音" })).toBeVisible();
  // MediaRecorder ignores accidental taps shorter than 300 ms.
  await page.waitForTimeout(450);
  await voice.getByRole("button", { name: "停止录音" }).click();
  await expect(voice.getByRole("button", { name: "发送语音 · 6 Credit" })).toBeVisible();
  expect(sent).toBe(0);
  await voice.getByRole("button", { name: "发送语音 · 6 Credit" }).click();
  await expect(page.getByText("一起看看天空吧。", { exact: true })).toBeVisible();
  await expect(voice.getByText("本轮已用 6 Credit。")).toBeVisible();
  await expect(voice.getByText(/可用 34/)).toBeVisible();
  await expect(voice.locator("audio")).toHaveAttribute("src", /\/voice-chat\/turns\/.+\/audio$/);
  await expect(voice.getByRole("button", { name: "开始录音" })).toBeVisible();
  await voice.getByRole("button", { name: "收起" }).click();
  await page.getByRole("button", { name: "语音聊天", exact: true }).click();
  await expect(voice.locator("audio")).toBeVisible();
  await expect(page.getByText("一起看看天空吧。", { exact: true })).toHaveCount(1);
  expect(sent).toBe(1);
});
