import { performance } from "node:perf_hooks";
import { cpus, platform, arch } from "node:os";
import { writeFile } from "node:fs/promises";
import {
  PhysicsRuntime,
  initializePhysics,
  createPlayground,
  officialPhysicsObjects,
} from "../open/packages/physics-core/dist/index.js";
const unit = officialPhysicsObjects().find((d) => d.id === "core:block"),
  template = createPlayground(),
  cases = [];
const identity = { x: 0, y: 0, z: 0, w: 1 };
const percentile = (samples, p) =>
  [...samples].sort((a, b) => a - b)[Math.floor(samples.length * p)];
await initializePhysics();
for (const pattern of ["solid", "checkerboard"])
  for (const merged of [false, true]) {
    const startScene = structuredClone(template);
    startScene.objects = startScene.objects.filter(
      (o) => o.definitionId === "core:floor",
    );
    startScene.definitions = startScene.definitions.filter((d) =>
      ["core:floor", "core:box"].includes(d.id),
    );
    startScene.bounds = {
      min: { x: -24, y: -5, z: -24 },
      max: { x: 24, y: 40, z: 24 },
    };
    startScene.definitions.find(
      (d) => d.id === "core:floor",
    ).parts[0].shape.halfExtents = { x: 24, y: 0.5, z: 24 };
    const definition = {
      ...unit,
      id: merged ? "core:block" : "bench:unmerged-block",
    };
    startScene.definitions.push(definition);
    const blocks = [];
    let n = 0;
    for (let y = 0; y < (pattern === "solid" ? 12 : 8); y++)
      for (
        let z = pattern === "solid" ? -10 : -16;
        z < (pattern === "solid" ? 11 : 16);
        z++
      )
        for (
          let x = pattern === "solid" ? -8 : -16;
          x < (pattern === "solid" ? 8 : 16);
          x++
        ) {
          if (pattern === "checkerboard" && (x + y + z) & 1) continue;
          if (blocks.length === 4032) continue;
          blocks.push({
            id: `10000000-0000-4000-8000-${String(n++).padStart(12, "0")}`,
            definitionId: definition.id,
            definitionVersion: 1,
            position: { x, y: y + 0.5, z },
            rotation: identity,
          });
        }
    startScene.objects.push(...blocks);
    for (let i = 0; i < 32; i++)
      startScene.objects.push({
        id: `20000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        definitionId: "core:box",
        definitionVersion: 1,
        position: {
          x: -7 + (i % 8) * 2,
          y: 15 + Math.floor(i / 8),
          z: -6 + Math.floor(i / 8) * 4,
        },
        rotation: identity,
      });
    const init = performance.now(),
      runtime = await PhysicsRuntime.create(startScene),
      creationMs = performance.now() - init;
    try {
      const players = Array.from({ length: 4 }, (_, i) =>
        runtime.createCharacter(`p${i}`, {
          x: -6 + i * 4,
          y: pattern === "solid" ? 13 : 9,
          z: 8,
        }),
      );
      const samples = [];
      for (let tick = 0; tick < 720; tick++) {
        if (tick % 60 === 0)
          for (const body of runtime.bodies.values())
            if (body.isDynamic())
              body.applyImpulse({ x: 0.1, y: 0.3, z: 0.02 }, true);
        const start = performance.now();
        runtime.step((dt) =>
          players.forEach((p, i) =>
            p.step({ x: Math.sin(tick / 60 + i) * 0.3, z: 0, jump: false }, dt),
          ),
        );
        if (tick >= 120) samples.push(performance.now() - start);
      }
      const target = blocks.find(
          (o) => o.position.y === (pattern === "solid" ? 11.5 : 7.5),
        ),
        edits = [];
      for (let i = 0; i < 30; i++) {
        const without = {
            ...runtime.scene,
            objects: runtime.scene.objects.filter((o) => o.id !== target.id),
          },
          before = performance.now();
        runtime.applyLayout(without, target.id);
        const restored = {
          ...runtime.scene,
          objects: [...runtime.scene.objects, target],
        };
        runtime.validatePlacement(target, definition);
        runtime.applyLayout(restored, target.id);
        edits.push(performance.now() - before);
      }
      cases.push({
        pattern,
        merged,
        blocks: blocks.length,
        dynamicBodies: 32,
        players: 4,
        physicalRigidBodies: runtime.world.bodies.len(),
        physicalColliders: runtime.world.colliders.len(),
        chunkStats: runtime.blockStats,
        creationMs,
        stepP50Ms: percentile(samples, 0.5),
        stepP95Ms: percentile(samples, 0.95),
        stepP99Ms: percentile(samples, 0.99),
        editPairP95Ms: percentile(edits, 0.95),
      });
    } finally {
      runtime.dispose();
    }
  }
const result = {
  at: new Date().toISOString(),
  node: process.version,
  platform: platform(),
  arch: arch(),
  cpu: cpus()[0]?.model,
  rapier: "0.19.2",
  scope:
    "Local core only, WASM initialization excluded: 4032 construction blocks, 32 dynamic boxes, 4 capsules, 120 warm-up + 600 sampled ticks. Edit pair removes/restores one top block and validates its placement; excludes schema cloning, rendering, transport, worker IPC and database. Unmerged comparison uses the same shapes with a different definition id. Not a production or real-device capacity claim.",
  cases,
};
await writeFile(
  process.argv[2] ?? ".local/physics-block-benchmark.json",
  JSON.stringify(result, null, 2) + "\n",
);
console.log(JSON.stringify(result, null, 2));
