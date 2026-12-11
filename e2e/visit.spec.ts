import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * Visit flow, end to end, in two browser contexts:
 *   host  — logs in, opens the share link, walks the island
 *   guest — opens the shared link read-only, meets the host, says hi
 */

const AVATAR = JSON.stringify({ form: "islander", accent: "#5f9fe2", hat: "none" });

async function login(request: APIRequestContext, name: string) {
  const response = await request.post("/api/auth/development", { data: { name } });
  expect(response.status()).toBe(201);
  const cookie = response.headers()["set-cookie"]!.split(";")[0];
  return cookie;
}

async function openWalk(page: Page) {
  const start = page.getByLabel("化身行走");
  if (await start.isVisible()) await start.click();
  await page.waitForTimeout(2500);
}

test("shared island visit, co-presence and quick-phrase hello", async ({
  browser,
  playwright,
}) => {
  const suffix = Date.now().toString().slice(-6);
  const hostContext = await browser.newContext();
  const hostCookie = await login(hostContext.request, `e2e_host_${suffix}`);
  await hostContext.addInitScript(`localStorage.setItem("island-avatar-v1", '${AVATAR}');`);
  const host = await hostContext.newPage();

  // Host signs in and reaches the island.
  await hostContext.addCookies([
    { name: cookieName(hostCookie), value: cookieValue(hostCookie), url: String(test.info().project.use.baseURL) },
  ]);
  await host.goto("/island");
  await host.waitForTimeout(6000);

  // Create the garden room so the guest has somewhere to walk through.
  const guestRoom = await hostContext.request.post(
    `/api/worlds/${await worldId(host)}/scenes/garden`,
  );
  expect(guestRoom.status()).toBe(201);

  // Open the share link from the storage panel, with co-play planting.
  await host.getByLabel("查看账号与存档").click();
  await host.waitForTimeout(600);
  const shareInput = host.getByLabel("参观链接");
  await expect(shareInput).toBeHidden();
  await host.getByRole("button", { name: "开放参观链接" }).click();
  await expect(shareInput).toBeVisible();
  const shareUrl = await shareInput.inputValue();
  expect(shareUrl).toContain("/visit/");
  await host.getByRole("button", { name: "允许朋友一起种植" }).click();
  await expect(
    host.getByRole("button", { name: /已开放一起种植/ }),
  ).toBeVisible();
  const countBefore = await host
    .getByText(/个生命与心意/)
    .first()
    .innerText();

  // Guest arrives read-only.
  const guestContext = await browser.newContext();
  const guestCookie = await login(guestContext.request, `e2e_guest_${suffix}`);
  await guestContext.addInitScript(`localStorage.setItem("island-avatar-v1", '${AVATAR}');`);
  const guest = await guestContext.newPage();
  await guestContext.addCookies([
    { name: cookieName(guestCookie), value: cookieValue(guestCookie), url: String(test.info().project.use.baseURL) },
  ]);
  await guest.goto(new URL(shareUrl).pathname + new URL(shareUrl).search);
  await guest.waitForTimeout(6000);
  await expect(guest.getByText("正在参观")).toBeVisible();
  await expect(guest.locator(".toolbar")).toHaveCount(0);
  await expect(guest.locator(".sync-pill")).toHaveCount(0);
  // Someone else's island keeps the island's dock, and the planting tools the
  // host left for visitors sit clear of it.
  const guestDock = guest.getByRole("navigation", { name: "全场景主菜单" });
  await expect(guestDock.getByRole("button", { name: "伙伴", exact: true })).toBeVisible();
  expect(
    (await guestDock.getByRole("button").allTextContents()).map((text) => text.trim()),
  ).toEqual(["地图", "背包", "建造", "伙伴", "更多"]);
  const tools = await guest
    .getByRole("navigation", { name: "参观种植工具" })
    .boundingBox();
  expect(tools!.y + tools!.height).toBeLessThanOrEqual(
    (await guestDock.boundingBox())!.y,
  );

  // The host starts walking (the guest page walks by default); identical
  // spawn points put them face to face.
  await host.getByLabel("关闭面板").click();
  await openWalk(host);
  await expect(guest.locator(".talk-prompt")).toBeVisible({ timeout: 30_000 });
  await expect(guest.locator(".talk-prompt")).toContainText("e2e_host");
  // The greeting floats above the planting tools, clear of them.
  const greeting = await guest.locator(".talk-prompt").boundingBox();
  const planting = await guest
    .getByRole("navigation", { name: "参观种植工具" })
    .boundingBox();
  expect(planting!.y).toBeGreaterThanOrEqual(greeting!.y + greeting!.height);

  // Quick-phrase hello: the bubble shows up on BOTH screens.
  await guest.keyboard.press("Space");
  await expect(guest.locator(".player-chat")).toBeVisible();
  await guest.getByRole("button", { name: "你好！" }).click();
  await expect(guest.locator(".bubble-chip")).toBeVisible();
  await expect(host.locator(".bubble-chip")).toBeVisible({ timeout: 20_000 });
  await expect(host.locator(".bubble-chip")).toContainText("你好！");

  // The host sees the guest as a name-tagged avatar too.
  await expect(host.locator(".name-tag").first()).toBeVisible({ timeout: 20_000 });
  await expect(host.locator(".name-tag").first()).toContainText("e2e_guest");

  // Co-play planting: the guest plants a flower; the host's counter grows.
  // The toolbar sits clear of the talk-prompt chip; district labels overlay
  // the canvas in places, so click straight through to it and try a few
  // spots in case a placement rule rejects one.
  await guest.getByRole("button", { name: "种花" }).click();
  for (const spot of [
    { x: 700, y: 520 },
    { x: 560, y: 540 },
    { x: 760, y: 460 },
    { x: 520, y: 480 },
  ]) {
    await guest
      .locator("canvas")
      .first()
      .click({ position: spot, force: true });
    await guest.waitForTimeout(900);
    if (await guest.getByText("种好啦").isVisible()) break;
  }
  await expect(guest.getByText("种好啦")).toBeVisible();
  await expect
    .poll(
      async () =>
        (await host.getByText(/个生命与心意/).first().innerText()).trim(),
      { timeout: 30_000 },
    )
    .not.toBe(countBefore.trim());

  await hostContext.close();
  await guestContext.close();
});

function cookieName(cookie: string) {
  return cookie.split("=")[0]!;
}
function cookieValue(cookie: string) {
  return cookie.split("=").slice(1).join("=");
}
async function worldId(page: Page) {
  const worlds = await page.request.get("/api/worlds");
  const list = (await worlds.json()) as { id: string }[];
  return list[0]!.id;
}
