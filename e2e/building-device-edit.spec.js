import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";

for (const kind of ["sign", "nameplate"]) {
  const label = kind === "sign" ? "告示牌" : "命名牌";
  const payloadFor = (text) =>
    kind === "sign"
      ? { kind, lines: [text, "", "", ""] }
      : { kind, name: text };
  const inputText = (text) => (kind === "sign" ? `${text}\n\n\n` : text);
  test(`${kind}: remote updates and conflicting drafts across reload`, async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      baseURL,
      viewport: { width: 1440, height: 1000 },
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const api = async (method, path, data) => {
      const r = await context.request.fetch(`/api${path}`, {
        method,
        data,
        headers: { origin: baseURL },
      });
      expect(r.ok(), await r.text()).toBe(true);
      return r.json();
    };
    const capabilities = ["constructionV1", "devicesV1", "sceneContentV1"];
    try {
      await api("POST", "/auth/development", {
        name: `sign_sync_${randomUUID().slice(0, 8)}`,
      });
      const parent = await api("POST", "/worlds", { seed: 20261017 });
      let room = await api("POST", `/worlds/${parent.id}/scenes/library`, {});
      const deviceId = randomUUID();
      const lease = await api("POST", `/worlds/${room.id}/lease`, { deviceId });
      const sign = {
        id: randomUUID(),
        definitionId: `island:${kind}`,
        definitionVersion: 1,
        dataVersion: 1,
        placement: {
          state: "placed",
          x: 20,
          y: 0,
          z: -18,
          rotation: 0,
          support: { type: "ground" },
        },
        payload: payloadFor("初始告示"),
      };
      room = await api("PUT", `/worlds/${room.id}`, {
        baseRevision: room.revision,
        deviceId,
        leaseToken: lease.token,
        idempotencyKey: randomUUID(),
        capabilities,
        operations: [
          ...room.snapshot.entities
            .filter((e) => e.x > 9 && e.x < 33 && e.z > -25 && e.z < -1)
            .map((e) => ({ op: "remove", id: e.id })),
          { op: "device.put", expected: null, device: sign },
        ],
      });
      await context.addInitScript(
        (id) => sessionStorage.setItem("island-device", id),
        deviceId,
      );
      await page.goto(`/library?world=${parent.id}`);
      const open = async () => {
        await page.locator(`[data-device-id="${sign.id}"]`).click();
        await expect(page.getByRole("dialog", { name: label })).toBeVisible();
      };
      const panel = page.getByRole("dialog", { name: label });
      const input = panel.getByRole("textbox");
      const remote = async (text) => {
        const current = await api("GET", `/worlds/${room.id}`);
        const before = current.snapshot.devices.find((d) => d.id === sign.id);
        return api("PUT", `/worlds/${room.id}`, {
          baseRevision: current.revision,
          deviceId: randomUUID(),
          idempotencyKey: randomUUID(),
          capabilities,
          operations: [
            {
              op: "device.put",
              expected: before,
              device: {
                ...before,
                payload: payloadFor(text),
              },
            },
          ],
        });
      };
      await open();
      await expect(input).toHaveValue(inputText("初始告示"));
      await remote("云端第一次更新");
      // A clean editor should reflect an arriving world update without reopening.
      await expect(input).toHaveValue(inputText("云端第一次更新"), {
        timeout: 15000,
      });
      await input.fill("本机未提交文字");
      await remote("另一台设备的文字");
      await expect(panel.getByRole("alert")).toContainText("其他设备");
      await expect(input).toHaveValue("本机未提交文字");
      await expect(
        panel.getByRole("button", { name: "保存修改", exact: true }),
      ).toBeDisabled();
      await page.reload();
      await open();
      await expect(input).toHaveValue("本机未提交文字");
      await expect(panel.getByRole("alert")).toContainText("另一台设备的文字");
      await panel
        .getByRole("button", { name: "以当前文字为基准继续编辑", exact: true })
        .click();
      await input.fill("两边合并后的文字");
      await panel
        .getByRole("button", { name: "保存修改", exact: true })
        .click();
      await expect
        .poll(async () => {
          const w = await api("GET", `/worlds/${room.id}`);
          const p = w.snapshot.devices.find((d) => d.id === sign.id).payload;
          return p.kind === "sign" ? p.lines[0] : p.name;
        })
        .toBe("两边合并后的文字");
      await page.reload();
      await open();
      await expect(input).toHaveValue(inputText("两边合并后的文字"));
      await expect(panel.getByRole("alert")).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
