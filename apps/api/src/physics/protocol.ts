import type {
  PlayerAppearance,
  PhysicsScene,
  PhysicsFrame,
  PhysicsLayoutOperation,
  ObjectDefinition,
} from "@island/contracts";
import type { CommandReceipt } from "@island/physics-core/room";

// Internal RPC only. The HTTP/WebSocket adapter authenticates player IDs and
// checks permissions before sending these trusted messages to the worker.
export type RoomOperation =
  | { type: "forage"; roomId: string; playerId: string; spotId?: string }
  | {
      type: "prepareReplacement";
      roomId: string;
      commandId: string;
      expectedRevision: number;
      scene: PhysicsScene;
      checkpoint: unknown;
    }
  | {
      type: "prepareEdit";
      roomId: string;
      commandId: string;
      expectedRevision: number;
      operation: PhysicsLayoutOperation;
      definition?: ObjectDefinition;
    }
  | { type: "commitEdit" | "abortEdit"; roomId: string; commandId: string }
  | {
      type: "create";
      roomId: string;
      scene: PhysicsScene;
      epoch: string;
      layoutRevision: number;
      checkpoint?: unknown;
    }
  | {
      type: "join";
      roomId: string;
      playerId: string;
      canInteract: boolean;
      appearance?: PlayerAppearance;
    }
  | {
      type: "appearance";
      roomId: string;
      playerId: string;
      appearance: PlayerAppearance;
    }
  | { type: "leave"; roomId: string; playerId: string }
  | {
      type: "permission";
      roomId: string;
      playerId: string;
      canInteract: boolean;
    }
  | { type: "command"; roomId: string; playerId: string; command: unknown }
  | { type: "frame"; roomId: string }
  | { type: "checkpoint"; roomId: string; revision: number }
  | { type: "close"; roomId: string };
export type WorkerRequest =
  | { requestId: number; operation: RoomOperation }
  | { type: "frameAck"; roomId: string };
export type WorkerEvent =
  | {
      type: "result";
      requestId: number;
      value: PhysicsFrame | CommandReceipt | unknown;
    }
  | { type: "error"; requestId: number; code: string; message: string }
  | { type: "frame"; roomId: string; frame: PhysicsFrame }
  | { type: "fault"; roomId: string; message: string };
