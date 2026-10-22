import { expect, test } from "@playwright/test";

test("park exit, streamed borders, return journey and bounded GPU resources", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/dinosaur");
  await page.getByRole("button", { name: "北部出口 · 探索外围" }).click();
  await expect(page).toHaveURL(/\/dinosaur\/explore$/);
  const world = page.getByTestId("wilderness");
  await expect(world).toHaveAttribute("data-loaded", "25");
  await expect(world).toHaveAttribute("data-chunk", "0,0");
  const canvas = page.locator("canvas");
  await expect(canvas).toHaveAttribute("data-geometries", /\d+/);
  const startGeometry = Number(await canvas.getAttribute("data-geometries"));
  await page.screenshot({ path: ".local/wilderness-camp.png" });
  await page.keyboard.down("ShiftLeft");
  await page.keyboard.down("KeyW");
  // Traverse the zero boundary and two more chunks on the continuous north trail.
  await expect(world).toHaveAttribute("data-chunk", "0,-3", { timeout: 45000 });
  await page.keyboard.up("KeyW");
  await page.keyboard.up("ShiftLeft");
  await expect(world).toHaveAttribute("data-loaded", "25");
  expect(
    Number(await canvas.getAttribute("data-geometries")),
  ).toBeLessThanOrEqual(startGeometry + 20);
  await page.screenshot({ path: ".local/wilderness-forest.png" });
  // Walk all the way back across the same borders; collision and rebase must work both ways.
  await page.keyboard.down("ShiftLeft");
  await page.keyboard.down("KeyS");
  await expect(world).toHaveAttribute("data-chunk", "0,0", { timeout: 45000 });
  await page.keyboard.up("KeyS");
  await page.keyboard.up("ShiftLeft");
  await expect(world).toHaveAttribute("data-loaded", "25");
  await page.getByRole("button", { name: "回到营地", exact: true }).click();
  await expect(world).toHaveAttribute("data-z", "40.0");
  await expect(world).toHaveAttribute("data-loaded", "25");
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
  await page.screenshot({ path: ".local/wilderness-mobile.png" });
  await page.getByRole("button", { name: "回到营地", exact: true }).click();
  await expect(world).toHaveAttribute("data-z", "40.0");
});
