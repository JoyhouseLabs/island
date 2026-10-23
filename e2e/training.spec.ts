import { test, expect, type Page } from "@playwright/test";
const origin = () => new URL(test.info().project.use.baseURL!).origin;
async function login(page: Page) {
  const r = await page.request.post("/api/auth/development", {
    headers: { origin: origin() },
    data: { name: `train_ui_${Date.now()}` },
  });
  expect(r.status()).toBe(201);
}
async function begin(page: Page, id: string) {
  await page.goto(`/learn/programs/${id}`);
  await page.getByRole("button", { name: "创建我的计划", exact: true }).click();
  await expect(page).toHaveURL(/\/learn\/plans\//);
}
for (const mobile of [false, true]) {
  test(`student six activities, local/cloud resume, 3D unload and report (${mobile ? "mobile" : "desktop"})`, async ({
    page,
  }) => {
    await page.setViewportSize(
      mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
    );
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await login(page);
    await begin(page, "spatial-models-starter");
    await page.screenshot({
      path: `.local/training-student-plan-${mobile ? "mobile" : "desktop"}.png`,
      fullPage: true,
    });
    await page.getByRole("button", { name: "接着练习 →", exact: true }).click();
    await page.getByRole("radio", { name: "圆锥", exact: true }).check();
    await page
      .getByRole("radio", { name: "一个圆形底面、一个顶点", exact: true })
      .check();
    const explanation = page.getByLabel("记录你的依据或预测", { exact: false });
    await explanation.fill("我看到圆形底面和一个顶点。");
    await page.reload();
    await expect(explanation).toHaveValue("我看到圆形底面和一个顶点。");
    await page.getByRole("button", { name: "保存到云端", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("已保存到云端");
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(explanation).toHaveValue("我看到圆形底面和一个顶点。");
    await page
      .getByRole("button", { name: "打开三维观察", exact: true })
      .click();
    await expect(page.locator("canvas")).toHaveCount(1);
    await page.screenshot({
      path: `.local/training-student-lab-${mobile ? "mobile" : "desktop"}.png`,
      fullPage: true,
    });
    await page
      .getByRole("button", { name: "提交这次尝试", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: /独立完成了/ }),
    ).toBeVisible();
    await page.getByRole("link", { name: "查看下一步 →", exact: true }).click();
    await expect(page.locator("canvas")).toHaveCount(0);
    for (const task of [
      "height",
      "invariance",
      "reconstruct",
      "transfer",
      "independent",
    ]) {
      await page
        .getByRole("button", { name: "接着练习 →", exact: true })
        .click();
      await expect(
        page.getByRole("button", { name: "提交这次尝试", exact: true }),
      ).toBeVisible();
      if (task === "height" || task === "independent")
        await page
          .getByRole("radio", { name: "A：底面到顶部的垂直线", exact: true })
          .check();
      if (task === "invariance") {
        await page
          .getByRole("radio", { name: "底面形状与顶点数", exact: true })
          .check();
        await page.getByLabel("模型高度", { exact: true }).fill("2.6");
      }
      if (task === "reconstruct" || task === "independent") {
        await page
          .getByRole("combobox", { name: "形体", exact: true })
          .selectOption(task === "reconstruct" ? "cone" : "triangular-pyramid");
        await page
          .getByLabel("模型高度", { exact: true })
          .fill(task === "reconstruct" ? "1.8" : "2.8");
        await page
          .getByLabel("模型底面大小", { exact: true })
          .fill(task === "reconstruct" ? "1.2" : "1.6");
      }
      if (task === "transfer") {
        await page
          .getByRole("group", { name: "哪种部件适合收尖的塔顶？", exact: true })
          .getByRole("radio", { name: "四棱锥", exact: true })
          .check();
        await page
          .getByRole("group", {
            name: "哪种部件满足圆形且两端一样宽？",
            exact: true,
          })
          .getByRole("radio", { name: "圆柱", exact: true })
          .check();
      }
      if (task === "independent") {
        await page.getByRole("radio", { name: "三棱锥", exact: true }).check();
        await page
          .getByRole("radio", {
            name: "一个三角形底面、三个三角形侧面",
            exact: true,
          })
          .check();
      }
      await explanation.fill("我对照底面、顶点和参数完成了模型。");
      await page
        .getByRole("button", { name: "提交这次尝试", exact: true })
        .click();
      await expect(
        page.getByRole("heading", { name: /独立完成了/ }),
      ).toBeVisible();
      await page
        .getByRole("link", { name: "查看下一步 →", exact: true })
        .click();
    }
    await expect(page.getByText(/自选回顾：/)).toBeVisible();
    await page.getByRole("link", { name: "查看阶段报告", exact: true }).click();
    await expect(page).toHaveURL(/\/learn\/reports\//);
    await expect(page.getByText(/阶段报告 · 证据可追溯/)).toBeVisible();
    await expect(
      page.getByText("多个变式独立完成", { exact: true }).first(),
    ).toBeVisible();
    await page.screenshot({
      path: `.local/training-student-report-${mobile ? "mobile" : "desktop"}.png`,
      fullPage: true,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(errors).toEqual([]);
  });
}
test("adult fictional scenario: mistake, hint, new variant, skip, report and pause", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await begin(page, "emotion-awareness-response");
  await page.getByRole("button", { name: "接着练习 →", exact: true }).click();
  await expect(page.locator("textarea")).toHaveCount(0);
  await expect(page.locator("canvas")).toHaveCount(0);
  await page
    .getByRole("button", { name: "跳过这项（不算掌握）", exact: true })
    .click();
  await expect(
    page.getByRole("heading", {
      name: "已跳过；不计作掌握证据。",
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("link", { name: "查看下一步 →", exact: true }).click();
  await page.getByRole("button", { name: "接着练习 →", exact: true }).click();
  await page
    .getByRole("radio", { name: "对方故意忽视我", exact: true })
    .check();
  await page
    .getByRole("radio", { name: "原因还不确定，可以先澄清", exact: true })
    .check();
  await page.getByRole("button", { name: "提交这次尝试", exact: true }).click();
  await expect(page.getByRole("heading", { name: /先看引导/ })).toBeVisible();
  await page.getByRole("link", { name: "查看下一步 →", exact: true }).click();
  await page.getByRole("button", { name: "接着练习 →", exact: true }).click();
  await page
    .getByRole("radio", { name: "我说完前，同事开始说话", exact: true })
    .check();
  await page
    .getByRole("radio", { name: "原因还不确定，可以先澄清", exact: true })
    .check();
  await page.getByRole("button", { name: "需要一点提示", exact: true }).click();
  await expect(page.getByText("教学引导", { exact: true })).toBeVisible();
  await page.screenshot({
    path: ".local/training-adult-practice.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "提交这次尝试", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: /有提示完成了/ }),
  ).toBeVisible();
  await page.getByRole("link", { name: "查看下一步 →", exact: true }).click();
  for (let i = 0; i < 3; i++) {
    await page.getByRole("button", { name: "接着练习 →", exact: true }).click();
    await page
      .getByRole("button", { name: "跳过这项（不算掌握）", exact: true })
      .click();
    await page.getByRole("link", { name: "查看下一步 →", exact: true }).click();
  }
  await page.getByRole("button", { name: "接着练习 →", exact: true }).click();
  await page.getByRole("radio", { name: "不记录感受", exact: true }).check();
  await page.getByRole("radio", { name: "先暂停", exact: true }).check();
  await page.getByRole("button", { name: "提交这次尝试", exact: true }).click();
  await page.getByRole("link", { name: "查看下一步 →", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "恢复计划", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "查看阶段报告", exact: true }).click();
  await expect(
    page.getByText("有提示完成", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText("尚无证据", { exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByText(/阶段报告 · 证据可追溯/)).toBeVisible();
  await page.screenshot({
    path: ".local/training-adult-report.png",
    fullPage: true,
  });
});

test("local/cloud conflict requires an explicit choice and preserves both versions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await begin(page, "spatial-models-starter");
  await page.getByRole("button", { name: "接着练习 →", exact: true }).click();
  await expect(page).toHaveURL(/\/learn\/attempts\//);
  const attemptId = page.url().split("/").at(-1)!;
  const path = `/api/learning/attempts/${attemptId}`;
  const explanation = page.getByLabel("记录你的依据或预测", { exact: false });
  await explanation.fill("本机：我在观察圆形底面。");
  const cloud = await (await page.request.get(path)).json();
  const save = await page.request.put(`${path}/draft`, {
    headers: { origin: origin() },
    data: {
      revision: cloud.revision,
      answer: { choices: {}, explanation: "云端：另一次编辑。" },
    },
  });
  expect(save.status(), await save.text()).toBe(200);
  await page.reload();
  const conflict = page.getByRole("region", {
    name: "草稿冲突处理",
    exact: true,
  });
  await expect(conflict).toBeVisible();
  await expect(explanation).toHaveValue("云端：另一次编辑。");
  await expect(
    page.getByRole("button", { name: "提交这次尝试", exact: true }),
  ).toBeDisabled();
  await conflict.getByText("查看本机草稿", { exact: true }).click();
  await expect(
    conflict.getByText("本机：我在观察圆形底面。", { exact: true }),
  ).toBeVisible();
  const downloadPromise = page.waitForEvent("download");
  await conflict
    .getByRole("button", { name: "导出本机草稿", exact: true })
    .click();
  expect((await downloadPromise).suggestedFilename()).toBe(
    "training-draft.json",
  );
  await page.screenshot({
    path: ".local/training-draft-conflict-mobile.png",
    fullPage: true,
  });
  await conflict
    .getByRole("button", { name: "恢复本机草稿继续编辑", exact: true })
    .click();
  await expect(explanation).toHaveValue("本机：我在观察圆形底面。");
  expect((await (await page.request.get(path)).json()).answer.explanation).toBe(
    "云端：另一次编辑。",
  );
  await page.getByRole("button", { name: "保存到云端", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("已保存到云端");
  expect((await (await page.request.get(path)).json()).answer.explanation).toBe(
    "本机：我在观察圆形底面。",
  );
  // Exercise the other resolution path with a fresh concurrent revision.
  await explanation.fill("第二份本机草稿");
  const latest = await (await page.request.get(path)).json();
  expect(
    (
      await page.request.put(`${path}/draft`, {
        headers: { origin: origin() },
        data: {
          revision: latest.revision,
          answer: { choices: {}, explanation: "最终云端内容" },
        },
      })
    ).status(),
  ).toBe(200);
  await page.reload();
  await conflict
    .getByRole("button", { name: "保留云端内容", exact: true })
    .click();
  await page.reload();
  await expect(explanation).toHaveValue("最终云端内容");
  await expect(conflict).toHaveCount(0);
});

test("practice preference recommends supported work and summary keeps skipping separate", async ({
  page,
}) => {
  await login(page);
  await begin(page, "emotion-awareness-response");
  await page.getByText("调整学习安排", { exact: true }).click();
  await expect(
    page.getByRole("combobox", { name: "几何呈现方式" }),
  ).toHaveCount(0);
  await page
    .getByRole("combobox", { name: "这次的目标" })
    .selectOption("practice");
  await page.getByRole("button", { name: "保存我的安排", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("安排已保存。");
  await page.getByRole("button", { name: "接着练习 →", exact: true }).click();
  await page
    .getByRole("button", { name: "跳过这项（不算掌握）", exact: true })
    .click();
  await page.getByRole("link", { name: "查看下一步 →", exact: true }).click();
  await expect(
    page.getByText("0 / 6 活动已完成", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("1 活动已跳过", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "接着练习 →", exact: true }).click();
  await page
    .getByRole("radio", { name: "两小时还没有收到回复", exact: true })
    .check();
  await page
    .getByRole("radio", { name: "原因还不确定，可以先澄清", exact: true })
    .check();
  await page.getByRole("button", { name: "需要一点提示", exact: true }).click();
  await expect(page.getByText("教学引导", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "提交这次尝试", exact: true }).click();
  await page.getByRole("link", { name: "查看下一步 →", exact: true }).click();
  await expect(page.locator(".learn-current")).toContainText("你选择了多练习");
  await expect(
    page.getByText("1 / 6 活动已完成", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "接着练习 →", exact: true }).click();
  await expect(
    page.getByRole("radio", { name: "我说完前，同事开始说话", exact: true }),
  ).toBeVisible();
});
