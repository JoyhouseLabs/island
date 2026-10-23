import { InventoryService } from "../inventory.js";
import {
  forageContextSchema,
  collectForageSchema,
  type PhysicsForageSpot,
} from "@island/contracts";
import { PhysicsAvatars } from "./avatars.js";
import { PhysicsBundles } from "./bundles.js";
import { PhysicsContent } from "./content.js";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { randomUUID, createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { WebSocket, RawData } from "ws";
import { pg, type PoolClient } from "@island/database";
import {
  physicsCheckpointSchema,
  importPhysicsBundleSchema,
  PHYSICS_BUNDLE_BYTES,
  physicsClientMessageSchema,
  type PhysicsFrame,
  type PhysicsServerMessage,
  type PhysicsLayoutEdit,
  type PhysicsScene,
} from "@island/contracts";
import { PhysicsAssets } from "./assets.js";
import { AuthService } from "../auth.js";
import { Database } from "../database.js";
import { CONFIG, type Config } from "../config.js";
import { ApiError } from "../errors.js";
import { PhysicsStore, type PhysicsSceneRow } from "./store.js";
import { PhysicsWorkerClient, PhysicsWorkerError } from "./worker-client.js";

interface Connection {
  id: string;
  sceneId: string;
  worldId: string;
  userId: string;
  name: string;
  tokenHash: string;
  expiresAt: number;
  token?: string;
  socket: WebSocket;
  req: FastifyRequest;
  closed: boolean;
  accessRevision: number;
  joined: boolean;
  owner: boolean;
  needsSync: boolean;
  syncing: boolean;
  queued: number;
  windowAt: number;
  hits: number;
  actions: number;
  expiry?: NodeJS.Timeout;
  heartbeat?: NodeJS.Timeout;
  alive: boolean;
  growthOrigin?: { x: number; z: number };
  growthWalked?: boolean;
  growthRetryAt?: number;
  bubbleAt: number;
}
interface ActiveRoom {
  row: PhysicsSceneRow;
  epoch: string;
  lock: PoolClient;
  worker: PhysicsWorkerClient;
  checkpointRevision: number;
  savedTick: number;
  failed: boolean;
  released: boolean;
  onLockError: () => void;
  players: Set<string>;
  lease?: { holder: string; expiresAt: number };
  editing?: boolean;
}

@Injectable()
export class PhysicsRooms {
  private logger = new Logger("PhysicsRooms");
  private lockPool: pg.Pool;
  private worker: PhysicsWorkerClient | null = null;
  private rooms = new Map<string, ActiveRoom>();
  private connections = new Map<string, Connection>();
  private queues = new Map<string, Promise<unknown>>();
  private opening = new Set<string>();
  private stopping = false;
  private interval: NodeJS.Timeout | undefined;
  private offRevocation: () => void;
  private offAccess: () => void;
  private maintenance = new Set<string>();
  constructor(
    @Inject(PhysicsStore) private store: PhysicsStore,
    @Inject(InventoryService) private inventory: InventoryService,
    @Inject(PhysicsAvatars) private avatars: PhysicsAvatars,
    @Inject(PhysicsAssets) private assets: PhysicsAssets,
    @Inject(PhysicsContent) private content: PhysicsContent,
    @Inject(PhysicsBundles) private bundles: PhysicsBundles,
    @Inject(Database) private db: Database,
    @Inject(AuthService) private auth: AuthService,
    @Inject(CONFIG) private config: Config,
  ) {
    this.lockPool = new pg.Pool({
      connectionString: config.databaseUrl,
      max: 8,
      connectionTimeoutMillis: 2000,
      query_timeout: 5000,
    });
    this.lockPool.on("error", () =>
      this.logger.warn("Physics lock connection failed"),
    );
    this.offRevocation = auth.onSessionRevoked(async (hash, expiresAt) => {
      const affected = [...this.connections.values()].filter(
        (c) =>
          c.tokenHash === hash &&
          (expiresAt === undefined || expiresAt !== c.expiresAt),
      );
      for (const conn of affected) this.close(conn, 4401, "SESSION_REVOKED");
      await Promise.allSettled(affected.map((c) => this.queues.get(c.sceneId)));
    });
    this.offAccess = db.onAccessChange((event) => {
      if (event.kind === "avatar") void this.refreshAvatars(event.id);
      if (event.kind === "physics")
        void this.revokeWorld(event.id, event.revision);
      if (event.kind === "unavailable")
        for (const conn of [...this.connections.values()])
          this.close(conn, 1012, "ACCESS_CHANNEL_LOST");
    });
    db.beforeClose(() => this.shutdown());
    if (config.physicsEnabled)
      this.interval = setInterval(() => {
        for (const [id] of this.rooms) {
          if (this.maintenance.has(id)) continue;
          this.maintenance.add(id);
          void this.run(id, async () => {
            const room = this.rooms.get(id);
            if (!room || room.failed) return;
            try {
              await this.save(room);
              if (!room.players.size) await this.release(room);
            } catch {
              this.broadcast(id, {
                type: "error",
                code: "SAVE_FAILED",
                message: "保存暂时失败，正在重试；请保持连接",
              });
            }
          })
            .catch(() => {})
            .finally(() => this.maintenance.delete(id));
        }
      }, 5000);
  }
  private run<T>(id: string, action: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(id) ?? Promise.resolve();
    const result = previous.catch(() => {}).then(action);
    this.queues.set(id, result);
    void result
      .finally(() => {
        if (this.queues.get(id) === result) this.queues.delete(id);
      })
      .catch(() => {});
    return result;
  }
  private getWorker() {
    if (!this.worker) {
      const worker = new PhysicsWorkerClient({
        frame: (id, frame) => this.onFrame(id, frame),
        fault: (id) => {
          if (this.worker !== worker) return;
          if (!id) this.worker = null;
          for (const [roomId, room] of this.rooms)
            if (!id || roomId === id) {
              room.failed = true;
              for (const conn of this.connections.values())
                if (conn.sceneId === roomId)
                  this.close(conn, 1012, "PHYSICS_RESTART");
              void this.run(roomId, () => this.release(room)).catch(() => {});
            }
        },
      });
      this.worker = worker;
    }
    return this.worker;
  }
  private async open(row: PhysicsSceneRow) {
    const existing = this.rooms.get(row.id);
    if (existing && !existing.failed) return existing;
    if (this.rooms.size + this.opening.size >= (this.config.physicsMaxRooms ?? 2))
      throw new ApiError(503, "ROOM_CAPACITY", "房间繁忙，请稍后再试");
    this.opening.add(row.id);
    let lock: PoolClient | undefined, room: ActiveRoom | undefined;
    const startupError = () => {
      /* The active query rejects; prevent an unhandled EventEmitter error. */
    };
    try {
      lock = await this.lockPool.connect();
      lock.on("error", startupError);
      const acquired = (
        await lock.query(
          "SELECT pg_try_advisory_lock(hashtextextended($1,105)) AS acquired",
          [row.id],
        )
      ).rows[0].acquired;
      if (!acquired)
        throw new ApiError(
          503,
          "ROOM_BUSY",
          "房间正在另一服务中运行，请稍后重连",
        );
      // Read again while owning the room lock; a prior authority may just have
      // written its final checkpoint after the HTTP access lookup.
      const fresh = (
        await lock.query("SELECT * FROM physics_scenes WHERE id=$1", [row.id])
      ).rows[0];
      if (!fresh) throw new ApiError(404, "SCENE_NOT_FOUND", "场景已经删除");
      row = { ...row, ...fresh };
      const epoch = randomUUID(),
        worker = this.getWorker();
      room = {
        row,
        epoch,
        lock,
        worker,
        checkpointRevision: row.checkpoint_revision,
        savedTick: row.checkpoint
          ? physicsCheckpointSchema.parse(row.checkpoint).tick
          : -1,
        failed: false,
        released: false,
        players: new Set(),
        onLockError: () => {},
      };
      const active = room;
      active.onLockError = () => {
        active.failed = true;
        for (const conn of this.connections.values())
          if (conn.sceneId === row.id) this.close(conn, 1012, "ROOM_LOCK_LOST");
        void this.run(row.id, () => this.release(active)).catch(() => {});
      };
      lock.on("error", active.onLockError);
      await lock.query(
        "UPDATE physics_scenes SET authority_epoch=$2 WHERE id=$1",
        [row.id, epoch],
      );
      this.rooms.set(row.id, room);
      await worker.request({
        type: "create",
        roomId: row.id,
        epoch,
        layoutRevision: row.layout_revision,
        scene: row.layout,
        ...(row.checkpoint ? { checkpoint: row.checkpoint } : {}),
      });
      if (room.failed) throw new Error("Room authority lost");
      return room;
    } catch (error) {
      if (room) await this.release(room);
      else if (lock) lock.release(true);
      throw error;
    } finally {
      lock?.removeListener("error", startupError);
      this.opening.delete(row.id);
    }
  }
  private async release(room: ActiveRoom) {
    if (room.released) return;
    room.released = true;
    if (this.rooms.get(room.row.id) === room) this.rooms.delete(room.row.id);
    try {
      await room.worker.request({ type: "close", roomId: room.row.id });
    } catch {
      /* failed authority already gone */
    }
    room.lock.removeListener("error", room.onLockError);
    try {
      await room.lock.query("SELECT pg_advisory_unlock_all()");
      room.lock.release();
    } catch {
      room.lock.release(true);
    }
  }
  private async save(room: ActiveRoom, requestId?: string) {
    if (room.failed) throw new Error("Room authority lost");
    const checkpoint = physicsCheckpointSchema.parse(
      await room.worker.request({
        type: "checkpoint",
        roomId: room.row.id,
        revision: room.checkpointRevision + 1,
      }),
    );
    if (checkpoint.tick === room.savedTick && !requestId) return;
    const result = await room.lock.query(
      "UPDATE physics_scenes SET checkpoint=$2,checkpoint_revision=$3,saved_at=now() WHERE id=$1 AND authority_epoch=$4 AND layout_revision=$5 AND checkpoint_revision=$6 RETURNING saved_at",
      [
        room.row.id,
        JSON.stringify(checkpoint),
        checkpoint.revision,
        room.epoch,
        checkpoint.layoutRevision,
        room.checkpointRevision,
      ],
    );
    if (!result.rowCount) throw new Error("Checkpoint revision conflict");
    room.checkpointRevision = checkpoint.revision;
    room.savedTick = checkpoint.tick;
    const message: PhysicsServerMessage = {
      type: "saved",
      ...(requestId ? { requestId } : {}),
      revision: checkpoint.revision,
      tick: checkpoint.tick,
      savedAt: new Date(result.rows[0].saved_at).toISOString(),
    };
    this.broadcast(room.row.id, message);
    return message;
  }
  private send(conn: Connection, message: PhysicsServerMessage) {
    if (!conn.closed && conn.socket.readyState === conn.socket.OPEN)
      conn.socket.send(JSON.stringify(message));
  }
  private broadcast(sceneId: string, message: PhysicsServerMessage) {
    for (const conn of this.connections.values())
      if (conn.sceneId === sceneId && conn.joined) this.send(conn, message);
  }
  private onFrame(id: string, frame: PhysicsFrame) {
    const active = this.rooms.get(id);
    if (
      !active ||
      active.editing ||
      active.epoch !== frame.epoch ||
      active.row.layout_revision !== frame.layoutRevision
    )
      return;
    for (const conn of this.connections.values()) {
      if (conn.sceneId !== id || !conn.joined || conn.closed) continue;
      if (conn.socket.bufferedAmount > 1_048_576) {
        this.close(conn, 1013, "SLOW_CONNECTION");
        continue;
      }
      if (conn.socket.bufferedAmount > 131_072) {
        conn.needsSync = true;
        continue;
      }
      if (conn.syncing) continue;
      if (conn.needsSync) {
        void this.sync(conn);
        continue;
      }
      const actor = frame.players.find((p) => p.id === conn.id);
      if (
        actor &&
        conn.growthOrigin &&
        !conn.growthWalked &&
        Date.now() >= (conn.growthRetryAt ?? 0) &&
        Math.hypot(
          actor.position.x - conn.growthOrigin.x,
          actor.position.z - conn.growthOrigin.z,
        ) >= 1
      ) {
        conn.growthWalked = true;
        void this.inventory
          .record(conn.userId, "first-walk", { type: "avatar.walked" })
          .catch(() => {
            conn.growthWalked = false;
            conn.growthRetryAt = Date.now() + 15000;
            this.logger.warn("Movement growth record will retry");
          });
      }
      this.send(conn, { type: "frame", frame });
    }
  }
  private async sync(conn: Connection, layoutRevision?: number) {
    if (conn.syncing || conn.closed) return;
    conn.syncing = true;
    try {
      const room = this.rooms.get(conn.sceneId);
      if (!room || room.failed) throw new Error("Room unavailable");
      const frame = (await room.worker.request({
        type: "frame",
        roomId: conn.sceneId,
      })) as PhysicsFrame;
      if (layoutRevision !== room.row.layout_revision)
        this.send(conn, {
          type: "layout",
          scene: room.row.layout,
          frame,
          checkpointRevision: room.checkpointRevision,
        });
      else this.send(conn, { type: "frame", frame });
      conn.needsSync = false;
    } catch {
      this.close(conn, 1012, "SYNC_FAILED");
    } finally {
      conn.syncing = false;
    }
  }
  private close(conn: Connection, code: number, reason: string) {
    if (conn.closed) return;
    conn.closed = true;
    clearTimeout(conn.expiry);
    clearInterval(conn.heartbeat);
    this.connections.delete(conn.id);
    conn.socket.close(code, reason);
    const terminate = setTimeout(() => conn.socket.terminate(), 1000);
    terminate.unref();
    conn.socket.once("close", () => clearTimeout(terminate));
    void this.run(conn.sceneId, async () => {
      const room = this.rooms.get(conn.sceneId);
      if (!room) return;
      room.players.delete(conn.id);
      if (room.lease?.holder === conn.id) {
        room.lease = undefined;
        this.publishLease(room);
      }
      if (!room.failed && conn.joined)
        await room.worker.request({
          type: "leave",
          roomId: conn.sceneId,
          playerId: conn.id,
        });
      if (!room.players.size) {
        if (!room.failed) {
          try {
            await this.save(room);
          } catch {
            this.logger.warn(
              `Final checkpoint failed for ${conn.sceneId}; keeping room for retry`,
            );
            return;
          }
        }
        await this.release(room);
      }
    }).catch(() => this.logger.warn("Room disconnect cleanup failed"));
  }
  async revokeWorld(worldId: string, revision: number) {
    const affected = [...this.connections.values()].filter(
      (c) => c.worldId === worldId && !c.owner && c.accessRevision < revision,
    );
    for (const conn of affected) this.close(conn, 4403, "ACCESS_CHANGED");
    await Promise.allSettled(affected.map((c) => this.queues.get(c.sceneId)));
  }
  register(fastify: FastifyInstance) {
    fastify.get(
      "/api/physics/scenes/:id/socket",
      { websocket: true },
      (socket, req) => {
        if (!this.config.physicsEnabled) {
          socket.close(4404, "NOT_AVAILABLE");
          return;
        }
        if (this.stopping || !this.db.realtimeReady) {
          socket.close(1013, "SERVICE_RESTARTING");
          return;
        }
        if (
          !req.headers.origin ||
          !this.config.origins.includes(req.headers.origin)
        ) {
          socket.close(4403, "INVALID_ORIGIN");
          return;
        }
        if (this.connections.size >= 64) {
          socket.close(1013, "CAPACITY");
          return;
        }
        const query = req.query as Record<string, string>;
        const conn: Connection = {
          id: randomUUID(),
          sceneId: String((req.params as { id: string }).id),
          worldId: "",
          userId: "",
          name: "旅人",
          tokenHash: "",
          expiresAt: 0,
          token: query.t,
          socket,
          req,
          closed: false,
          accessRevision: 0,
          joined: false,
          owner: false,
          needsSync: false,
          syncing: false,
          queued: 0,
          windowAt: Date.now(),
          hits: 0,
          actions: 0,
          alive: true,
          bubbleAt: 0,
        };
        this.connections.set(conn.id, conn);
        conn.expiry = setTimeout(
          () => this.close(conn, 4408, "JOIN_TIMEOUT"),
          5000,
        );
        socket.on("close", () => this.close(conn, 1000, "CLOSED"));
        socket.on("error", () => this.close(conn, 1011, "SOCKET_ERROR"));
        socket.on("pong", () => {
          conn.alive = true;
        });
        socket.on("message", (raw) => this.receive(conn, raw));
        void this.run(conn.sceneId, async () => {
          if (conn.closed) return;
          const session = await this.auth.sessionInfo(req);
          conn.userId = session.user.id;
          conn.tokenHash = session.tokenHash;
          conn.expiresAt = session.expiresAt;
          let row = await this.store.scene(
            conn.sceneId,
            conn.userId,
            conn.token,
          );
          conn.worldId = row.world_id;
          conn.owner = row.owner_id === conn.userId;
          conn.accessRevision = row.access_revision;
          const room = await this.open(row);
          // Recheck after asynchronous room startup so a simultaneous revoke
          // cannot slip a stale grant through the welcome handshake.
          await this.auth.sessionInfo(req);
          row = await this.store.scene(conn.sceneId, conn.userId, conn.token);
          const appearance = await this.avatars.identity(session.user);
          if (conn.closed) return;
          conn.name = appearance.name;
          conn.accessRevision = row.access_revision;
          const frame = (await room.worker.request({
            type: "join",
            roomId: conn.sceneId,
            playerId: conn.id,
            canInteract: conn.owner || row.interactive,
            appearance,
          })) as PhysicsFrame;
          room.players.add(conn.id);
          conn.joined = true;
          conn.growthOrigin = frame.players.find(
            (p) => p.id === conn.id,
          )?.position;
          await this.inventory.record(conn.userId, `scene:${row.id}`, {
            type: "scene.visited",
            detail: row.scene_key,
          });
          if (conn.closed) return;
          clearTimeout(conn.expiry);
          conn.expiry = setTimeout(
            () => this.close(conn, 4401, "SESSION_EXPIRED"),
            Math.max(1, session.expiresAt - Date.now()),
          );
          conn.heartbeat = setInterval(() => {
            if (!conn.alive) {
              this.close(conn, 4408, "HEARTBEAT_TIMEOUT");
              conn.socket.terminate();
            } else {
              conn.alive = false;
              conn.socket.ping();
            }
          }, 15000);
          this.send(conn, {
            type: "welcome",
            you: conn.id,
            worldId: row.world_id,
            scene: room.row.layout,
            frame,
            canEdit: conn.owner,
            checkpointRevision: room.checkpointRevision,
          });
          this.publishLease(room);
        }).catch((error) => {
          this.send(conn, { type: "error", ...this.errorInfo(error) });
          this.close(
            conn,
            error instanceof ApiError && error.getStatus() === 401
              ? 4401
              : 4403,
            "JOIN_DENIED",
          );
        });
      },
    );
  }
  private async refreshAvatars(userId: string) {
    // Include handshakes already assigned to this user; queue behind their join to avoid a missed update.
    const scenes = new Set(
      [...this.connections.values()]
        .filter((c) => c.userId === userId && !c.closed)
        .map((c) => c.sceneId),
    );
    await Promise.allSettled(
      [...scenes].map((sceneId) =>
        this.run(sceneId, async () => {
          const room = this.rooms.get(sceneId);
          if (!room || room.failed) return;
          const profile = await this.avatars.read(userId);
          for (const conn of this.connections.values()) {
            if (
              conn.userId !== userId ||
              conn.sceneId !== sceneId ||
              !conn.joined ||
              conn.closed
            )
              continue;
            await room.worker.request({
              type: "appearance",
              roomId: sceneId,
              playerId: conn.id,
              appearance: {
                name: conn.name,
                avatar: profile.avatar,
                revision: profile.revision,
              },
            });
          }
        }).catch(() => {
          for (const conn of this.connections.values())
            if (conn.userId === userId && conn.sceneId === sceneId)
              this.close(conn, 1012, "AVATAR_REFRESH_FAILED");
        }),
      ),
    );
  }
  private errorInfo(error: unknown): { code: string; message: string } {
    if (error instanceof ApiError)
      return (
        error.getResponse() as { error: { code: string; message: string } }
      ).error;
    if (error instanceof PhysicsWorkerError)
      return { code: error.code, message: error.message };
    return {
      code: "PHYSICS_UNAVAILABLE",
      message: "物理服务暂时不可用，请稍后重连",
    };
  }
  private receive(conn: Connection, raw: RawData) {
    if (conn.closed) return;
    const text = raw.toString();
    if (!conn.joined || text.length > 2048 || conn.queued >= 8) {
      this.close(conn, 4400, "INVALID_MESSAGE");
      return;
    }
    const now = Date.now();
    if (now - conn.windowAt >= 1000) {
      conn.windowAt = now;
      conn.hits = 0;
      conn.actions = 0;
    }
    if (++conn.hits > 90) {
      this.close(conn, 4429, "RATE_LIMIT");
      return;
    }
    let parsed: ReturnType<typeof physicsClientMessageSchema.parse>;
    try {
      parsed = physicsClientMessageSchema.parse(JSON.parse(text));
    } catch {
      this.close(conn, 4400, "INVALID_MESSAGE");
      return;
    }
    if (
      (parsed.type !== "command" || parsed.command.type !== "input") &&
      parsed.type !== "bubble" &&
      ++conn.actions > 6
    ) {
      this.send(conn, {
        type: "error",
        code: "RATE_LIMIT",
        message: "操作太快，请稍等",
        ...(parsed.type === "edit"
          ? { requestId: parsed.edit.commandId }
          : parsed.type === "save" || parsed.type === "editLease"
            ? { requestId: parsed.requestId }
            : parsed.type === "command" && parsed.command.type !== "input"
              ? { requestId: parsed.command.commandId }
              : {}),
      });
      return;
    }
    conn.queued++;
    void this.run(conn.sceneId, async () => {
      if (conn.closed) return;
      const room = this.rooms.get(conn.sceneId);
      if (!room || room.failed) throw new Error("Room unavailable");
      if (parsed.type === "editLease") {
        if (!conn.owner)
          throw new ApiError(403, "FORBIDDEN", "只有岛主可以布置");
        if (parsed.action === "release") {
          if (room.lease?.holder === conn.id) room.lease = undefined;
        } else {
          const active = room.lease && room.lease.expiresAt > Date.now();
          if (
            active &&
            room.lease!.holder !== conn.id &&
            !(parsed.action === "acquire" && parsed.takeover)
          )
            throw new ApiError(
              409,
              "EDIT_LEASE_HELD",
              "另一设备正在布置，可选择接管",
            );
          if (
            parsed.action === "renew" &&
            (!active || room.lease!.holder !== conn.id)
          )
            throw new ApiError(
              409,
              "EDIT_LEASE_LOST",
              "布置占用已失效，请重新进入布置",
            );
          room.lease = { holder: conn.id, expiresAt: Date.now() + 30000 };
        }
        this.publishLease(room, parsed.requestId);
      } else if (parsed.type === "edit")
        await this.edit(room, conn, parsed.edit);
      else if (parsed.type === "sync")
        await this.sync(conn, parsed.layoutRevision);
      else if (parsed.type === "bubble") {
        // Quick phrases are chat, not physics state: no worker round-trip,
        // just a per-connection cooldown and a room broadcast.
        if (!parsed.phrase && !parsed.emote)
          throw new ApiError(400, "INVALID_MESSAGE", "想说什么再点一次");
        if (Date.now() - conn.bubbleAt < 1500)
          throw new ApiError(429, "BUBBLE_COOLDOWN", "慢慢说，再说一次");
        conn.bubbleAt = Date.now();
        this.broadcast(conn.sceneId, {
          type: "bubble",
          playerId: conn.id,
          phrase: parsed.phrase,
          emote: parsed.emote,
          at: Date.now(),
        });
      } else if (parsed.type === "save") {
        if (!conn.owner)
          throw new ApiError(403, "FORBIDDEN", "只有岛主可以主动保存");
        await this.save(room, parsed.requestId);
      } else {
        const receipt = await room.worker.request({
          type: "command",
          roomId: conn.sceneId,
          playerId: conn.id,
          command: parsed.command,
        });
        if (receipt)
          this.send(conn, {
            type: "receipt",
            ...(receipt as {
              commandId: string;
              ok: boolean;
              message: string;
              tick: number;
            }),
          });
      }
    })
      .catch((error) => {
        // Inputs already in flight when an edit commits belong to the old baseline.
        // The reliable layout message (or frame-triggered sync) installs the new geometry.
        if (
          parsed.type === "command" &&
          parsed.command.type === "input" &&
          error instanceof PhysicsWorkerError &&
          error.code === "STALE_LAYOUT"
        )
          return;
        this.send(conn, {
          type: "error",
          ...this.errorInfo(error),
          ...(parsed.type === "save" || parsed.type === "editLease"
            ? { requestId: parsed.requestId }
            : parsed.type === "edit"
              ? { requestId: parsed.edit.commandId }
              : parsed.type === "command" && parsed.command.type !== "input"
                ? { requestId: parsed.command.commandId }
                : {}),
        });
      })
      .finally(() => {
        conn.queued--;
      });
  }
  private publishLease(room: ActiveRoom, requestId?: string) {
    if (room.lease && room.lease.expiresAt <= Date.now())
      room.lease = undefined;
    this.broadcast(room.row.id, {
      type: "editLease",
      lease: room.lease ?? { holder: null, expiresAt: 0 },
      ...(requestId ? { requestId } : {}),
    });
  }
  private async edit(
    room: ActiveRoom,
    conn: Connection,
    edit: PhysicsLayoutEdit,
  ) {
    if (!conn.owner) throw new ApiError(403, "FORBIDDEN", "只有岛主可以布置");
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(edit))
      .digest("hex");
    const previous = (
      await room.lock.query(
        "SELECT * FROM physics_layout_edits WHERE scene_id=$1 AND command_id=$2",
        [conn.sceneId, edit.commandId],
      )
    ).rows[0];
    if (previous) {
      if (
        previous.actor_id !== conn.userId ||
        previous.fingerprint !== fingerprint
      )
        throw new ApiError(409, "EDIT_ID_CONFLICT", "操作编号已用于其他布置");
      this.send(conn, {
        type: "edited",
        commandId: edit.commandId,
        revision: previous.layout_revision,
      });
      return;
    }
    if (room.lease?.holder !== conn.id || room.lease.expiresAt <= Date.now())
      throw new ApiError(
        409,
        "EDIT_LEASE_LOST",
        "请先进入布置，或重新取得编辑占用",
      );
    const operation = edit.operation;
    const definition =
      operation.type === "place"
        ? await this.assets.resolve(conn.userId, operation.object)
        : undefined;
    room.editing = true;
    let inTransaction = false,
      commitAttempted = false,
      prepared = false;
    try {
      const result = (await room.worker.request({
        type: "prepareEdit",
        roomId: conn.sceneId,
        commandId: edit.commandId,
        expectedRevision: edit.expectedRevision,
        operation: edit.operation,
        ...(definition ? { definition } : {}),
      })) as {
        scene: PhysicsScene;
        checkpoint: ReturnType<typeof physicsCheckpointSchema.parse>;
      };
      prepared = true;
      result.checkpoint.revision = room.checkpointRevision + 1;
      await room.lock.query("BEGIN");
      inTransaction = true;
      await room.lock.query("SET LOCAL statement_timeout='3s'");
      // Check at commit time, not only at the initial WebSocket handshake.
      const valid = await room.lock.query(
        "SELECT 1 FROM sessions WHERE token_hash=$1 AND expires_at>now()",
        [conn.tokenHash],
      );
      if (conn.closed || room.failed || !valid.rowCount)
        throw new ApiError(401, "SESSION_REVOKED", "登录已失效");
      await this.content.validateReferences(
        room.lock,
        conn.userId,
        result.scene,
      );
      await this.assets.syncInventory(
        room.lock,
        conn.userId,
        conn.sceneId,
        room.row.layout,
        result.scene,
      );
      const updated = await room.lock.query(
        "UPDATE physics_scenes SET layout=$2,layout_revision=layout_revision+1,checkpoint=$3,checkpoint_revision=$4,saved_at=now() WHERE id=$1 AND layout_revision=$5 AND authority_epoch=$6 AND checkpoint_revision=$7 RETURNING layout_revision",
        [
          conn.sceneId,
          JSON.stringify(result.scene),
          JSON.stringify(result.checkpoint),
          result.checkpoint.revision,
          edit.expectedRevision,
          room.epoch,
          room.checkpointRevision,
        ],
      );
      if (!updated.rowCount)
        throw new ApiError(409, "STALE_LAYOUT", "布局已更新，请重新同步");
      await room.lock.query(
        "INSERT INTO physics_layout_edits(scene_id,command_id,actor_id,fingerprint,layout_revision) VALUES($1,$2,$3,$4,$5)",
        [
          conn.sceneId,
          edit.commandId,
          conn.userId,
          fingerprint,
          result.checkpoint.layoutRevision,
        ],
      );
      if (operation.type === "place" && definition?.plant) {
        await this.inventory.record(
          conn.userId,
          `plant:${operation.object.id}`,
          {
            type:
              definition.plant.species === "oak"
                ? "tree.planted"
                : "flower.planted",
          },
          room.lock,
        );
      }
      commitAttempted = true;
      await room.lock.query("COMMIT");
      inTransaction = false;
      room.row.layout = result.scene;
      room.row.layout_revision = result.checkpoint.layoutRevision;
      room.checkpointRevision = result.checkpoint.revision;
      room.savedTick = -1; // wake/support changes need a later checkpoint even at the same tick
      const frame = (await room.worker.request({
        type: "commitEdit",
        roomId: conn.sceneId,
        commandId: edit.commandId,
      })) as PhysicsFrame;
      this.broadcast(conn.sceneId, {
        type: "layout",
        scene: result.scene,
        frame,
        checkpointRevision: room.checkpointRevision,
      });
      this.send(conn, {
        type: "edited",
        commandId: edit.commandId,
        revision: room.row.layout_revision,
      });
    } catch (error) {
      if (inTransaction) {
        try {
          await room.lock.query("ROLLBACK");
        } catch {
          room.failed = true;
        }
      }
      if (commitAttempted || room.failed) {
        // COMMIT outcome may be unknown. Never resume an old layout or overwrite it.
        room.failed = true;
        for (const peer of [...this.connections.values()])
          if (peer.sceneId === conn.sceneId)
            this.close(peer, 1012, "LAYOUT_RELOAD");
        await this.release(room);
      } else if (prepared)
        await room.worker.request({
          type: "abortEdit",
          roomId: conn.sceneId,
          commandId: edit.commandId,
        });
      throw error;
    } finally {
      room.editing = false;
    }
  }
  private importing = new Set<string>();
  async exportBundle(
    req: FastifyRequest,
    sceneId: string,
    connectionId: string,
  ) {
    this.store.enabled();
    const session = await this.auth.sessionInfo(req);
    return this.run(sceneId, async () => {
      const conn = this.connections.get(connectionId),
        room = this.rooms.get(sceneId);
      if (
        !conn ||
        conn.closed ||
        !conn.owner ||
        conn.sceneId !== sceneId ||
        conn.tokenHash !== session.tokenHash ||
        !room ||
        room.failed
      )
        throw new ApiError(
          409,
          "CONNECTION_REQUIRED",
          "请重新连接当前世界再导出",
        );
      await this.save(room);
      return this.bundles.exportSaved(sceneId, session.user.id);
    });
  }
  async forage(
    req: FastifyRequest,
    sceneId: string,
    input: unknown,
    collect = false,
  ) {
    this.store.enabled();
    const parsed = (
      collect ? collectForageSchema : forageContextSchema
    ).safeParse(input);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_ACTION", "请从当前场景重新打开采集");
    const session = await this.auth.sessionInfo(req),
      p = parsed.data;
    if (p.accountId !== session.user.id)
      throw new ApiError(409, "ACCOUNT_CHANGED", "账号已切换，请重新进入场景");
    return this.run(sceneId, async () => {
      const conn = this.connections.get(p.connectionId),
        room = this.rooms.get(sceneId);
      if (
        !conn ||
        conn.closed ||
        !conn.joined ||
        conn.sceneId !== sceneId ||
        conn.tokenHash !== session.tokenHash ||
        !room ||
        room.failed
      )
        throw new ApiError(409, "CONNECTION_REQUIRED", "请重新连接场景后采集");
      await this.store.scene(sceneId, session.user.id, conn.token);
      if (collect) {
        const claim = collectForageSchema.parse(input);
        return this.inventory.collectForage(
          session.user.id,
          { kind: "scene", id: sceneId },
          claim.spotId,
          claim.claimId,
          async () => {
            try {
              return (await room.worker.request({
                type: "forage",
                roomId: sceneId,
                playerId: conn.id,
                spotId: claim.spotId,
              })) as PhysicsForageSpot;
            } catch (error) {
              const info = this.errorInfo(error);
              throw new ApiError(422, "FORAGE_OUT_OF_REACH", info.message);
            }
          },
        );
      }
      const spots = (await room.worker.request({
        type: "forage",
        roomId: sceneId,
        playerId: conn.id,
      })) as PhysicsForageSpot[];
      return this.inventory.forageAvailability(
        session.user.id,
        { kind: "scene", id: sceneId },
        spots,
      );
    });
  }
  async importBundle(req: FastifyRequest, sceneId: string, input: unknown) {
    this.store.enabled();
    const parsed = importPhysicsBundleSchema.safeParse(input);
    if (!parsed.success)
      throw new ApiError(
        400,
        "INVALID_BUNDLE",
        parsed.error.issues[0]?.message ?? "仅支持新版物理世界包",
      );
    const p = parsed.data;
    if (Buffer.byteLength(JSON.stringify(p.bundle)) > PHYSICS_BUNDLE_BYTES)
      throw new ApiError(413, "BUNDLE_TOO_LARGE", "导入包不能超过 8 MB");
    const session = await this.auth.sessionInfo(req);
    const row = await this.store.scene(sceneId, session.user.id);
    if (row.owner_id !== session.user.id)
      throw new ApiError(403, "FORBIDDEN", "只有岛主可以导入");
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          expectedRevision: p.expectedRevision,
          bundle: p.bundle,
        }),
      )
      .digest("hex");
    if (this.importing.has(sceneId))
      throw new ApiError(
        409,
        "IMPORT_BUSY",
        "当前场景正在处理导入，请稍后重试",
      );
    this.importing.add(sceneId);
    try {
      return await this.run(sceneId, async () => {
        const prior = (
          await this.db.pool.query(
            "SELECT * FROM physics_imports WHERE scene_id=$1 AND command_id=$2",
            [sceneId, p.commandId],
          )
        ).rows[0];
        if (prior) {
          if (
            prior.actor_id !== session.user.id ||
            prior.fingerprint !== fingerprint
          )
            throw new ApiError(
              409,
              "IMPORT_ID_CONFLICT",
              "导入编号已用于另一份内容",
            );
          return prior.result;
        }
        const conn = this.connections.get(p.connectionId),
          room = this.rooms.get(sceneId);
        if (
          !conn ||
          conn.closed ||
          !conn.owner ||
          conn.sceneId !== sceneId ||
          conn.tokenHash !== session.tokenHash ||
          !room ||
          room.failed
        )
          throw new ApiError(
            409,
            "CONNECTION_REQUIRED",
            "请重新连接当前世界再导入",
          );
        if (
          room.lease?.holder !== conn.id ||
          room.lease.expiresAt <= Date.now()
        )
          throw new ApiError(
            409,
            "EDIT_LEASE_LOST",
            "请先取得当前场景的布置权",
          );
        if (room.row.layout_revision !== p.expectedRevision)
          throw new ApiError(
            409,
            "STALE_LAYOUT",
            "布局已经变化，请重新预览导入包",
          );
        room.editing = true;
        let inTransaction = false,
          commitAttempted = false,
          prepared = false;
        try {
          await room.lock.query("BEGIN");
          inTransaction = true;
          await room.lock.query("SET LOCAL statement_timeout='3s'");
          const resolved = await this.bundles.resolve(
            room.lock,
            conn.userId,
            room.row.layout,
            p.bundle,
          );
          const result = (await room.worker.request({
            type: "prepareReplacement",
            roomId: sceneId,
            commandId: p.commandId,
            expectedRevision: p.expectedRevision,
            scene: resolved.scene,
            checkpoint: resolved.checkpoint,
          })) as {
            scene: PhysicsScene;
            checkpoint: ReturnType<typeof physicsCheckpointSchema.parse>;
            backupCheckpoint: ReturnType<typeof physicsCheckpointSchema.parse>;
          };
          prepared = true;
          result.checkpoint.revision = room.checkpointRevision + 1;
          const backup = await this.bundles.pack(
            room.lock,
            room.row.layout,
            result.backupCheckpoint,
          );
          const valid = await room.lock.query(
            "SELECT 1 FROM sessions WHERE token_hash=$1 AND expires_at>now()",
            [conn.tokenHash],
          );
          if (conn.closed || room.failed || !valid.rowCount)
            throw new ApiError(401, "SESSION_REVOKED", "登录已失效");
          if (
            room.lease?.holder !== conn.id ||
            room.lease.expiresAt <= Date.now()
          )
            throw new ApiError(
              409,
              "EDIT_LEASE_LOST",
              "布置占用已过期，请重新取得后导入",
            );
          await this.content.validateReferences(
            room.lock,
            conn.userId,
            result.scene,
          );
          await this.assets.syncInventory(
            room.lock,
            conn.userId,
            sceneId,
            room.row.layout,
            result.scene,
          );
          const updated = await room.lock.query(
            "UPDATE physics_scenes SET layout=$2,layout_revision=layout_revision+1,checkpoint=$3,checkpoint_revision=$4,saved_at=now() WHERE id=$1 AND layout_revision=$5 AND authority_epoch=$6 AND checkpoint_revision=$7 RETURNING layout_revision",
            [
              sceneId,
              JSON.stringify(result.scene),
              JSON.stringify(result.checkpoint),
              result.checkpoint.revision,
              p.expectedRevision,
              room.epoch,
              room.checkpointRevision,
            ],
          );
          if (!updated.rowCount)
            throw new ApiError(409, "STALE_LAYOUT", "布局已变化，请重新同步");
          const response = {
            commandId: p.commandId,
            revision: result.checkpoint.layoutRevision,
            mapping: resolved.mapping,
            backupId: p.commandId,
          };
          await room.lock.query(
            "INSERT INTO physics_imports(scene_id,command_id,actor_id,fingerprint,layout_revision,result,backup) VALUES($1,$2,$3,$4,$5,$6,$7)",
            [
              sceneId,
              p.commandId,
              conn.userId,
              fingerprint,
              response.revision,
              JSON.stringify(response),
              JSON.stringify(backup),
            ],
          );
          await room.lock.query(
            "UPDATE physics_imports SET backup=NULL WHERE scene_id=$1 AND backup IS NOT NULL AND command_id NOT IN (SELECT command_id FROM physics_imports WHERE scene_id=$1 ORDER BY created_at DESC,command_id DESC LIMIT 3)",
            [sceneId],
          );
          commitAttempted = true;
          await room.lock.query("COMMIT");
          inTransaction = false;
          room.row.layout = result.scene;
          room.row.layout_revision = response.revision;
          room.checkpointRevision = result.checkpoint.revision;
          room.savedTick = -1;
          const frame = (await room.worker.request({
            type: "commitEdit",
            roomId: sceneId,
            commandId: p.commandId,
          })) as PhysicsFrame;
          this.broadcast(sceneId, {
            type: "layout",
            scene: result.scene,
            frame,
            checkpointRevision: room.checkpointRevision,
          });
          return response;
        } catch (error) {
          if (inTransaction) {
            try {
              await room.lock.query("ROLLBACK");
            } catch {
              room.failed = true;
            }
          }
          if (commitAttempted || room.failed) {
            room.failed = true;
            for (const peer of [...this.connections.values()])
              if (peer.sceneId === sceneId)
                this.close(peer, 1012, "LAYOUT_RELOAD");
            await this.release(room);
          } else if (prepared)
            await room.worker.request({
              type: "abortEdit",
              roomId: sceneId,
              commandId: p.commandId,
            });
          if (commitAttempted || room.failed)
            throw new ApiError(
              503,
              "IMPORT_RESULT_UNKNOWN",
              "导入结果需要核对，请重连后重试原请求",
            );
          if (error instanceof PhysicsWorkerError)
            throw new ApiError(422, error.code, error.message);
          throw error;
        } finally {
          room.editing = false;
        }
      });
    } finally {
      this.importing.delete(sceneId);
    }
  }
  async shutdown() {
    if (this.stopping) return;
    this.stopping = true;
    clearInterval(this.interval);
    this.offRevocation();
    this.offAccess();
    for (const conn of [...this.connections.values()])
      this.close(conn, 1001, "SERVER_STOPPING");
    await Promise.allSettled([...this.queues.values()]);
    for (const room of [...this.rooms.values()]) {
      try {
        if (!room.failed) await this.save(room);
      } catch {
        this.logger.warn(
          "Shutdown checkpoint failed; restoring last committed checkpoint on restart",
        );
      }
      await this.release(room);
    }
    await this.worker?.dispose();
    this.worker = null;
    await this.lockPool.end();
  }
}
