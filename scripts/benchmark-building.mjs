import os from "node:os";
import { chromium } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { writeFile, mkdir } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import pg from "pg";
import {
  removalError,
  readCells,
} from "../open/packages/world-core/dist/index.js";
// Run only with scripts/building-test-server.mjs (explicit *_test database).
if (
  !process.env.TEST_DATABASE_URL ||
  !new URL(process.env.TEST_DATABASE_URL).pathname.endsWith("_test")
)
  throw Error("Explicit test database required");
const origin = "http://127.0.0.1:5193",
  browser = await chromium.launch({ channel: "chrome", headless: true });
const cycleCount = Number(process.env.BUILDING_BENCH_CYCLES ?? 20);
if (!Number.isInteger(cycleCount) || cycleCount < 20 || cycleCount > 100)
  throw Error("BUILDING_BENCH_CYCLES must be an integer from 20 to 100");
const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
const historySize = async (id) => {
  const result = {};
  for (const [name, table, column, bytes] of [
    [
      "checkpoints",
      "world_revisions",
      "world_id",
      "octet_length(snapshot::text)+coalesce(octet_length(operations::text),0)",
    ],
    [
      "layoutReceipts",
      "idempotency_records",
      "world_id",
      "octet_length(result::text)",
    ],
    [
      "contentHistory",
      "scene_content_revisions",
      "scene_world_id",
      "coalesce(octet_length(before_value::text),0)+octet_length(command::text)",
    ],
    [
      "contentReceipts",
      "scene_content_operations",
      "scene_world_id",
      "octet_length(result::text)",
    ],
  ]) {
    const r = (
      await pool.query(
        `SELECT count(*)::int AS rows, coalesce(sum(${bytes}),0)::bigint AS bytes FROM ${table} WHERE ${column}=$1`,
        [id],
      )
    ).rows[0];
    result[name] = { rows: r.rows, uncompressedJsonBytes: Number(r.bytes) };
  }
  return result;
};
const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  }),
  page = await context.newPage(),
  saveTimes = [],
  requestBytes = [];
const api = async (method, path, data) => {
  const r = await context.request.fetch(origin + "/api" + path, {
    method,
    data,
    headers: { origin },
  });
  if (!r.ok()) throw Error(await r.text());
  return r.json();
};
const percentile = (a, p) =>
  a.slice().sort((a, b) => a - b)[
    Math.min(a.length - 1, Math.floor(a.length * p))
  ];
try {
  await api("POST", "/auth/development", {
    name: "benchmark_" + randomUUID().slice(0, 8),
  });
  const parent = await api("POST", "/worlds", {
    name: "4096/64/1000 性能测试",
    seed: 20261017,
  });
  let room = await api("POST", `/worlds/${parent.id}/scenes/library`, {});
  const deviceId = randomUUID(),
    lease = await api("POST", `/worlds/${room.id}/lease`, { deviceId });
  const save = async (operations) => {
    const data = {
        baseRevision: room.revision,
        deviceId,
        idempotencyKey: randomUUID(),
        leaseToken: lease.token,
        capabilities: ["constructionV1", "devicesV1", "sceneContentV1"],
        operations,
      },
      start = performance.now();
    room = await api("PUT", `/worlds/${room.id}`, data);
    saveTimes.push(performance.now() - start);
    requestBytes.push(Buffer.byteLength(JSON.stringify(data)));
  };
  await context.addInitScript(
    (id) => sessionStorage.setItem("island-device", id),
    deviceId,
  );
  const url = "/library?buildingCheck=1&world=" + parent.id;
  await page.goto(origin + url);
  await page.waitForFunction(
    async () =>
      !!(await import("/src/building/diagnostics.ts")).buildingDiagnostics
        .project,
  );
  await page.getByRole("button", { name: "建造", exact: true }).click();
  await page.waitForTimeout(2500);
  const sample = async () => {
    await page.evaluate(async () => {
      (
        await import("/src/building/diagnostics.ts")
      ).buildingDiagnostics.frameMs = [];
    });
    await page.waitForTimeout(5000);
    return page.evaluate(async () => {
      const p = (await import("/src/building/diagnostics.ts"))
        .buildingDiagnostics;
      return { frames: p.frameMs, memory: p.memory };
    });
  };
  const baseline = await sample();
  await save(
    room.snapshot.entities
      .filter(
        (e) =>
          e.x > 9 &&
          e.x < 33 &&
          e.z > -25 &&
          e.z < -1 &&
          !removalError(room.snapshot, e.id),
      )
      .map((e) => ({ op: "remove", id: e.id })),
  );
  const operations = [];
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 18; x++)
      for (let z = 0; z < 18; z++)
        if (y < 11 || y === 15 || (y >= 11 && y < 15 && x < 13 && z < 4))
          operations.push({
            op: "block.set",
            cell: { x, y, z },
            expected: null,
            value: {
              definitionId:
                x % 3 === 0
                  ? "island:glass"
                  : x % 3 === 1
                    ? "island:wood"
                    : "island:stone",
              definitionVersion: 1,
              rotation: 0,
            },
          });
  if (operations.length !== 4096) throw Error("Wrong fixture");
  for (let i = 0; i < operations.length; i += 256)
    await save(operations.slice(i, i + 256));
  const devices = Array.from({ length: 64 }, (_, i) => ({
    id: randomUUID(),
    definitionId: "island:bookshelf",
    definitionVersion: 1,
    dataVersion: 1,
    placement: {
      state: "placed",
      x: 13 + (i % 8) * 2,
      y: 16,
      z: -21 + Math.floor(i / 8) * 2,
      rotation: 0,
      support: {
        type: "blockTop",
        x: 1 + (i % 8) * 2,
        y: 15,
        z: 1 + Math.floor(i / 8) * 2,
      },
    },
    payload: { kind: "bookshelf", collectionId: randomUUID() },
  }));
  await save(
    devices.map((device) => ({ op: "device.put", expected: null, device })),
  );
  for (let start = 0; start < 1000; start += 10) {
    const commands = [];
    for (let i = start; i < start + 10; i++) {
      const id = randomUUID();
      commands.push(
        { op: "document.create", id, kind: "notebook", title: "性能作品 " + i },
        {
          op: "entry.add",
          id: randomUUID(),
          documentId: id,
          expectedRevision: 1,
          text: "内容与场景渲染分离。".repeat(20),
        },
      );
    }
    await api("POST", `/worlds/${room.id}/content/commands`, {
      deviceId,
      idempotencyKey: randomUUID(),
      commands,
    });
  }
  const contentRequests = [];
  page.on("request", (r) => {
    if (/\/documents|\/entries/.test(r.url())) contentRequests.push(r.url());
  });
  await page.reload();
  await page.waitForFunction(
    async () =>
      !!(await import("/src/building/diagnostics.ts")).buildingDiagnostics
        .project,
  );
  await page.getByRole("button", { name: "建造", exact: true }).click();
  await page.waitForTimeout(2500);
  const loaded = await sample();
  const historyBeforeEdit = await historySize(room.id);
  if (contentRequests.length) throw Error("Scene preloaded document bodies");
  await page.screenshot({ path: ".local/building-capacity.png" });
  await page.evaluate(() => {
    window.__buildingLongTasks = [];
    window.__buildingObserver = new PerformanceObserver((list) =>
      window.__buildingLongTasks.push(
        ...list.getEntries().map((e) => e.duration),
      ),
    );
    window.__buildingObserver.observe({ type: "longtask", buffered: false });
  });
  await page.getByRole("button", { name: "铲子", exact: true }).click();
  const roofPoint = await page.evaluate(async () =>
    (await import("/src/building/diagnostics.ts")).buildingDiagnostics.project(
      29.5,
      16.01,
      -4.5,
    ),
  );
  await page.locator(".scene canvas").click({ position: roofPoint, force: true });
  await page.getByRole("button", { name: "确认整理", exact: true }).click();
  await page.waitForTimeout(2500);
  const editLongTasks = await page.evaluate(() => {
    window.__buildingObserver.disconnect();
    return window.__buildingLongTasks;
  });
  await page.getByLabel("撤销修改").click();
  await page.waitForTimeout(2500);
  await page.getByRole("button", { name: "建造", exact: true }).click();
  const historyAfterEdit = await historySize(room.id);
  const cdp = await context.newCDPSession(page),
    cycles = [];
  await cdp.send("HeapProfiler.enable");
  for (let i = 0; i < cycleCount; i++) {
    await page.getByRole("button", { name: "返回主岛", exact: true }).click();
    await page.waitForTimeout(200);
    await page.evaluate((path) => {
      history.pushState({}, "", path);
      dispatchEvent(new PopStateEvent("popstate"));
    }, url);
    await page.getByRole("button", { name: "建造", exact: true }).waitFor();
    await page.getByRole("button", { name: "建造", exact: true }).click();
    await page.waitForTimeout(1200);
    await page.waitForFunction(
      async () =>
        (await import("/src/building/diagnostics.ts")).buildingDiagnostics
          .memory.geometries > 100,
    );
    await cdp.send("HeapProfiler.collectGarbage");
    const counters = await cdp.send("Memory.getDOMCounters"),
      heap = await cdp.send("Runtime.getHeapUsage"),
      gpu = await page.evaluate(
        async () =>
          (await import("/src/building/diagnostics.ts")).buildingDiagnostics
            .memory,
      );
    cycles.push({ cycle: i + 1, ...counters, heapBytes: heap.usedSize, gpu });
  }
  // Let completed fetch timeout signals and transient dev allocations expire.
  await page.waitForTimeout(13000);
  await cdp.send("HeapProfiler.collectGarbage");
  const idleHeap = await cdp.send("Runtime.getHeapUsage");
  const historyAfterCycles = await historySize(room.id);
  if (JSON.stringify(historyAfterEdit) !== JSON.stringify(historyAfterCycles))
    throw Error("Scene navigation unexpectedly wrote history");
  const summarize = (s) => ({
    medianMs: percentile(s.frames, 0.5),
    p95Ms: percentile(s.frames, 0.95),
    frames: s.frames.length,
    ...s.memory,
  });
  const result = {
    environment: {
      platform: process.platform,
      arch: process.arch,
      browser: await browser.version(),
      headless: true,
      cpu: os.cpus()[0]?.model,
      memoryGiB: os.totalmem() / 1024 ** 3,
      devicePixelRatio: await page.evaluate(() => devicePixelRatio),
      view: "建造俯瞰，全场景",
      viewport: "1440x1000",
      seed: 20261017,
    },
    counts: {
      blocks: readCells(room.snapshot.construction).size,
      devices: devices.length,
      documents: 1000,
    },
    baseline: summarize(baseline),
    loaded: summarize(loaded),
    layoutSave: {
      p95Ms: percentile(saveTimes, 0.95),
      maxRequestBytes: Math.max(...requestBytes),
      snapshotBytes: Buffer.byteLength(JSON.stringify(room.snapshot)),
      samples: saveTimes.length,
    },
    history: {
      beforeEdit: historyBeforeEdit,
      afterRemoveAndUndo: historyAfterEdit,
      afterCycles: historyAfterCycles,
    },
    initialContentRequests: contentRequests,
    cycles,
    cycleCount,
    editLongTasksMs: editLongTasks,
    maxEditLongTaskMs: Math.max(0, ...editLongTasks),
    idleHeapBytes: idleHeap.usedSize,
    realMobile: "not tested",
  };
  await mkdir(".local", { recursive: true });
  await writeFile(
    ".local/building-benchmark.json",
    JSON.stringify(result, null, 2),
  );
  console.log(
    JSON.stringify({
      baseline: result.baseline,
      loaded: result.loaded,
      save: result.layoutSave,
      first: cycles[0],
      last: cycles.at(-1),
      maxEditLongTaskMs: Math.max(0, ...editLongTasks),
      idleHeapBytes: idleHeap.usedSize,
    }),
  );
} finally {
  await browser.close();
  await pool.end();
}
