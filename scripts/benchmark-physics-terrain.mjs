import { performance } from "node:perf_hooks";
import { cpus, platform, arch } from "node:os";
import { writeFile } from "node:fs/promises";
import {
  PhysicsRuntime,
  createPhysicsScene,
  initializePhysics,
  officialPhysicsObjects,
} from "../open/packages/physics-core/dist/index.js";

await initializePhysics();
const scene = createPhysicsScene("building-yard");
scene.bounds = {
  min: { x: 0, y: -20, z: 0 },
  max: { x: 1024, y: 128, z: 1024 },
};
scene.spawn = { x: 20, y: 8, z: 20 };
scene.terrain = Array.from({ length: 15 }, (_, i) => {
  const x = (i % 4) * 256,
    z = Math.floor(i / 4) * 256;
  return {
    id: `tile-${i}`,
    origin: { x, y: 0, z },
    columns: 64,
    rows: 64,
    step: 4,
    heights: Array.from(
      { length: 4225 },
      (_, j) =>
        2 +
        Math.sin((x + (j % 65) * 4) / 40) *
          Math.cos((z + Math.floor(j / 65) * 4) / 40),
    ),
    material: "stone",
    color: "#aabbcc",
  };
});
const box = officialPhysicsObjects().find((d) => d.id === "core:box");
scene.definitions = [box];
scene.objects = Array.from({ length: 32 }, (_, i) => ({
  id: `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`,
  definitionId: box.id,
  definitionVersion: box.version,
  position: {
    x: 10 + (i % 8) * 2,
    y: 8 + Math.floor(i / 8),
    z: 10 + Math.floor(i / 8) * 3,
  },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
}));
const percentile = (a, p) =>
  [...a].sort((a, b) => a - b)[Math.floor(a.length * p)];
const start = performance.now(),
  runtime = await PhysicsRuntime.create(scene),
  creationMs = performance.now() - start;
const players = Array.from({ length: 4 }, (_, i) =>
  runtime.createCharacter(`p${i}`, { x: 10 + i * 4, y: 6, z: 30 }),
);
const samples = [],
  placement = [];
try {
  for (let tick = 0; tick < 720; tick++) {
    if (tick % 60 === 0)
      for (const body of runtime.bodies.values())
        body.applyImpulse({ x: 0.1, y: 0.3, z: 0 }, true);
    const at = performance.now();
    runtime.step((dt) =>
      players.forEach((p) =>
        p.step(
          { x: Math.sin(tick / 90) * 0.4, z: 0, jump: tick % 120 === 0 },
          dt,
        ),
      ),
    );
    if (tick >= 120) samples.push(performance.now() - at);
  }
  for (let i = 0; i < 100; i++) {
    const at = performance.now();
    runtime.validatePlacement(
      { ...scene.objects[0], position: { x: 50, y: 6, z: 50 } },
      box,
    );
    placement.push(performance.now() - at);
  }
} finally {
  runtime.dispose();
}
const memory = [];
// Includes creation/destruction of WASM terrain, bodies, character controllers and event queues.
for (let cycle = 1; cycle <= 60; cycle++) {
  const room = await PhysicsRuntime.create(scene);
  const p = room.createCharacter("lifecycle");
  for (let tick = 0; tick < 3; tick++)
    room.step((dt) => p.step({ x: 0, z: 0, jump: false }, dt));
  room.dispose();
  if ([5, 20, 40, 60].includes(cycle)) {
    global.gc?.();
    memory.push({ cycle, ...process.memoryUsage() });
  }
}
const result = {
  at: new Date().toISOString(),
  node: process.version,
  platform: platform(),
  arch: arch(),
  cpu: cpus()[0]?.model,
  rapier: "0.19.2",
  fixture: {
    tiles: 15,
    vertices: 63375,
    triangles: 122880,
    dynamicBodies: 32,
    players: 4,
    measuredTicks: 600,
    lifecycleCycles: 60,
  },
  scope:
    "Local headless core, one world; no network, render, database, behaviors or full 4096 static objects. Memory samples are observations, not proof of zero leaks or production capacity.",
  creationMs,
  step: {
    p50Ms: percentile(samples, 0.5),
    p95Ms: percentile(samples, 0.95),
    p99Ms: percentile(samples, 0.99),
    maxMs: Math.max(...samples),
  },
  placement: {
    p95Ms: percentile(placement, 0.95),
    p99Ms: percentile(placement, 0.99),
  },
  forcedGC: typeof global.gc === "function",
  memory,
};
if (process.argv[2])
  await writeFile(process.argv[2], JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));
