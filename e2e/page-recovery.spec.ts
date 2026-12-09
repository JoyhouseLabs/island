import { expect, test } from "@playwright/test";

test("an early render error leaves a stable manual retry", async ({ page }) => {
  let attempts = 0;
  await page.route(/\/src\/adult\/AdultRoom\.tsx(?:\?|$)/, (route) => {
    attempts++;
    return route.fulfill({
      contentType: "text/javascript",
      body: attempts === 1
        ? 'export default function Room() { throw new ReferenceError("route initialization failed") }'
        : 'export default function Room() { return "route recovered" }',
    });
  });
  await page.goto("/adult");
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("route initialization failed");
  await alert.getByRole("button", { name: "重新加载" }).click();
  await expect(page.getByText("route recovered")).toBeVisible();
  expect(attempts).toBe(2);
});

test("a missing lazy route gets just one automatic reload", async ({ page }) => {
  let attempts = 0;
  await page.route(/\/src\/adult\/AdultRoom\.tsx(?:\?|$)/, (route) => {
    attempts++;
    if (attempts <= 2) return route.abort("failed");
    return route.fulfill({
      contentType: "text/javascript",
      body: 'export default function Room() { return "route recovered" }',
    });
  });
  await page.goto("/adult", { waitUntil: "commit" });
  await expect.poll(() => attempts).toBe(2);
  const retry = page.getByRole("button", { name: "重新加载" });
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(page.getByText("route recovered")).toBeVisible();
  expect(attempts).toBe(3);
});
