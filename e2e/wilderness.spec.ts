import { expect, test } from "@playwright/test";

test("park exit, streamed borders, return journey and bounded GPU resources", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/dinosaur");
  await page.getByRole("button", { name: "探索外围" }).click();
  await expect(page).toHaveURL(/\/dinosaur\/explore$/);
  const world = page.getByTestId("wilderness");
  await expect(world).toHaveAttribute("data-loaded", "25");
  await expect(world).toHaveAttribute("data-physics-ready", "true");
  await expect(world).toHaveAttribute("data-chunk", "0,0");
  const canvas = page.locator("canvas");
  await expect(canvas).toHaveAttribute("data-geometries", /\d+/);
  expect(
    Number(await canvas.getAttribute("data-geometries")),
  ).toBeLessThanOrEqual(450);
  await page
    .getByRole("button", { name: /^观察.*新发现/ })
    .first()
    .click();
  await expect(world).toHaveAttribute("data-discovered", "1");
  await page.getByRole("button", { name: "关闭观察" }).click();
  await page
    .getByRole("button", { name: /^观察.*已记录/ })
    .first()
    .click();
  await expect(world).toHaveAttribute("data-discovered", "1");
  const animalNumber = await page.getByTestId("observation-number").innerText();
  expect(animalNumber).toMatch(/^(RAP|PEA|PTE)-2-/);
  await expect(page.getByRole("article")).toContainText(
    "已记录 · 回访编号不变",
  );
  await page.screenshot({ path: ".local/wilderness-animal-card.png" });
  await page.getByRole("button", { name: "关闭观察" }).click();
  await page.screenshot({ path: ".local/wilderness-camp.png" });
  await expect(canvas).toHaveAttribute("data-physics-regions", "25");
  expect(
    Number(await canvas.getAttribute("data-physics-colliders")),
  ).toBeLessThanOrEqual(4096);
  await expect(canvas).toHaveAttribute("data-grounded", "true");
  const beforeJump = Number(await canvas.getAttribute("data-feet-y"));
  await page.keyboard.down("Space");
  await expect
    .poll(async () => Number(await canvas.getAttribute("data-feet-y")))
    .toBeGreaterThan(beforeJump + 0.6);
  await page.keyboard.up("Space");
  await expect(canvas).toHaveAttribute("data-grounded", "true");

  await page.keyboard.down("ShiftLeft");
  await page.keyboard.down("KeyW");
  // Traverse the zero boundary and two more chunks on the continuous north trail.
  await expect(world).toHaveAttribute("data-chunk", "0,-3", { timeout: 45000 });
  await page.keyboard.up("KeyW");
  await page.keyboard.up("ShiftLeft");
  await expect(world).toHaveAttribute("data-loaded", "25");
  await expect(world).toHaveAttribute("data-physics-ready", "true");
  expect(
    Number(await canvas.getAttribute("data-geometries")),
  ).toBeLessThanOrEqual(450);
  await page.screenshot({ path: ".local/wilderness-forest.png" });
  await page.waitForTimeout(500);
  const savedZ = Number(await world.getAttribute("data-z"));
  await page.reload();
  await expect(world).toHaveAttribute("data-chunk", "0,-3");
  await expect(world).toHaveAttribute("data-loaded", "25");
  await expect(world).toHaveAttribute("data-physics-ready", "true");
  expect(
    Math.abs(Number(await world.getAttribute("data-z")) - savedZ),
  ).toBeLessThan(1);
  await expect(world).toHaveAttribute("data-discovered", "1");
  await page.getByRole("button", { name: /^探索手记/ }).click();
  await page.getByRole("button").filter({ hasText: animalNumber }).click();
  await expect(page.getByTestId("observation-number")).toHaveText(animalNumber);
  await expect(world).toHaveAttribute("data-discovered", "1");
  await page.getByRole("button", { name: "关闭观察" }).click();
  // Walk all the way back across the same borders; collision and rebase must work both ways.
  await page.keyboard.down("ShiftLeft");
  await page.keyboard.down("KeyS");
  await expect(world).toHaveAttribute("data-chunk", "0,0", { timeout: 45000 });
  await page.keyboard.up("KeyS");
  await page.keyboard.up("ShiftLeft");
  await expect(world).toHaveAttribute("data-loaded", "25");
  await expect(world).toHaveAttribute("data-physics-ready", "true");
  await page.getByRole("button", { name: "回到营地", exact: true }).click();
  await expect(world).toHaveAttribute("data-z", "40.0");
  await expect(world).toHaveAttribute("data-loaded", "25");
  await expect(world).toHaveAttribute("data-physics-ready", "true");
  await page.reload();
  await expect(world).toHaveAttribute("data-chunk", "0,0");
  await page.getByRole("button", { name: "返回恐龙公园", exact: true }).click();
  await expect(page).toHaveURL(/\/dinosaur$/);
  await page.goBack();
  await expect(world).toBeVisible();
  expect(errors).toEqual([]);
});

test("mobile controls stop on release and exploration fits the viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/dinosaur/explore/");
  const world = page.getByTestId("wilderness");
  await expect(world).toHaveAttribute("data-loaded", "25");
  await expect(world).toHaveAttribute("data-physics-ready", "true");
  const forward = page.getByRole("button", { name: "向前", exact: true });
  const box = (await forward.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect
    .poll(async () => Number(await world.getAttribute("data-z")))
    .toBeLessThan(35);
  await page.mouse.up();
  await page.waitForTimeout(500);
  const stopped = await world.getAttribute("data-z");
  await page.waitForTimeout(500);
  expect(await world.getAttribute("data-z")).toBe(stopped);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: /^观察/ }).first().click();
  await expect(page.getByRole("article")).toBeVisible();
  await expect(page.getByTestId("observation-number")).toBeVisible();
  await page.screenshot({ path: ".local/wilderness-mobile-card.png" });
  await page.getByRole("button", { name: "关闭观察" }).click();
  await page.screenshot({ path: ".local/wilderness-mobile.png" });
  const canvas = page.locator("canvas");
  const beforeJump = Number(await canvas.getAttribute("data-feet-y"));
  const jump = await page
    .getByRole("button", { name: "跳跃", exact: true })
    .boundingBox();
  await page.mouse.move(jump!.x + jump!.width / 2, jump!.y + jump!.height / 2);
  await page.mouse.down();
  await expect
    .poll(async () => Number(await canvas.getAttribute("data-feet-y")))
    .toBeGreaterThan(beforeJump + 0.6);
  await page.mouse.up();
  await expect(canvas).toHaveAttribute("data-grounded", "true");

  await page.getByRole("button", { name: "回到营地", exact: true }).click();
  await expect(world).toHaveAttribute("data-z", "40.0");
});

test("out-of-range exploration restore offers a working return to camp", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/dinosaur/explore");
  const world = page.getByTestId("wilderness");
  await expect(world).toHaveAttribute("data-physics-ready", "true");
  await page.getByRole("button", { name: "回到营地", exact: true }).click();
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((key) =>
      key.startsWith("island-exploration-v2:guest:local:"),
    );
    if (!key) throw new Error("Missing local exploration journal");
    const saved = JSON.parse(localStorage.getItem(key)!);
    saved.state.position = { chunk: { x: 999999, z: 0 }, x: 48, z: 40 };
    localStorage.setItem(key, JSON.stringify(saved));
  });
  await page.reload();
  await expect(
    page.getByText("当前位置超过探索范围，请返回营地"),
  ).toBeVisible();
  await expect(world).toHaveAttribute("data-physics-ready", "false");
  await page
    .getByRole("button", { name: "重新从营地出发", exact: true })
    .click();
  await expect(world).toHaveAttribute("data-chunk", "0,0");
  await expect(world).toHaveAttribute("data-physics-ready", "true");
  await expect(page.locator("canvas")).toHaveAttribute("data-grounded", "true");
  expect(errors).toEqual([]);
});

test("cloud discovery, offline recovery, second browser and revision conflict", async ({
  page,
  browser,
  baseURL,
}) => {
  const origin = baseURL!,
    name = `exp_${Date.now()}`;
  const login = await page.request.post("/api/auth/development", {
    headers: { origin },
    data: { name },
  });
  expect(login.status()).toBe(201);
  const created = await page.request.post("/api/worlds", {
    headers: { origin },
    data: { seed: 717, name: "探索手记浏览器测试" },
  });
  expect(created.status()).toBe(201);
  const parent = await created.json(),
    path = `/api/worlds/${parent.id}/exploration`;
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/dinosaur/explore");
  const world = page.getByTestId("wilderness");
  await expect(world).toHaveAttribute("data-loaded", "25");
  await expect(world).toHaveAttribute("data-physics-ready", "true");
  await page
    .getByRole("button", { name: /^观察.*新发现/ })
    .first()
    .click();
  await expect(world).toHaveAttribute("data-save-status", "synced");
  await page.route(`**${path}`, (route) => route.abort());
  await page.keyboard.down("KeyW");
  await expect
    .poll(async () => Number(await world.getAttribute("data-z")))
    .toBeLessThan(25);
  await page.keyboard.up("KeyW");
  await page.getByRole("button", { name: "保存进度", exact: true }).click();
  await expect(world).toHaveAttribute("data-save-status", "offline");
  await page.waitForTimeout(300);
  const z = Number(await world.getAttribute("data-z"));
  await page.reload();
  await expect(world).toHaveAttribute("data-loaded", "25");
  await expect(world).toHaveAttribute("data-physics-ready", "true");
  expect(Math.abs(Number(await world.getAttribute("data-z")) - z)).toBeLessThan(
    1,
  );
  await expect(world).toHaveAttribute("data-discovered", "1");
  await page.unroute(`**${path}`);
  await page.getByRole("button", { name: "保存进度", exact: true }).click();
  await expect(world).toHaveAttribute("data-save-status", "synced");
  const context = await browser.newContext({ baseURL: origin });
  try {
    expect(
      (
        await context.request.post("/api/auth/development", {
          headers: { origin },
          data: { name },
        })
      ).status(),
    ).toBe(201);
    const second = await context.newPage();
    await second.goto("/dinosaur/explore");
    const other = second.getByTestId("wilderness");
    await expect(other).toHaveAttribute("data-loaded", "25");
    await expect(other).toHaveAttribute("data-discovered", "1");
    expect(
      Math.abs(Number(await other.getAttribute("data-z")) - z),
    ).toBeLessThan(1);
    await second.getByRole("button", { name: "回到营地", exact: true }).click();
    await expect(other).toHaveAttribute("data-save-status", "synced");
    await page.keyboard.down("KeyW");
    await expect
      .poll(async () => Number(await world.getAttribute("data-z")))
      .toBeLessThan(z - 3);
    await page.keyboard.up("KeyW");
    await page.getByRole("button", { name: "保存进度", exact: true }).click();
    await expect(world).toHaveAttribute("data-save-status", "conflict");
    await page
      .getByRole("button", { name: "载入云端进度", exact: true })
      .click();
    await expect(world).toHaveAttribute("data-z", "40.0");
    await expect(world).toHaveAttribute("data-discovered", "1");
  } finally {
    await context.close();
  }
  expect(errors).toEqual([]);
});
