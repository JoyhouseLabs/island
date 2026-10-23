import { parentPort } from "node:worker_threads";
import { performance } from "node:perf_hooks";
import { PhysicsRoom, PhysicsRoomError } from "@island/physics-core/room";
import type { WorkerRequest, WorkerEvent, RoomOperation } from "./protocol.js";

const port = parentPort;
if (!port) throw new Error("Physics simulation requires a worker thread");
const rooms = new Map<string, { room: PhysicsRoom; framePending: boolean }>();
// A conservative admission ceiling, not a production capacity claim.
const maxRooms = 8;
const send = (event: WorkerEvent) => port.postMessage(event);

async function execute(operation: RoomOperation): Promise<unknown> {
  const id = operation.roomId;
  if (operation.type === "create") {
    if (rooms.has(id)) throw new Error("房间已经存在");
    if (rooms.size >= maxRooms) throw new Error("物理房间容量已满");
    const room = await PhysicsRoom.create(
      operation.scene,
      operation.epoch,
      operation.layoutRevision,
      operation.checkpoint,
    );
    rooms.set(id, { room, framePending: false });
    return room.frame(true);
  }
  const entry = rooms.get(id);
  if (!entry) throw new Error("物理房间不存在");
  const room = entry.room;
  switch (operation.type) {
    case "forage":
      return room.forage(operation.playerId, operation.spotId);
    case "prepareReplacement":
      return room.prepareReplacement(
        operation.commandId,
        operation.expectedRevision,
        operation.scene,
        operation.checkpoint,
      );
    case "prepareEdit":
      return room.prepareEdit(
        operation.commandId,
        operation.expectedRevision,
        operation.operation,
        operation.definition,
      );
    case "commitEdit":
      return room.commitEdit(operation.commandId);
    case "abortEdit":
      room.abortEdit(operation.commandId);
      return null;
    case "join":
      room.join(
        operation.playerId,
        operation.canInteract,
        operation.appearance,
      );
      return room.frame(true);
    case "appearance":
      room.setAppearance(operation.playerId, operation.appearance);
      return null;
    case "leave":
      room.leave(operation.playerId);
      return null;
    case "permission":
      room.setPermission(operation.playerId, operation.canInteract);
      return null;
    case "command":
      return room.command(operation.playerId, operation.command);
    case "frame":
      return room.frame(true);
    case "checkpoint":
      return room.checkpoint(operation.revision);
    case "close":
      room.dispose();
      rooms.delete(id);
      return null;
  }
}

// Serialize async creation and later operations. No two creates can both pass
// the admission limit while WASM initialization is in flight.
let queue = Promise.resolve(),
  queued = 0;
port.on("message", (message: WorkerRequest) => {
  if ("type" in message) {
    const room = rooms.get(message.roomId);
    if (room) room.framePending = false;
    return;
  }
  if (queued >= 256) {
    send({
      type: "error",
      requestId: message.requestId,
      code: "BUSY",
      message: "物理服务繁忙",
    });
    return;
  }
  queued++;
  queue = queue.then(async () => {
    try {
      send({
        type: "result",
        requestId: message.requestId,
        value: await execute(message.operation),
      });
    } catch (error) {
      send({
        type: "error",
        requestId: message.requestId,
        code: error instanceof PhysicsRoomError ? error.code : "PHYSICS_ERROR",
        message: error instanceof Error ? error.message : "物理操作失败",
      });
    } finally {
      queued--;
    }
  });
});

let last = performance.now(),
  accumulator = 0,
  steps = 0;
const dt = 1000 / 60;
setInterval(() => {
  const now = performance.now();
  accumulator = Math.min(dt * 4, accumulator + now - last);
  last = now;
  while (accumulator >= dt) {
    accumulator -= dt;
    steps++;
    for (const [roomId, entry] of rooms) {
      // An empty room is frozen until its final checkpoint is persisted and it
      // is closed by the manager. It never simulates forever without a player.
      if (!entry.room.size) continue;
      try {
        entry.room.step();
        if (steps % 4 === 0 && !entry.framePending) {
          entry.framePending = true;
          send({ type: "frame", roomId, frame: entry.room.frame() });
        }
      } catch (error) {
        entry.room.dispose();
        rooms.delete(roomId);
        send({
          type: "fault",
          roomId,
          message: error instanceof Error ? error.message : "物理模拟失败",
        });
      }
    }
  }
}, 4);
