import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createPlayground } from "@island/physics-core";
import { physicsCheckpointSchema, physicsFrameSchema } from "@island/contracts";
import { PhysicsWorkerClient } from "../dist/physics/worker-client.js";

test("isolated worker advances authoritative rooms, revokes rights and restores checkpoints", async () => {
  const faults = [],
    frames = [];
  let waiter;
  const worker = new PhysicsWorkerClient({
    frame: (roomId, frame) => {
      frames.push({ roomId, frame });
      waiter?.();
    },
    fault: (...args) => faults.push(args),
  });
  const awaitFrame = (condition) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("frame timeout")), 3000);
      const check = () => {
        if (frames.some(condition)) {
          clearTimeout(timer);
          waiter = undefined;
          resolve();
        }
      };
      waiter = check;
      check();
    });
  try {
    const scene = createPlayground(),
      epoch = randomUUID();
    const initial = physicsFrameSchema.parse(
      await worker.request({
        type: "create",
        roomId: "one",
        scene,
        epoch,
        layoutRevision: 1,
      }),
    );
    assert.equal(initial.tick, 0);
    await worker.request({
      type: "join",
      roomId: "one",
      playerId: "host",
      canInteract: true,
    });
    await worker.request({
      type: "join",
      roomId: "one",
      playerId: "guest",
      canInteract: false,
    });
    await worker.request({
      type: "command",
      roomId: "one",
      playerId: "host",
      command: {
        type: "input",
        layoutRevision: 1,
        sequence: 0,
        x: 1,
        z: 0,
        yaw: 0,
        jump: false,
      },
    });
    await awaitFrame(({ frame }) => frame.tick >= 12);
    const frame = physicsFrameSchema.parse(
      await worker.request({ type: "frame", roomId: "one" }),
    );
    assert.equal(frame.players.length, 2);
    assert.ok(
      frame.players.find((p) => p.id === "host").position.x > scene.spawn.x,
    );
    assert.equal(frame.players.find((p) => p.id === "host").ackInput, 0);
    await worker.request({
      type: "permission",
      roomId: "one",
      playerId: "host",
      canInteract: false,
    });
    await assert.rejects(
      worker.request({
        type: "command",
        roomId: "one",
        playerId: "host",
        command: {
          type: "drop",
          layoutRevision: 1,
          sequence: 1,
          commandId: randomUUID(),
        },
      }),
      { code: "FORBIDDEN" },
    );
    await worker.request({ type: "leave", roomId: "one", playerId: "host" });
    await worker.request({ type: "leave", roomId: "one", playerId: "guest" });
    const checkpoint = physicsCheckpointSchema.parse(
      await worker.request({ type: "checkpoint", roomId: "one", revision: 3 }),
    );
    await worker.request({ type: "close", roomId: "one" });
    const resumed = physicsFrameSchema.parse(
      await worker.request({
        type: "create",
        roomId: "one",
        scene,
        epoch: randomUUID(),
        layoutRevision: 1,
        checkpoint,
      }),
    );
    assert.equal(resumed.tick, checkpoint.tick);
    assert.equal(resumed.bodies.length, checkpoint.states.length);
    for (let n = 0; n < resumed.bodies.length; n++) {
      const actual = resumed.bodies[n],
        saved = checkpoint.states[n];
      assert.equal(actual.id, saved.id);
      assert.deepEqual(actual.position, saved.position);
      // Rapier normalizes the persisted quaternion back into f32 storage.
      for (const axis of ["x", "y", "z", "w"])
        assert.ok(
          Math.abs(actual.rotation[axis] - saved.rotation[axis]) < 1e-6,
        );
      assert.equal(actual.sleeping, saved.sleeping);
    }
    assert.equal(resumed.players.length, 0);
    assert.notEqual(resumed.epoch, epoch);
    assert.deepEqual(faults, []);
    assert.ok(frames.length >= 2);
  } finally {
    await worker.dispose();
  }
  await assert.rejects(worker.request({ type: "frame", roomId: "one" }), {
    code: "UNAVAILABLE",
  });
});

test("worker admission remains bounded under concurrent creates", async () => {
  const worker = new PhysicsWorkerClient({ frame() {}, fault() {} });
  try {
    const scene = createPlayground();
    const results = await Promise.allSettled(
      Array.from({ length: 9 }, (_, n) =>
        worker.request({
          type: "create",
          roomId: `room-${n}`,
          scene,
          epoch: randomUUID(),
          layoutRevision: 1,
        }),
      ),
    );
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 8);
    assert.equal(results.filter((r) => r.status === "rejected").length, 1);
    await worker.request({ type: "close", roomId: "room-0" });
    await worker.request({
      type: "create",
      roomId: "new-room",
      scene,
      epoch: randomUUID(),
      layoutRevision: 1,
    });
  } finally {
    await worker.dispose();
  }
});
