import { test, expect } from "@playwright/test";
// This suite has a dedicated API and only ever uses TEST_DATABASE_URL.
const origin = "http://127.0.0.1:5196";
for (const mobile of [false, true]) {
  test(`bookshop learning round trip, cloud resume and artwork (${mobile ? "mobile" : "desktop"})`, async ({
    page,
  }) => {
    // This test opens the three-dimensional bookshop twice. On a machine
    // without a graphics card that takes minutes, so it gets three times the
    // suite's timeout.
    test.slow();
    await page.setViewportSize(
      mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
    );
    page.on("dialog", (d) => void d.accept());
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const login = await page.request.post("/api/auth/development", {
      headers: { origin },
      data: { name: `learn_ui_${Date.now()}` },
    });
    expect(login.status()).toBe(201);
    const created = await page.request.post("/api/worlds", {
      headers: { origin },
      data: { name: "学习闭环浏览器测试", seed: 180 },
    });
    const world = await created.json();
    await page.goto(`/library?world=${world.id}`);
    await expect(page.locator("canvas")).toBeVisible();
    await page.getByRole("button", { name: "书屋活动", exact: true }).click();
    await page.getByRole("button", { name: "学习", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "开始：小猫造型实验室", exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: `.local/learning-${mobile ? "mobile" : "desktop"}-invitation.png`,
    });
    await page
      .getByRole("button", { name: "开始：小猫造型实验室", exact: true })
      .click();
    // Starting a lesson saves the room and the island before it leaves the
    // scene. On a slow machine that takes longer than the usual 5 seconds,
    // so this waits for the move itself instead of guessing at its speed.
    await page.waitForURL(/\/learn\?active=/, { timeout: 60_000 });
    await expect(page.locator("canvas")).toHaveCount(0);
    await page.getByRole("link", { name: "继续学习 →", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "先观察，再拆开", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "拆开看看", exact: true }).click();
    await page
      .getByRole("button", { name: "完成这项活动 →", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "数一数主要部件", exact: true }),
    ).toBeVisible();
    await page.getByLabel("6 个", { exact: true }).check();
    await page
      .getByRole("button", { name: "完成这项活动 →", exact: true })
      .click();
    await expect(page.getByRole("alert")).toContainText("换一个答案");
    await page.getByLabel("8 个", { exact: true }).check();
    await page
      .getByRole("button", { name: "完成这项活动 →", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "创作你的小猫", exact: true }),
    ).toBeVisible();
    await page.getByLabel("天空蓝", { exact: true }).click();
    await page
      .getByLabel("我的发现（可以请家长代写）", { exact: true })
      .fill("我把头变宽了，小猫看起来更圆。");
    await page.getByRole("button", { name: "保存进度", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("已保存到云端");
    await page.reload();
    await expect(
      page.getByLabel("我的发现（可以请家长代写）", { exact: true }),
    ).toHaveValue("我把头变宽了，小猫看起来更圆。", { timeout: 15000 });
    await page.screenshot({
      path: `.local/learning-${mobile ? "mobile" : "desktop"}-activity.png`,
    });
    await page.getByRole("button", { name: "完成创作", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "又多了一个小小发现", exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: `.local/learning-${mobile ? "mobile" : "desktop"}-complete.png`,
    });
    await page
      .getByRole("button", { name: "带着发现，返回小岛 →", exact: true })
      .click();
    // Coming back opens the bookshop again: the same slow step as above.
    await page.waitForURL(new RegExp(`/library\\?world=${world.id}$`), {
      timeout: 60_000,
    });
    await expect(page.locator("canvas")).toBeVisible();
    await page.goto("/learn");
    await expect(page.locator("canvas")).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "打开学习成果 →" }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(errors).toEqual([]);
  });
}
test("direct learning visit requires login and does not load a world; admin edits and publishes a new lesson", async ({
  page,
}) => {
  const worldRequests: string[] = [];
  const gameModules: string[] = [];
  page.on("request", (req) => {
    if (/HomeSession|SceneExperience|three.*\.js/.test(req.url()))
      gameModules.push(req.url());
  });
  page.on("request", (req) => {
    if (/\/api\/worlds/.test(req.url())) worldRequests.push(req.url());
  });
  await page.goto("/learn");
  await expect(
    page.getByRole("heading", { name: "登录后，继续你的探索" }),
  ).toBeVisible();
  expect(worldRequests).toEqual([]);
  expect(gameModules).toEqual([]);
  await expect(page.locator("canvas")).toHaveCount(0);
  const adminOrigin = "http://127.0.0.1:5197";
  const login = await page.request.post(`${adminOrigin}/api/auth/development`, {
    headers: { origin: adminOrigin },
    data: { name: "learning_test_admin" },
  });
  expect(login.status()).toBe(201);
  await page.goto(`${adminOrigin}/lessons/new`);
  await page
    .getByLabel("课程编号", { exact: true })
    .fill(`ui-lesson-${Date.now()}`);
  await page.getByLabel("标题", { exact: true }).fill("花园里的观察");
  await page
    .getByLabel("简介", { exact: true })
    .fill("观察一片叶子的形状，并说出自己的发现。");
  await page
    .getByLabel("学习目标（每行一个，最多 8 个）")
    .fill("认识模型参数\n比较形体特征");
  await page
    .getByLabel("系列编号（留空表示独立课程）")
    .fill("test-geometry-series");
  await page.getByLabel("系列名称", { exact: true }).fill("测试几何系列");
  await page
    .getByRole("combobox", { name: "类型", exact: true })
    .selectOption("geometry-lab");
  await page
    .getByRole("combobox", { name: "实验重点", exact: true })
    .selectOption("parameters");
  await expect(page.getByLabel("目标高", { exact: true })).toHaveValue("2.6");
  await page.getByRole("button", { name: "添加活动", exact: true }).click();
  await page
    .getByRole("combobox", { name: "类型", exact: true })
    .last()
    .selectOption("model-lab");
  await page
    .getByRole("combobox", { name: "实验类型", exact: true })
    .selectOption("train");
  await page.getByRole("button", { name: "预览草稿" }).click();
  await expect(
    page.getByRole("heading", { name: "花园里的观察", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "返回编辑" }).click();
  await page.getByRole("button", { name: "保存并发布新版" }).click();
  await expect(page).toHaveURL(/\/lessons\/ui-lesson-/);
  await page.goto(`${adminOrigin}/lessons`);
  await expect(
    page.getByRole("link", { name: "花园里的观察" }).last(),
  ).toBeVisible();
  await page.screenshot({ path: ".local/learning-admin.png" });
});

test("offline creation drafts survive refresh and stale drafts require an explicit choice", async ({
  page,
}) => {
  page.on("dialog", (d) => void d.accept());
  const login = await page.request.post("/api/auth/development", {
    headers: { origin },
    data: { name: `ld_${Date.now()}` },
  });
  expect(login.status()).toBe(201);
  const started = await page.request.post(
    "/api/learning/lessons/cat-shape-lab/start",
    {
      headers: { origin },
      data: { returnContext: { worldId: null, scene: "island" } },
    },
  );
  expect(started.status()).toBe(201);
  let session = await started.json();
  for (const [step, response] of [
    ["observe", true],
    ["count", 2],
  ]) {
    const saved = await page.request.put(
      `/api/learning/sessions/${session.id}/steps/${step}`,
      {
        headers: { origin },
        data: { revision: session.revision, response, complete: true },
      },
    );
    expect(saved.status()).toBe(200);
    session = await saved.json();
  }
  await page.goto(`/learn/sessions/${session.id}`);
  const field = page.getByLabel("我的发现（可以请家长代写）", { exact: true });
  await field.fill("本机还没同步的小猫发现");
  await page.route("**/api/learning/sessions/*/steps/*", (route) =>
    route.abort("internetdisconnected"),
  );
  await page.getByRole("button", { name: "保存进度", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.reload();
  await expect(field).toHaveValue("本机还没同步的小猫发现");
  await page.unroute("**/api/learning/sessions/*/steps/*");
  // Simulate another device updating the same cloud checkpoint.
  const remote = await page.request.put(
    `/api/learning/sessions/${session.id}/steps/create`,
    {
      headers: { origin },
      data: {
        revision: session.revision,
        complete: false,
        response: {
          headWidth: 1.1,
          color: "#97b7a3",
          note: "另一台设备的发现",
        },
      },
    },
  );
  expect(remote.status()).toBe(200);
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("云端有更新的进度");
  await expect(
    page.getByRole("button", { name: "完成创作", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "使用云端记录", exact: true }).click();
  await expect(field).toHaveValue("另一台设备的发现");
  await page.getByRole("button", { name: "保存进度", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("已保存到云端");
});

for (const mobile of [false, true]) {
  test(`geometry formation, features and cloud observations (${mobile ? "mobile" : "desktop"})`, async ({
    page,
  }) => {
    await page.setViewportSize(
      mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
    );
    page.on("dialog", (d) => void d.accept());
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.request.post("/api/auth/development", {
      headers: { origin },
      data: { name: `geo_${mobile ? "m" : "d"}_${Date.now()}` },
    });
    await page.goto("/learn/lessons/geometry-01-solids");
    await expect(
      page.getByRole("heading", { name: "认识立体朋友", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "接受任务", exact: true }).click();
    await page.getByRole("link", { name: "继续学习 →", exact: true }).click();
    await expect(page.locator("canvas")).toBeVisible();
    await page
      .getByRole("button", { name: "播放形成动画", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "暂停动画", exact: true }),
    ).toBeVisible();
    await expect
      .poll(async () =>
        Number(await page.getByLabel("形成进度", { exact: true }).inputValue()),
      )
      .toBeGreaterThan(0);
    await page.getByRole("button", { name: "暂停动画", exact: true }).click();
    await page.getByLabel("形成进度", { exact: true }).fill("1");
    for (const name of ["三角锥（三棱锥）", "四棱锥", "圆柱", "圆锥"]) {
      await page.getByRole("button", { name, exact: true }).click();
      await page.getByRole("button", { name: "顶点", exact: true }).click();
      await page
        .getByRole("button", { name: "记入观察记录", exact: true })
        .click();
    }
    await page.getByLabel("模型高度", { exact: true }).fill("2.6");
    await page.getByLabel("底面大小", { exact: true }).fill("0.9");
    await page
      .getByLabel("我的发现：什么变了，什么没有变？", { exact: true })
      .fill("圆锥变高了，还是只有一个顶点。");
    await page.getByRole("button", { name: "保存进度", exact: true }).click();
    await expect(page.getByRole("status").last()).toContainText("已保存到云端");
    await page.reload();
    await expect(page.getByLabel("模型高度", { exact: true })).toHaveValue(
      "2.6",
    );
    await expect(
      page.getByText("已记录 4 / 4 种形体。", { exact: false }),
    ).toBeVisible();
    await page.getByRole("button", { name: "高", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "高", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await page.locator(".geometry-canvas").screenshot({
      path: `.local/geometry-canvas-${mobile ? "mobile" : "desktop"}.png`,
    });
    await page.screenshot({
      path: `.local/geometry-${mobile ? "mobile" : "desktop"}.png`,
      fullPage: true,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page
      .getByRole("button", { name: "完成这项活动 →", exact: true })
      .click();
    await expect(page.locator("canvas")).toHaveCount(0);
    await page.getByLabel("圆柱", { exact: true }).check();
    await page
      .getByRole("button", { name: "完成这项活动 →", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "又多了一个小小发现", exact: true }),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("tiny model trains and continues from the learned parameter", async ({
  page,
}) => {
  await page.request.post("/api/auth/development", {
    headers: { origin },
    data: { name: `model_${Date.now()}` },
  });
  const observed = ["triangular-pyramid", "square-pyramid", "cylinder", "cone"];
  for (const [id, answer] of [
    ["geometry-03-features", 2],
    ["geometry-04-parameters", 0],
  ] as const) {
    let s = await (
      await page.request.post(`/api/learning/lessons/${id}/start`, {
        headers: { origin },
        data: { returnContext: { worldId: null, scene: "island" } },
      })
    ).json();
    if (id === "geometry-04-parameters") {
      await page.goto(`/learn/sessions/${s.id}`);
      await expect(page.locator("canvas")).toBeVisible();
      await page.getByRole("button", { name: "圆锥", exact: true }).click();
      await page.getByLabel("模型高度", { exact: true }).fill("2.6");
      await page.getByLabel("底面大小", { exact: true }).fill("0.9");
      await page
        .getByLabel("我的发现：什么变了，什么没有变？", { exact: true })
        .fill("改变高和半径后，匹配到了目标。");
      await page
        .locator(".geometry-canvas")
        .screenshot({ path: ".local/geometry-target.png" });
      await page
        .getByRole("button", { name: "完成这项活动 →", exact: true })
        .click();
      await page
        .getByLabel("这是人手动修改几何模型参数", { exact: true })
        .check();
      await page
        .getByRole("button", { name: "完成这项活动 →", exact: true })
        .click();
      await expect(
        page.getByRole("heading", { name: "又多了一个小小发现", exact: true }),
      ).toBeVisible();
      continue;
    }
    for (const [step, response] of [
      [
        "explore",
        {
          type: "geometry",
          solid: "cone",
          height: 2.6,
          size: 0.9,
          observed,
          note: "高变了，顶点不变。",
        },
      ],
      ["think", answer],
    ]) {
      const r = await page.request.put(
        `/api/learning/sessions/${s.id}/steps/${step}`,
        {
          headers: { origin },
          data: { revision: s.revision, response, complete: true },
        },
      );
      expect(r.status()).toBe(200);
      s = await r.json();
    }
  }
  const s = await (
    await page.request.post(
      "/api/learning/lessons/geometry-05-learning/start",
      {
        headers: { origin },
        data: { returnContext: { worldId: null, scene: "island" } },
      },
    )
  ).json();
  await page.goto(`/learn/sessions/${s.id}`);
  for (const title of ["让小模型从样例学习", "带着已有参数，适应新任务"]) {
    await expect(
      page.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    if (title.includes("带着"))
      expect(
        Number(
          await page.getByLabel("模型参数 k", { exact: true }).inputValue(),
        ),
      ).toBeGreaterThan(1.9);
    await page
      .getByRole("button", { name: "根据样例连续训练", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "根据样例连续训练", exact: true }),
    ).toBeVisible({ timeout: 15000 });
    await page
      .getByRole("button", { name: "用未参加训练的样例检验", exact: true })
      .click();
    await expect(page.locator(".model-test-result")).toBeVisible();
    await page
      .getByLabel("我的发现：参数、误差和预测发生了什么变化？", { exact: true })
      .fill("训练误差下降了，新任务训练后旧任务误差增大。");
    await page.screenshot({
      path: `.local/geometry-model-${title.includes("带着") ? "adapt" : "train"}.png`,
      fullPage: true,
    });
    await page
      .getByRole("button", { name: "完成这项活动 →", exact: true })
      .click();
  }
  await page
    .getByLabel("用更多未参与训练的样例检验，并检查适用范围", { exact: true })
    .check();
  await page
    .getByRole("button", { name: "完成这项活动 →", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "又多了一个小小发现", exact: true }),
  ).toBeVisible();
});
