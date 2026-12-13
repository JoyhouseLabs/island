import { pickCreationGround } from "./creation-helpers";
import { test, expect, type APIRequestContext } from "@playwright/test";
import { randomUUID } from "node:crypto";
import pg from "pg";
// The fixture inserts a PDF before afterAll. Never let pg fall back to the default database.
if (!process.env.TEST_DATABASE_URL) process.loadEnvFile(".env");
if (!process.env.TEST_DATABASE_URL || !new URL(process.env.TEST_DATABASE_URL).pathname.endsWith("_test"))
  throw Error("test database required");
const game = "http://127.0.0.1:5206",
  admin = "http://127.0.0.1:5207";
const prefix = "flow-" + randomUUID().slice(0, 8),
  id = "book-" + prefix,
  bookTitle = "精读流程测试 " + prefix;
const book = {
  id,
  title: bookTitle,
  author: "测试编辑",
  note: "原创测试文本",
  sharedOnShelf: true,
  chapters: [{ id: "ch", title: "观察", lines: ["打开本地书页。"] }],
  passages: [
    {
      id: "first",
      page: 1,
      source: "测试章",
      title: "留意细节",
      guide: "找出今天的一个细节。",
      question: "你看到了什么？",
    },
    {
      id: "second",
      page: 2,
      source: "测试章",
      title: "做一次尝试",
      guide: "再想一想。",
      question: "你会怎么做？",
    },
  ],
};
async function login(http: APIRequestContext, name: string, origin = game) {
  const r = await http.post(origin + "/api/auth/development", {
    data: { name },
    headers: { origin },
  });
  expect(r.ok()).toBe(true);
  return r.json();
}
function demoPdf() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>",
    ...[5, 6].map(
      (i) =>
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 180] /Resources << /Font << /F1 7 0 R >> >> /Contents ${i} 0 R >>`,
    ),
    ...["A line to notice", "A second thought"].map((t) => {
      const v = "BT /F1 14 Tf 10 90 Td (" + t + ") Tj ET";
      return `<< /Length ${v.length} >>\nstream\n${v}\nendstream`;
    }),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((s, i) => {
    offsets.push(out.length);
    out += i + 1 + " 0 obj\n" + s + "\nendobj\n";
  });
  const x = out.length;
  out +=
    "xref\n0 8\n0000000000 65535 f \n" +
    offsets
      .slice(1)
      .map((n) => String(n).padStart(10, "0") + " 00000 n \n")
      .join("") +
    "trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n" +
    x +
    "\n%%EOF";
  return Buffer.from(out);
}
let ownerId: string | undefined;
test.afterAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !new URL(url).pathname.endsWith("_test"))
    throw Error("test database required");
  const db = new pg.Pool({ connectionString: url });
  try {
    await db.query(
      "DELETE FROM content_versions WHERE item_id=ANY($1::text[])",
      [[id, "full-" + id]],
    );
    await db.query("DELETE FROM content_items WHERE id=ANY($1::text[])", [
      [id, "full-" + id],
    ]);
    if (ownerId) {
      // The unified shelf now opens the player's home session and library.
      const owned = "SELECT id FROM worlds WHERE owner_id=$1";
      await db.query(`DELETE FROM world_scenes WHERE parent_id IN (${owned})`, [ownerId]);
      await db.query(`DELETE FROM scene_content_state WHERE scene_world_id IN (${owned})`, [ownerId]);
      for (const table of ["world_revisions", "world_leases", "idempotency_records"])
        await db.query(`DELETE FROM ${table} WHERE world_id IN (${owned})`, [ownerId]);
      await db.query("DELETE FROM worlds WHERE owner_id=$1", [ownerId]);
      await db.query("DELETE FROM sessions WHERE user_id=$1", [ownerId]);
      await db.query("DELETE FROM auth_identities WHERE user_id=$1", [ownerId]);
      await db.query("DELETE FROM users WHERE id=$1", [ownerId]);
    }
  } finally {
    await db.end();
  }
});
test("编辑发布 → 主岛配对 → 原书跟随 → 草稿恢复、确认和读后回顾", async ({
  browser,
  page,
}) => {
  const editor = await browser.newContext();
  const desk = await editor.newPage();
  try {
    await login(editor.request, "guided_flow_editor", admin);
    const draft = await editor.request.put(admin + "/api/admin/books/" + id, {
      data: { definition: book },
      headers: { origin: admin },
    });
    expect(draft.ok()).toBe(true);
    await page.goto("/read-along");
    await expect(page).toHaveURL(/\/books$/);
    await expect(page.getByRole("button", { name: /千字文/ }).first()).toBeVisible();
    await expect(page.getByText("眼镜精读", { exact: true })).toHaveCount(0);
    ownerId = (await login(page.request, prefix)).id;
    await page.reload();
    await expect(page.getByRole("heading", { name: "林间书屋" })).toBeVisible();
    await expect(page.getByRole("button", { name: "岛上向导", exact: true })).toBeVisible();
    expect((await page.locator(".books-head").boundingBox())!.height).toBeLessThan(60);
    await expect(
      page.getByRole("button", { name: new RegExp(bookTitle) }),
    ).toHaveCount(0);
    await desk.goto(admin + "/books/" + id);
    await desk.getByRole("button", { name: "移除段落" }).last().click();
    await desk.getByRole("button", { name: "撤销移除" }).click();
    const hud = desk.getByRole("complementary", { name: "眼镜预览" });
    await hud.getByRole("button", { name: "从本段开始试玩" }).click();
    await hud.getByRole("button", { name: "模拟口述" }).click();
    await hud.getByLabel("模拟口述内容").fill("试玩记录仅留在这次预览");
    await hud.getByRole("button", { name: "核对笔记" }).click();
    await expect(
      hud.getByRole("region", { name: "试玩笔记" }),
    ).not.toContainText("试玩记录仅留在这次预览");
    await hud.getByRole("button", { name: "确认保存" }).click();
    await expect(hud.getByRole("region", { name: "试玩笔记" })).toContainText(
      "试玩记录仅留在这次预览",
    );
    await hud.getByRole("button", { name: "下一段", exact: true }).click();
    await expect(desk.getByLabel("PDF 起始页")).toHaveValue("2");
    await hud.getByRole("button", { name: "上一段", exact: true }).click();
    await hud.getByRole("button", { name: "结束试玩" }).click();
    await expect(hud.getByText("试玩记录仅留在这次预览")).toHaveCount(0);
    await expect(
      hud.getByText("你看到了什么？", { exact: true }),
    ).toBeVisible();
    await desk.getByRole("button", { name: "保存并发布新版" }).click();
    await expect
      .poll(async () =>
        (
          await (await page.request.get(game + "/api/guided/books")).json()
        ).books.some((b: { id: string }) => b.id === id),
      )
      .toBe(true);
    await page.reload();
    await page.getByRole("button", { name: new RegExp(bookTitle) }).click();
    await page.locator("summary").filter({ hasText: "对照原书" }).click();
    await page.locator('input[type="file"]').setInputFiles({
      name: "demo.pdf",
      mimeType: "application/pdf",
      buffer: demoPdf(),
    });
    await expect(page.getByText(/当前第 1 页，共 2 页/)).toBeVisible();
    const navigation = page.getByRole("navigation", { name: "本书导航" });
    await expect(navigation.getByRole("heading", { name: bookTitle })).toBeVisible();
    await expect(page.getByRole("link", { name: "林间书屋" })).toHaveCount(0);
    expect((await navigation.boundingBox())!.height).toBeLessThan(60);
    await page.getByRole("button", { name: "返回书架" }).click();
    const pdfDb = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
    try {
      await pdfDb.query("INSERT INTO book_reader_pdfs(book_id,sha256,pdf) VALUES ($1,encode(sha256($2),'hex'),$2)", [id, demoPdf()]);
    } finally { await pdfDb.end(); }
    await page.goto("/library");
    await page.getByRole("button",{name:"书屋活动",exact:true}).click();
    await page.getByRole("button",{name:"读书",exact:true}).click();
    const pdfBook = page.getByRole("button",{name:new RegExp(bookTitle)});
    await expect(pdfBook).toContainText("原书 PDF");
    await pdfBook.click();
    await expect(page).toHaveURL(game + "/books/" + id);
    await expect(page.getByRole("heading", { name: "留意细节" })).toBeVisible();
    await expect(page.getByText(/实时语音暂未开放/)).toHaveCount(0);
    await page.getByRole("button", { name: "和小墨聊本段" }).click();
    await expect(page.getByRole("dialog")).toContainText("请先在主岛开启");
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    const original = page.getByRole("region", { name: "原书全文" });
    await expect(original.getByLabel("跳到原书页码")).toHaveValue("1");
    await original.getByRole("button", { name: "下一页" }).click();
    await expect(original.getByLabel("跳到原书页码")).toHaveValue("2");
    await page.goto("/read-along?book="+id);
    await expect(page).toHaveURL(game + "/books/" + id);
    await expect(original.getByLabel("跳到原书页码")).toHaveValue("2");
    await original.getByRole("button", { name: "从头开始" }).click();
    await expect(original.getByLabel("跳到原书页码")).toHaveValue("1");
    const directory = page.getByRole("button", { name: /阅读目录/ });
    await directory.click();
    const search = page.getByRole("searchbox", { name: "搜索目录" });
    await search.fill("做一次");
    await search.press("Escape");
    await expect(directory).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("heading", { name: "留意细节" })).toBeVisible();
    await directory.click();
    await expect(search).toHaveValue("");
    await search.fill("2");
    await page.getByRole("navigation", { name: "精读段落目录" }).getByRole("button", { name: /做一次尝试/ }).click();
    await expect(page.getByRole("heading", { name: "做一次尝试" })).toBeVisible();
    await directory.click();
    await page.getByRole("navigation", { name: "精读段落目录" }).getByRole("button", { name: /留意细节/ }).click();
    await expect(page.getByRole("heading", { name: "留意细节" })).toBeVisible();

    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.getByRole("button", { name: "卡片与阅读工具" }).click();
    const device = await (
      await page.request.post(game + "/api/guided/devices", { data: {} })
    ).json();
    const hdr = { authorization: "Bearer " + device.token };
    await expect(page.getByRole("textbox", { name: /配对码/ })).toHaveCount(0);
    // Exercise the existing dictation/position APIs with a legacy fixture, without a reader pairing UI.
    const legacy = await page.request.post(game + "/api/guided/books/" + id + "/pair", {
      headers: { origin: game }, data: { code: device.code },
    });
    expect(legacy.ok()).toBe(true);
    await expect(page.getByRole("dialog")).not.toContainText("已配对");
    await page.getByLabel("实体卡编号").fill("xm-001");
    await page.getByRole("button", {name:"打开卡片"}).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("heading", {name:"观察叶序",level:2})).toBeVisible();
    const onCard = await (await page.request.get(game + "/api/guided/device", {headers:hdr})).json();
    expect(onCard.observation.objectId).toBe("XM-001");
    await page.getByRole("button",{name:/回到《/}).click();
    await expect(navigation.getByRole("heading",{name:bookTitle})).toBeVisible();
    await expect(page.locator('input[type=file]')).toHaveCount(0);
    await expect(original.getByText("摘选本页文字给眼镜", { exact: true })).toHaveCount(0);
    const getGlasses = async () =>
      await (
        await page.request.get(game + "/api/guided/device", { headers: hdr })
      ).json();
    const current = await getGlasses();
    expect(
      (
        await page.request.put(game + "/api/guided/books/" + id + "/position", {
          headers: hdr,
          data: {
            version: current.version,
            revision: current.revision,
            passageId: current.next,
          },
        })
      ).ok(),
    ).toBe(true);
    await expect(
      page.getByRole("heading", { name: "做一次尝试" }),
    ).toBeVisible();
    await expect(original.getByText("摘选本页文字给眼镜", { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "记下我的想法" }).click();
    const input = page.getByRole("textbox", { name: "这一段让我想到" });
    await expect(input).toBeFocused();
    await expect(page.getByText("用眼镜口述", { exact: true })).toHaveCount(0);
    await input.fill("这周试一次");
    const transfer = await page.request.put(game + "/api/guided/books/" + id + "/dictations/" + randomUUID(), {
      headers: hdr, data: { version: current.version, passageId: current.next, text: "眼镜口述的想法" },
    });
    expect(transfer.ok()).toBe(true);
    await page.getByRole("button", { name: "追加到草稿" }).click();
    await expect(input).toHaveValue("这周试一次\n眼镜口述的想法");
    await page.reload();
    await expect(input).toHaveValue("这周试一次\n眼镜口述的想法");
    await page.route(
      "**/api/guided/books/" + id + "/notes",
      async (route) => {
        const response = await route.fetch();
        expect(response.ok()).toBe(true);
        await route.abort("failed");
      },
      { times: 1 },
    );
    await page.getByRole("button", { name: "保存感想" }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: "请检查网络后重试" }),
    ).toBeVisible();
    await expect(input).toHaveValue("这周试一次\n眼镜口述的想法");
    await page.getByRole("button", { name: "保存感想" }).click();
    await expect(input).toHaveValue("");
    await page.reload();
    await expect(input).toHaveValue("");
    await page.getByRole("button", { name: "回顾本书笔记" }).click();
    await expect(
      page.getByRole("heading", { name: "本书笔记 · 1 条" }),
    ).toBeVisible();
    await expect(page.getByText("这周试一次 眼镜口述的想法", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "继续阅读当前段" }).click();
    await page.getByRole("button", { name: "卡片与阅读工具" }).click();
    await expect(page.getByRole("dialog")).not.toContainText("断开");
    await expect(page.getByRole("textbox", { name: /配对码/ })).toHaveCount(0);
    await page.request.delete(game + "/api/guided/books/" + id + "/devices", {
      headers: { origin: game }, data: {},
    });
    expect(
      (
        await page.request.get(game + "/api/guided/device", { headers: hdr })
      ).status(),
    ).toBe(401);

    // A game-window guide follows the visible PDF even without a reading device.
    const pair = await (await page.request.post(game + "/api/guided/devices", {
      headers: { origin: game }, data: {},
    })).json();
    const readHint = async () => {
      const response = await page.request.get(game + "/api/guided/island/device", {
        headers: { authorization: "Bearer " + pair.token },
      });
      return (await response.json()).observation?.view.hint;
    };
    await page.goto("/books");
    await page.getByRole("button", { name: "岛上向导", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "岛上向导" });
    await expect(panel.getByLabel("主岛配对码")).toHaveCount(0);
    await panel.getByRole("link", { name: "回主岛配对" }).click();
    await page.getByRole("button", { name: "岛上向导", exact: true }).click();
    await panel.getByLabel("主岛配对码").fill(pair.code.slice(0,4) + " " + pair.code.slice(4));
    await panel.getByRole("button", { name: "配对并跟随" }).click();
    await expect(panel.getByText("此窗口已开启跟随，进入书屋和其他场景无需再配对。")).toBeVisible();
    await panel.getByRole("button", { name: "关闭" }).click();
    await page.goto("/books");
    await pdfBook.click();
    await original.getByRole("button", { name: "从头开始" }).click();
    await expect.poll(readHint).toBe(book.passages[0].question);
    await original.getByRole("button", { name: "下一页" }).click();
    await expect.poll(readHint).toBe(book.passages[1].question);
    // After reload the visible PDF must keep publishing without pairing again.
    let claims = 0;
    page.on("request", (req) => {
      if (req.url().endsWith("/follow")) claims++;
    });
    await page.reload();
    await expect(original.getByLabel("跳到原书页码")).toHaveValue("2");
    await original.getByRole("button", { name: "上一页" }).click();
    await expect.poll(readHint).toBe(book.passages[0].question);
    expect(claims).toBe(0);
  } finally {
    await editor.close();
  }
});

test("后台维护整本书，核对私有原稿，保存后发布指定段落", async ({
  browser,
  page,
}) => {
  const instance = "full-" + id;
  const deskContext = await browser.newContext();
  const desk = await deskContext.newPage();
  try {
    await login(deskContext.request, "guided_flow_editor", admin);
    const options = { headers: { origin: admin } };
    const books = await (
      await deskContext.request.get(admin + "/api/admin/books", options)
    ).json();
    const original = books.find(
      (b: { id: string }) => b.id === "naval-reading",
    ).definition;
    expect(original.passages).toHaveLength(59);
    expect(Object.keys(original.readingDesign)).toHaveLength(59);
    const definition = {
      ...original,
      id: instance,
      title: "整本书测试 " + prefix,
    };
    const adminPath = admin + "/api/admin/books/" + instance;
    expect(
      (
        await deskContext.request.put(adminPath, {
          ...options,
          data: { definition },
        })
      ).ok(),
    ).toBe(true);
    await desk.goto(admin + "/books/" + instance);
    await desk.getByLabel("查找精读段落").fill("43");
    await expect(desk.getByLabel("本段阅读意图")).toHaveValue(/外部视角/);
    await desk.getByLabel("查找精读段落").fill("240");
    await expect(desk.getByLabel("PDF 起始页")).toHaveValue("231");
    await expect(desk.getByLabel("PDF 结束页")).toHaveValue("240");
    await desk.getByLabel("思考问题").fill("你准备先实践哪一条？");
    await expect(
      desk.getByRole("complementary", { name: "眼镜预览" }),
    ).toContainText("你准备先实践哪一条？");
    await desk.getByText("维护编辑原稿", { exact: true }).click();
    await desk.getByLabel("选择编辑原稿 PDF").setInputFiles({
      name: "editor-copy.pdf",
      mimeType: "application/pdf",
      buffer: demoPdf(),
    });
    await desk.getByRole("button", { name: "保存编辑原稿" }).click();
    const sourceLink = desk.getByRole("link", {
      name: "查看原书全文（第 231 页）",
    });
    await expect(sourceLink).toBeVisible();
    await desk.getByLabel("本段阅读意图").fill("编辑内部的结尾设计");
    await expect(desk.locator("iframe[title='原书全文预览']")).toHaveAttribute(
      "src",
      /^blob:.*#page=231$/,
    );
    await desk.getByLabel("查找精读段落").fill("43");
    await expect(desk.locator("iframe[title='原书全文预览']")).toHaveAttribute(
      "src",
      /#page=43$/,
    );
    await desk.getByLabel("查找精读段落").fill("240");
    await desk.getByRole("button", { name: "收起全文预览" }).click();
    const source = adminPath + "/source";
    const read = await deskContext.request.get(source + "/pdf", options);
    expect(read.ok()).toBe(true);
    expect(await read.body()).toEqual(demoPdf());
    const stale = await deskContext.request.post(source, {
      ...options,
      multipart: {
        file: {
          name: "other.pdf",
          mimeType: "application/pdf",
          buffer: Buffer.concat([demoPdf(), Buffer.from("\n")]),
        },
      },
    });
    expect(stale.status()).toBe(409);
    expect(
      (
        await page.request.get(source + "/pdf", { headers: { origin: admin } })
      ).ok(),
    ).toBe(false);
    await desk.getByRole("button", { name: "保存草稿", exact: true }).click();
    await expect
      .poll(async () => {
        const items = await (
          await deskContext.request.get(admin + "/api/admin/books", options)
        ).json();
        return items
          .find((b: { id: string }) => b.id === instance)
          .definition.passages.at(-1).question;
      })
      .toBe("你准备先实践哪一条？");
    await desk.reload();
    await desk.getByLabel("查找精读段落").fill("240");
    await expect(desk.getByLabel("本段阅读意图")).toHaveValue(
      "编辑内部的结尾设计",
    );
    await expect(desk.getByLabel("思考问题")).toHaveValue(
      "你准备先实践哪一条？",
    );
    await desk.getByRole("button", { name: "保存并发布新版" }).click();
    const viewer = deskContext.request;
    await expect
      .poll(async () => {
        const response = await viewer.get(
          game + "/api/guided/books/" + instance,
          { headers: { origin: game } },
        );
        return response.ok() ? (await response.json()).passages.length : 0;
      })
      .toBe(59);
    const published = await (
      await viewer.get(game + "/api/guided/books/" + instance, {
        headers: { origin: game },
      })
    ).json();
    expect(published.passages.at(-1).question).toBe("你准备先实践哪一条？");
    expect(JSON.stringify(published)).not.toContain("editor-copy.pdf");
    const pool = new pg.Pool({
      connectionString: process.env.TEST_DATABASE_URL,
    });
    try {
      const { rows } = await pool.query(
        "SELECT definition FROM content_versions WHERE item_id=$1 ORDER BY version DESC LIMIT 1",
        [instance],
      );
      expect(rows[0].definition).not.toHaveProperty("readingDesign");
    } finally {
      await pool.end();
    }
    await desk.getByText("维护编辑原稿", { exact: true }).click();
    await desk.getByRole("button", { name: "移除编辑原稿" }).click();
    await desk.getByRole("button", { name: "确认移除原稿" }).click();
    await expect(desk.getByText("尚未录入原稿。")).toBeVisible();
    expect(
      (await deskContext.request.get(source + "/pdf", options)).status(),
    ).toBe(404);
  } finally {
    await deskContext.close();
  }
});

// Browser-only Android handoff contract. No microphone, native SDK or external provider.
test.describe("安卓语音入口", () => {
  test.use({ userAgent: "Mobile IslandReadingAndroid/4" });
  test("眼镜请求对应到正确段落，过时的语音和笔记交接会提示读者", async ({
    page,
  }) => {
    const target = {
      passageId: "first",
      version: 1,
      id: "test-request",
      status: "requested",
      enabled: true,
    };
    await page.route("**/api/auth/config", (r) =>
      r.fulfill({ json: { development: true } }),
    );
    await page.route("**/api/auth/me", (r) =>
      r.fulfill({ json: { id: "test-reader", provider: "development" } }),
    );
    await page.route("**/api/content/books", r => {
      const {sharedOnShelf,passages,...definition} = book;
      return r.fulfill({json:{books:[{...definition,hasGuidedPdf:true}]}});
    });
    await page.route("**/api/guided/books", (r) =>
      r.fulfill({ json: { books: [{ ...book, count: 2 }] } }),
    );
    let passageId = "first";
    let pdfPage: number | null = null;
    await page.route("**/api/guided/books/" + id + "/pdf", r =>
      r.fulfill({ contentType: "application/pdf", body: demoPdf() }),
    );
    await page.route("**/api/guided/books/" + id + "/position", r => {
      pdfPage = r.request().postDataJSON().page;
      passageId = pdfPage === 2 ? "second" : "first";
      return r.fulfill({ json: {} });
    });
    await page.route("**/api/guided/books/" + id, (r) =>
      r.fulfill({
        json: {
          ...book,
          version: 1,
          readerPdf: "test-pdf",
          pdfPage,
          passageId,
          revision: 1,
          notes: [],
          pairedDevices: 1,
          voice: target,
        },
      }),
    );
    await page.goto("/read-along");
    await page.getByRole("button", { name: new RegExp(bookTitle) }).click();
    await expect(page.getByRole("button", { name: "确认通话请求" })).toBeVisible();
    await expect(page.locator(".reading-card")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "小墨问" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "阅读目录" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "私人笔记" })).toBeVisible();
    await expect(page.getByRole("button", { name: "卡片与阅读工具" })).toHaveCount(0);
    expect(await page.evaluate(() => window.dispatchEvent(new Event("island-reading-settings", { cancelable: true })))).toBe(false);
    await expect(page.getByRole("dialog")).not.toContainText("已配对");
    await expect(page.getByRole("link", { name: "服务地址" })).toHaveAttribute("href", "island-reading://settings");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "确认通话请求" }).click();
    const native = page.getByRole("link", { name: "打开安卓语音对话" });
    await expect(native).toBeVisible();
    const url = new URL((await native.getAttribute("href"))!);
    expect([
      url.protocol,
      url.host,
      url.searchParams.get("book"),
      url.searchParams.get("passage"),
      url.searchParams.get("version"),
      url.searchParams.get("request"),
    ]).toEqual(["island-reading:", "voice", id, "first", "1", "test-request"]);
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    await page.evaluate(
      (book) =>
        window.dispatchEvent(
          new CustomEvent("island-reading-note", {
            detail: { book, passage: "first", version: 1 },
          }),
        ),
      id,
    );
    await expect(
      page.getByRole("textbox", { name: "这一段让我想到" }),
    ).toBeFocused();
    await page.evaluate(
      (book) =>
        window.dispatchEvent(
          new CustomEvent("island-reading-note", {
            detail: { book, passage: "second", version: 1 },
          }),
        ),
      id,
    );
    await expect(
      page.getByRole("alert").filter({ hasText: "阅读位置已经改变" }),
    ).toBeVisible();
    target.passageId = "second";
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.getByRole("button", { name: "确认通话请求" }).click();
    await expect(page.getByText(/还有另一段的对话/)).toBeVisible();
    await expect(native).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "取消对话请求" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    const pdf = page.getByRole("region", { name: "原书全文" });
    await pdf.getByRole("button", { name: "下一页" }).click();
    await expect(pdf.getByLabel("跳到原书页码")).toHaveValue("2");
    expect(passageId).toBe("second");
    await page.getByRole("button", { name: "确认通话请求" }).click();
    await expect(native).toHaveAttribute("href", /passage=second/);
  });
});

test("主岛游戏窗口把可恢复的向导视野发送给已配对眼镜", async ({ page }) => {
  test.slow();
  const headers = { origin: game };
  const login = await page.request.post(game + "/api/auth/development", {
    headers,
    data: { name: "view-" + randomUUID().slice(0, 8) },
  });
  expect(login.status()).toBe(201);
  const created = await page.request.post(game + "/api/worlds", {
    headers,
    data: { name: "向导浏览器测试", seed: 180 },
  });
  expect(created.status()).toBe(201);
  const world = await created.json();
  const pair = await (
    await page.request.post(game + "/api/guided/devices", { headers, data: {} })
  ).json();
  const read = async () =>
    (
      await page.request.get(game + "/api/guided/island/device", {
        headers: { authorization: "Bearer " + pair.token },
      })
    ).json();
  await page.goto("/island?world=" + world.id);
  await page.getByRole("button", { name: "岛上向导", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "岛上向导" });
  await panel.getByLabel("主岛配对码").fill(pair.code);
  await panel.getByRole("button", { name: "配对并跟随" }).click();
  await expect(panel.getByText("此窗口已开启跟随，进入书屋和其他场景无需再配对。")).toBeVisible();
  await expect
    .poll(async () => (await read()).observation?.view.area, { timeout: 45000 })
    .toBeTruthy();
  expect((await read()).world).toBe(world.id);
  await panel.getByRole("button", { name: "关闭" }).click();
  async function travel(name: string) {
    await page
      .locator(".game-nav")
      .getByRole("button", { name: "地图", exact: true })
      .click();
    await page
      .locator(".nav-grid")
      .getByRole("button", { name: new RegExp("^" + name) })
      .first()
      .click();
  }
  await travel("林间书屋");
  await expect
    .poll(async () => (await read()).observation?.view.room, { timeout: 45000 })
    .toBe("library");
  const library = await read();
  expect(library.observation.title).toContain("林间书屋");
  expect(library.observation.view.hint).toBeTruthy();
  await page.getByRole("button", { name: "书屋活动", exact: true }).click();
  await page.getByRole("button", { name: "读书", exact: true }).click();
  await page.locator(".shelf-book").filter({ hasText: "学而" }).first().click();
  const line = page.locator(".reader-page p").first();
  await line.click();
  const selected = await line.innerText();
  await expect
    .poll(async () => (await read()).observation?.view.hint)
    .toContain(selected.slice(0, 12));
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await expect
    .poll(async () => (await read()).observation?.title)
    .toContain("第2页");
  const shelf = page.getByRole("dialog", { name: "林间书屋的书架" });
  await shelf.getByRole("button", { name: "书架", exact: true }).click();
  await shelf
    .locator(".shelf-book")
    .filter({ hasText: "千字文" })
    .first()
    .click();
  const secondLine = shelf.locator(".reader-page p").nth(1);
  await secondLine.click();
  const expectedLine = await secondLine.innerText();
  await expect
    .poll(async () => (await read()).observation?.view.hint)
    .toContain(expectedLine);
  await page.getByRole("button", { name: "合上书架" }).click();
  await expect
    .poll(async () => (await read()).observation?.view.spot ?? "")
    .not.toContain("第2页");
  let attempts = 0,
    blocked = true;
  await page.route("**/guided/island/*/events", (route) => {
    attempts++;
    return blocked ? route.abort() : route.continue();
  });
  await expect.poll(() => attempts).toBeGreaterThanOrEqual(2);
  await travel("恐龙公园");
  await expect(page).toHaveURL(/dinosaur/);
  blocked = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect
    .poll(async () => (await read()).observation?.view.room, { timeout: 45000 })
    .toBe("dinosaur");
  await travel("外围探索");
  await expect
    .poll(async () => (await read()).observation?.view.area, { timeout: 45000 })
    .toBe("wilderness");
  await travel("主岛");
  await expect
    .poll(async () => (await read()).observation?.source, { timeout: 45000 })
    .toBe("主岛");
  await page.getByRole("button", { name: "岛上向导", exact: true }).click();
  await panel.getByRole("button", { name: "停止跟随" }).click();
  await expect.poll(async () => (await read()).observation).toBeNull();
  const guide = page.getByRole("button", { name: "岛上向导", exact: true });
  await page.reload();
  await guide.click();
  await expect(panel.getByRole("button", { name: "停止跟随" })).toHaveCount(0);
  await panel.getByRole("button", { name: "已配对，跟随此窗口" }).click();
  await expect
    .poll(async () => (await read()).observation?.view.area, { timeout: 45000 })
    .toBeTruthy();

  // A duplicate tab inherits sessionStorage, but must not publish until asked.
  const [copy] = await Promise.all([
    page.waitForEvent("popup"),
    page.evaluate(() => { window.open("/books", "_blank"); }),
  ]);
  const copyGuide = copy.getByRole("button", { name: "岛上向导", exact: true });
  await copyGuide.click();
  const copyDialog = copy.getByRole("dialog", { name: "岛上向导" });
  await expect(copyDialog.getByRole("button", { name: "已配对，跟随此窗口" })).toBeVisible();
  // Simulate the original tab losing its network before the other takes over.
  await page.route("**/guided/island/*/events", (route) => route.abort());
  await copyDialog.getByRole("button", { name: "已配对，跟随此窗口" }).click();
  await expect.poll(async () => (await read()).observation?.view.spot).toBe("书架");

  // An old window cannot steal the new source by reloading its saved lease.
  await page.unroute("**/guided/island/*/events");
  await page.reload();
  await guide.click();
  await expect(panel.getByText("跟随已切换窗口或配对已到期，请检查连接。")).toBeVisible();
  await page.reload();
  await guide.click();
  await expect(panel.getByRole("button", { name: "已配对，跟随此窗口" })).toBeVisible();
  await copy.close();
});

test("迎客灯旅程跟随、刷新、保存及真实家园摆放", async ({ page }) => {
  test.slow();
  const headers = { origin: game };
  const login = await page.request.post(game + "/api/auth/development", {
    headers,
    data: { name: "view-" + randomUUID().slice(0, 8) },
  });
  expect(login.status()).toBe(201);
  const created = await page.request.post(game + "/api/worlds", {
    headers,
    data: { name: "向导浏览器测试", seed: 180 },
  });
  expect(created.status()).toBe(201);
  const world = await created.json();
  const pair = await (
    await page.request.post(game + "/api/guided/devices", { headers, data: {} })
  ).json();
  const read = async () =>
    (
      await page.request.get(game + "/api/guided/island/device", {
        headers: { authorization: "Bearer " + pair.token },
      })
    ).json();
  await page.goto("/island?world=" + world.id);
  await page.getByRole("button", { name: "岛上向导", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "岛上向导" });
  await panel.getByLabel("主岛配对码").fill(pair.code);
  await panel.getByRole("button", { name: "配对并跟随" }).click();
  await expect(panel.getByText("此窗口已开启跟随，进入书屋和其他场景无需再配对。")).toBeVisible();
  await expect
    .poll(async () => (await read()).observation?.view.area, { timeout: 45000 })
    .toBeTruthy();
  expect((await read()).world).toBe(world.id);
  await panel.getByRole("button", { name: "关闭" }).click();
  const press = async (name: RegExp) =>
    page.getByRole("button", { name }).click();
  const shot = async (label: string) => {
    if (process.env.LAMP_SHOTS)
      await page.screenshot({ path: ".local/lamp/" + label + ".png" });
  };
  const view = async () => (await read()).observation?.view;
  await shot("entry");
  await press(/给远方的朋友留一盏灯/);
  await expect(page).toHaveURL(/journey\/lamp/);
  await expect.poll(async () => (await view())?.spot).toBe("小狐狸的来信");
  await shot("intro");
  await press(/给我提示/);
  await expect.poll(async () => (await view())?.hint).toContain("从很远的地方来");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "给我提示" })).toBeVisible();
  await press(/去林间书屋/);
  await press(/人不知而不愠/);
  await expect(page.getByText("去做一盏灯")).toHaveCount(0);
  await press(/有朋自远方来/);
  await expect
    .poll(async () => (await view())?.reading)
    .toEqual({ book: "lunyu-xueer", page: 1 });
  await shot("page");
  await press(/去做一盏灯/);
  await press(/薄荷青/);
  await press(/看看夜晚/);
  await page.reload();
  await expect.poll(async () => (await view())?.spot).toContain("薄荷青");
  await shot("night2");
  await press(/带回主岛/);
  await shot("map2");
  await press(/家门口/);
  await press(/换到小狐狸/);
  await expect.poll(async () => (await view())?.hint).toContain("树挡住");
  await press(/再试试右边路口/);
  await expect.poll(async () => (await view())?.hint).toContain("右边能看到");
  await shot("fork2");
  await press(/放在家门口/);
  await expect(page.getByText(/门前亮了/)).toBeVisible();
  await press(/放在右边路口/);
  await expect.poll(async () => (await view())?.spot).toContain("到家");
  const items = async () =>
    (await (await page.request.get("/api/creations")).json()).items;
  expect(await items()).toHaveLength(0);
  await shot("finish2");
  // Simulate a response lost after the database committed the creation.
  let sent = false;
  await page.route("**/api/creations", async (route) => {
    if (sent || route.request().method() !== "POST") return route.continue();
    sent = true;
    const response = await route.fetch();
    expect(response.ok()).toBeTruthy();
    return route.abort();
  });
  await press(/保存迎客灯/);
  await expect(page.getByRole("alert")).toContainText("保存未确认");
  await page.reload();
  await press(/保存迎客灯/);
  await expect(page.getByRole("region", { name: "摆放造物" })).toContainText(
    "薄荷青迎客灯",
  );
  await expect.poll(async () => (await view())?.spot).toBe("摆放小灯");
  expect(await items()).toHaveLength(1);
  const saved = async () =>
    (await (await page.request.get("/api/worlds")).json()).find(
      (w: { id: string }) => w.id === world.id,
    )?.snapshot.creations ?? [];
  expect(await saved()).toHaveLength(0);
  await pickCreationGround(page);
  await press(/确认摆放造物/);
  await expect.poll(async () => (await saved()).length).toBe(1);
  expect((await saved())[0].blueprint.parts.at(-1).light.color).toEqual(
    "#87f5cc",
  );
});
