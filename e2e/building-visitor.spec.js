import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { startDecorating } from "./creation-helpers.ts";
test("four device labels open; visitors see published text only; revoked links stop content reads", async ({
  browser,
  baseURL,
}) => {
  const origin = baseURL;
  const host = await browser.newContext({
      baseURL: origin,
      viewport: { width: 1440, height: 1000 },
    }),
    guest = await browser.newContext({
      baseURL: origin,
      viewport: { width: 1440, height: 1000 },
    }),
    page = await host.newPage(),
    visitor = await guest.newPage();
  const errors = [];
  for (const surface of [page, visitor]) {
    surface.on("pageerror", (e) => errors.push(e.message));
    surface.on("console", (message) => {
      if (
        message.type() === "error" &&
        /unmount a root|removeChild|页面渲染失败/.test(message.text())
      )
        errors.push(message.text());
    });
  }
  const api = async (context, method, path, data) => {
    const r = await context.request.fetch("/api" + path, {
      method,
      data,
      headers: { origin },
    });
    expect(r.ok(), await r.text()).toBe(true);
    return r.json();
  };
  try {
    await api(host, "POST", "/auth/development", {
      name: "devices_" + randomUUID().slice(0, 8),
    });
    await api(guest, "POST", "/auth/development", {
      name: "visitor_" + randomUUID().slice(0, 8),
    });
    const parent = await api(host, "POST", "/worlds", { seed: 20261017 }),
      room = await api(host, "POST", `/worlds/${parent.id}/scenes/library`, {}),
      deviceId = randomUUID(),
      lease = await api(host, "POST", `/worlds/${room.id}/lease`, { deviceId });
    const collectionId = randomUUID(),
      devices = [
        ["bookshelf", 14, -18, { kind: "bookshelf", collectionId }],
        [
          "sign",
          20,
          -18,
          { kind: "sign", lines: ["请慢慢走", "欢迎读书", "", ""] },
        ],
        ["nameplate", 25, -18, { kind: "nameplate", name: "小屋一号" }],
        ["display-case", 25, -8, { kind: "displayCase", itemRef: null }],
      ].map(([kind, x, z, payload]) => ({
        id: randomUUID(),
        definitionId: "island:" + kind,
        definitionVersion: 1,
        dataVersion: 1,
        placement: {
          state: "placed",
          x,
          y: 0,
          z,
          rotation: 0,
          support: { type: "ground" },
        },
        payload,
      }));
    await api(host, "PUT", `/worlds/${room.id}`, {
      baseRevision: room.revision,
      deviceId,
      idempotencyKey: randomUUID(),
      leaseToken: lease.token,
      capabilities: ["constructionV1", "devicesV1", "sceneContentV1"],
      operations: [
        ...room.snapshot.entities
          .filter((e) => e.x > 9 && e.x < 33 && e.z > -25 && e.z < -1)
          .map((e) => ({ op: "remove", id: e.id })),
        ...devices.map((device) => ({
          op: "device.put",
          expected: null,
          device,
        })),
      ],
    });
    const doc = randomUUID(),
      draft = randomUUID();
    await api(host, "POST", `/worlds/${room.id}/content/commands`, {
      deviceId,
      idempotencyKey: randomUUID(),
      commands: [
        { op: "document.create", id: doc, kind: "note", title: "分享给朋友" },
        {
          op: "entry.add",
          id: randomUUID(),
          documentId: doc,
          expectedRevision: 1,
          text: "可以阅读的正文",
        },
        { op: "document.shelve", id: doc, collectionId, expectedRevision: 1 },
        { op: "document.create", id: draft, kind: "note", title: "私人草稿" },
      ],
    });
    await host.addInitScript(
      (id) => sessionStorage.setItem("island-device", id),
      deviceId,
    );
    await page.goto("/library?world=" + parent.id);
    await startDecorating(page);
    await page.getByRole("navigation", { name: "场景编辑工具" }).getByRole("button", { name: "建造", exact: true }).click();
    await expect(page.locator(".device-label-layer button")).toHaveCount(4);
    await page.getByRole("button", { name: "告示牌", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "告示牌" })).toBeVisible();
    await page
      .getByLabel("告示 · 四行，每行 24 字")
      .fill("<b>纯文字</b>\n第二行");
    await page.getByRole("button", { name: "保存修改", exact: true }).click();
    await page.getByLabel("关闭装置面板").click();
    await expect
      .poll(
        async () => {
          const w = await api(host, "GET", `/worlds/${room.id}`);
          return w.snapshot.devices.find(
            (d) => d.definitionId === "island:sign",
          ).payload.lines[0];
        },
        { timeout: 10000 },
      )
      .toBe("<b>纯文字</b>");
    const share = await api(host, "PUT", `/worlds/${parent.id}/sharing`, {
      sharing: "link",
    });
    await visitor.goto(`/visit/${parent.id}/library?t=${share.shareToken}`);
    await expect(page.locator(".name-tag")).toHaveCount(1);
    await expect(visitor.locator(".name-tag")).toHaveCount(1);
    await visitor
      .getByRole("button", { name: "书屋装置", exact: true })
      .click();
    await visitor.getByLabel("选择装置").selectOption(devices[1].id);
    await expect(visitor.getByRole("dialog", { name: "告示牌" })).toContainText(
      "<b>纯文字</b>",
    );
    await expect(visitor.getByRole("button", { name: "保存修改" })).toHaveCount(
      0,
    );
    await visitor.getByLabel("关闭装置面板").click();
    await visitor
      .getByRole("button", { name: "书屋装置", exact: true })
      .click();
    await visitor.getByRole("button", { name: /分享给朋友.*已上架/ }).click();
    await expect(visitor.locator(".scene-content-panel")).toContainText(
      "可以阅读的正文",
    );
    await expect(visitor.locator(".scene-content-panel")).not.toContainText(
      "私人草稿",
    );
    await expect(
      visitor.getByRole("button", { name: "新建", exact: true }),
    ).toHaveCount(0);
    await api(host, "PUT", `/worlds/${parent.id}/sharing`, {
      sharing: "private",
    });
    await expect(
      visitor.getByText("可以阅读的正文", { exact: true }),
    ).toHaveCount(0, { timeout: 15000 });
    // Close the bookcase before using the scene navigation behind its modal.
    await visitor.getByLabel("关闭装置面板").click();
    await visitor.getByRole("link", { name: "回到岛上", exact: true }).click();
    await expect(page.locator(".name-tag")).toHaveCount(0);
    await expect(visitor.locator(".name-tag")).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await host.close();
    await guest.close();
  }
});
