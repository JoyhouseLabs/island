import { performance } from "node:perf_hooks";
import { cpus, platform, arch } from "node:os";
import { writeFile } from "node:fs/promises";
import {
  PhysicsRuntime,
  createPlayground,
  playgroundIds,
} from "../open/packages/physics-core/dist/index.js";
import { PhysicsRoom } from "../open/packages/physics-core/dist/room.js";

const fixture = createPlayground();
const box = fixture.objects.find((o) => o.id === playgroundIds.box);
for (let i = 0; i < 29; i++)
  fixture.objects.push({
    ...box,
    id: `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`,
    position: {
      x: -6 + (i % 7) * 1.6,
      y: 4 + Math.floor(i / 7) * 1.2,
      z: 7 - Math.floor(i / 7) * 1.5,
    },
  });
const cases = [];
for (const count of [1, 4, 8]) {
  const rooms = await Promise.all(
    Array.from({ length: count }, () => PhysicsRuntime.create(fixture)),
  );
  try {
    const samples = [];
    for (let tick = 0; tick < 720; tick++) {
      if (tick % 60 === 0)
        for (const room of rooms)
          for (const body of room.bodies.values())
            if (body.isDynamic())
              body.applyImpulse({ x: 0.1, y: 0.25, z: 0 }, true);
      const start = performance.now();
      for (const room of rooms) room.step();
      if (tick >= 120) samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    cases.push({
      rooms: count,
      dynamicBodiesPerRoom: 32,
      objectsPerRoom: fixture.objects.length,
      p50Ms: samples[Math.floor(samples.length * 0.5)],
      p95Ms: samples[Math.floor(samples.length * 0.95)],
      p99Ms: samples[Math.floor(samples.length * 0.99)],
      maxMs: samples.at(-1),
    });
  } finally {
    rooms.forEach((room) => room.dispose());
  }
}
// The same gradient with four joined players each, driving input commands at
// 15 Hz like a real room: this is the closest local stand-in for the
// production "4 players × 32 dynamic objects per room" budget check.
const playerCases = [];
for (const count of [1, 4, 8]) {
  const rooms = await Promise.all(
    Array.from({ length: count }, (_, index) =>
      PhysicsRoom.create(fixture, `bench-${index}`, 1),
    ),
  );
  try {
    const players = [];
    for (const room of rooms)
      for (let seat = 0; seat < 4; seat++) {
        const playerId = `player-${seat}`;
        room.join(playerId, true, {
          name: `旅者${seat}`,
          avatar: { form: "islander", accent: "#88aa88", hat: "none" },
          revision: 0,
        });
        players.push({ room, playerId, sequence: 0 });
      }
    const samples = [];
    for (let tick = 0; tick < 720; tick++) {
      if (tick % 4 === 0)
        for (const player of players)
          player.room.command(player.playerId, {
            type: "input",
            layoutRevision: 1,
            sequence: player.sequence++,
            x: Math.cos(tick / 24 + player.sequence),
            z: Math.sin(tick / 24 + player.sequence),
            jump: tick % 90 === 0,
            yaw: 0,
          });
      const start = performance.now();
      for (const room of rooms) room.step();
      if (tick >= 120) samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    playerCases.push({
      rooms: count,
      playersPerRoom: 4,
      dynamicBodiesPerRoom: 32,
      p50Ms: samples[Math.floor(samples.length * 0.5)],
      p95Ms: samples[Math.floor(samples.length * 0.95)],
      p99Ms: samples[Math.floor(samples.length * 0.99)],
      maxMs: samples.at(-1),
    });
  } finally {
    rooms.forEach((room) => room.dispose());
  }
}
const result = {
  at: new Date().toISOString(),
  node: process.version,
  platform: platform(),
  arch: arch(),
  cpu: cpus()[0]?.model,
  rapier: "0.19.2",
  fixture:
    "playground plus 29 boxes; periodic impulses; 120 warm-up and 600 measured ticks",
  scope:
    "headless local core only, no network, database or full static-collider budget; not a production capacity claim",
  cases,
  playerFixture:
    "same fixture plus four joined players per room driving inputs at 15 Hz",
  playerCases,
};
if (process.argv[2])
  await writeFile(process.argv[2], JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));
