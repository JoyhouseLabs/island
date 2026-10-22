import { test, expect } from "@playwright/test";

const cases = [
  {
    scene: "library",
    x: -2,
    z: 3.2,
    height: 0.84,
    route: [[-2, 5]],
    edge: [-2, 4.25],
    off: [-2, 5],
  },
  {
    scene: "garden",
    x: -17,
    z: -8.5,
    height: 1.75,
    route: [
      [-17, 24],
      [-17, 0],
    ],
    edge: [-17, -7.05],
    off: [-17, -6],
  },
  {
    scene: "lab",
    x: 0,
    z: -21.2,
    height: 1.675,
    route: [
      [5, 24],
      [5, -16],
    ],
    edge: [0, -19.75],
    off: [0, -18],
  },
];
for (const sample of cases) {
  test(`${sample.scene}: avatar jumps onto the table, stays, jumps again and steps off`, async ({
    page,
  }) => {
    await page.goto(`/${sample.scene}?buildingCheck=1`);
    await expect(
      page.getByRole("button", { name: "停止行走", exact: true }),
    ).toBeVisible();
    const pos = () =>
      page.evaluate(
        async () =>
          (await import("/src/building/diagnostics.ts")).buildingDiagnostics
            .player,
      );
    await expect.poll(pos).not.toBeNull();
    const move = async (x, z) => {
      await page.evaluate(
        async ({ x, z }) => {
          (await import("/src/player/avatar.ts")).moveBus.send(x, z);
        },
        { x, z },
      );
      await expect
        .poll(
          async () => {
            const p = await pos();
            return Math.hypot(p.x - x, p.z - z);
          },
          { timeout: 20000 },
        )
        .toBeLessThan(0.35);
    };
    for (const [x, z] of sample.route) await move(x, z);
    await move(...sample.edge);
    // Ground-level walking must stop at the table edge.
    await page.evaluate(async ({ x, z }) => {
      (await import("/src/player/avatar.ts")).moveBus.send(x, z);
    }, sample);
    await page.waitForTimeout(500);
    expect((await pos()).y).toBeCloseTo(0, 1);
    await page.getByRole("button", { name: "跳跃", exact: true }).click();
    await expect
      .poll(async () => (await pos()).y, { timeout: 6000 })
      .toBeCloseTo(sample.height, 2);
    await expect
      .poll(async () => {
        const p = await pos();
        return Math.hypot(p.x - sample.x, p.z - sample.z);
      })
      .toBeLessThan(0.35);
    await page.waitForTimeout(700);
    expect((await pos()).y).toBeCloseTo(sample.height, 2);
    await page.screenshot({ path: `.local/table-${sample.scene}.png` });
    await page.getByRole("button", { name: "跳跃", exact: true }).click();
    await expect
      .poll(async () => (await pos()).y)
      .toBeGreaterThan(sample.height + 0.3);
    await expect
      .poll(async () => (await pos()).y)
      .toBeCloseTo(sample.height, 2);
    await move(...sample.off);
    await expect.poll(async () => (await pos()).y).toBeCloseTo(0, 2);
  });
}
