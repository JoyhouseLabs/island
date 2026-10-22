import { test, expect } from "@playwright/test";

for (const mobile of [false, true]) {
  test(`physics playground ${mobile ? "touch" : "desktop"}`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1280, height: 800 },
      isMobile: mobile,
      hasTouch: mobile,
    });
    const page = await context.newPage();
    const state = async () =>
      JSON.parse((await page.getByTestId("physics-state").textContent())!);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("http://127.0.0.1:5206/physics");
    await expect(
      page.getByRole("heading", { name: "物理游乐场" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "轻推一下" })).toBeEnabled();
    await page.getByRole("button", { name: "开启声音", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "关闭声音", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await page
      .getByRole("combobox", { name: "观察物品" })
      .selectOption({ label: "圆柱" });
    await page.getByRole("button", { name: "拿起", exact: true }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "再靠近一点" }),
    ).toBeVisible();
    if (mobile) {
      const forward = page.getByRole("button", { name: "向前", exact: true });
      const right = page.getByRole("button", { name: "向右", exact: true });
      await forward.scrollIntoViewIfNeeded();
      const a = (await forward.boundingBox())!,
        b = (await right.boundingBox())!;
      const cdp = await context.newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [
          { id: 0, x: a.x + a.width / 2, y: a.y + a.height / 2 },
          { id: 1, x: b.x + b.width / 2, y: b.y + b.height / 2 },
        ],
      });
      await page.waitForTimeout(850);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await cdp.detach();
    } else {
      await page.keyboard.down("w");
      await page.keyboard.down("d");
      await page.waitForTimeout(850);
      await page.keyboard.up("w");
      await page.keyboard.up("d");
    }
    await page.getByRole("button", { name: "拿起", exact: true }).click();
    await expect
      .poll(async () => (await state()).held)
      .toBe("00000000-0000-4000-8000-000000000006");
    await expect(
      page.getByRole("button", { name: "放下", exact: true }),
    ).toBeEnabled();
    await expect.poll(async () => (await state()).preview?.valid).toBe(true);
    await page.getByRole("button", { name: "放下", exact: true }).click();
    await expect.poll(async () => (await state()).held).toBeNull();
    await expect(
      page.getByRole("status").filter({ hasText: "已放下" }),
    ).toBeVisible();
    await expect
      .poll(async () => (await state()).audioPlayed)
      .toBeGreaterThan(0);
    await page.getByRole("button", { name: "关闭声音", exact: true }).click();
    await page.waitForTimeout(300);
    const audioBefore = (await state()).audioPlayed;
    await page.waitForTimeout(350);
    expect((await state()).audioPlayed).toBe(audioBefore);
    await page.getByText("物理观察", { exact: true }).click();
    await expect.poll(async () => (await state()).tick).toBeGreaterThan(100);
    const start = (await state()).player;
    expect(start).toBeTruthy();
    if (mobile) {
      const button = page.getByRole("button", { name: "向前", exact: true });
      const box = (await button.boundingBox())!;
      const cdp = await context.newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
      });
      await page.waitForTimeout(600);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await cdp.detach();
    } else {
      await page.keyboard.down("w");
      await page.waitForTimeout(600);
      await page.keyboard.up("w");
    }
    await expect
      .poll(async () => {
        const p = (await state()).player;
        return Math.hypot(p.x - start.x, p.z - start.z);
      })
      .toBeGreaterThan(0.5);
    await expect
      .poll(
        async () =>
          (await state()).states.find((s: { id: string }) =>
            s.id.endsWith("000004"),
          ).position.x,
      )
      .toBeGreaterThan(-6);
    await page.getByRole("button", { name: "暂停", exact: true }).click();
    await page.waitForTimeout(300);
    const frozen = await state();
    await page.waitForTimeout(400);
    expect((await state()).tick).toBe(frozen.tick);
    await page.getByRole("checkbox", { name: "显示碰撞轮廓" }).check();
    await page.getByRole("button", { name: "继续", exact: true }).click();
    await expect
      .poll(async () => (await state()).tick)
      .toBeGreaterThan(frozen.tick);
    await page.getByRole("button", { name: "轻推一下" }).click();
    await page.getByRole("checkbox", { name: "显示碰撞轮廓" }).uncheck();
    await page.getByRole("button", { name: "重新开始" }).click();
    await expect
      .poll(async () => (await state()).tick)
      .toBeLessThan(frozen.tick);
    await expect(page.getByRole("button", { name: "轻推一下" })).toBeEnabled();
    await page.getByText("物理观察", { exact: true }).click();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await expect
      .poll(() =>
        page.locator(".physics-viewport").evaluate((element) => {
          const canvas = element.querySelector("canvas")!;
          return Math.abs(
            canvas.height / devicePixelRatio -
              element.getBoundingClientRect().height,
          );
        }),
      )
      .toBeLessThan(2);
    await page.screenshot({
      path: `.local/physics-${mobile ? "mobile" : "desktop"}.png`,
    });
    expect(errors).toEqual([]);
    await context.close();
  });
}
