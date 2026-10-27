import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import { randomUUID } from "node:crypto";
import {
  presenceClientSchema,
  presenceSceneSchema,
  type AvatarWire,
  type PresencePlayer,
  type PresenceServerMessage,
} from "@island/contracts";
import { Database } from "./database.js";
import { AuthService } from "./auth.js";
import { ApiError, uuid } from "./errors.js";
import type { Config } from "./config.js";

/** One connected player inside a room. */
interface RoomConn {
  id: string;
  name: string;
  avatar: AvatarWire;
  /** The island's owner: the only connection whose agent frames relay. */
  host: boolean;
  /** Physics visitor share token, when the room allows token access. */
  token?: string;
  /** Authenticated user id, for eviction on logout or revocation. */
  user: string;
  /** The island_session cookie value presented at handshake, for eviction
   *  when that exact session is deleted (other devices survive). */
  session: string | null;
  socket: WebSocket;
  /** Last reported pose: replayed for late joiners, who would otherwise
   *  miss the one frame a standing-still player ever sends. */
  lastPos: { x: number; z: number; yaw: number; moving: boolean } | null;
}

/**
 * Plain in-memory rooms, no I/O — kept separate so the bookkeeping is
 * testable and can later move to Redis when the API scales past one
 * process. Room keys are `<parentWorldId>:<sceneKey>`, which is what makes
 * an owner (whose pages know the child world id) and a visitor (who knows
 * the parent id from the visit link) land in the same room.
 */
export class RoomRegistry {
  readonly rooms = new Map<string, Map<string, RoomConn>>();
  join(room: string, conn: RoomConn) {
    let map = this.rooms.get(room);
    if (!map) {
      map = new Map();
      this.rooms.set(room, map);
    }
    map.set(conn.id, conn);
  }
  leave(room: string, id: string) {
    const map = this.rooms.get(room);
    if (!map) return;
    map.delete(id);
    if (!map.size) this.rooms.delete(room);
  }
  broadcast(room: string, message: PresenceServerMessage, exceptId?: string) {
    for (const conn of this.rooms.get(room)?.values() ?? [])
      if (conn.id !== exceptId && conn.socket.readyState === conn.socket.OPEN)
        conn.socket.send(JSON.stringify(message));
  }
  closeAll() {
    for (const room of this.rooms.values())
      for (const conn of room.values())
        conn.socket.close(1012, "ACCESS_CHANNEL_LOST");
  }
  revokeVisitors(worldId: string, validToken?: string | null) {
    for (const [room, connections] of this.rooms)
      if (room.startsWith(`${worldId}:`))
        for (const conn of connections.values())
          if (!conn.host && (!validToken || conn.token !== validToken))
            conn.socket.close(4403, "SHARING_DISABLED");
  }
  snapshot(room: string): PresencePlayer[] {
    return [...(this.rooms.get(room)?.values() ?? [])].map((c) => ({
      id: c.id,
      name: c.name,
      avatar: c.avatar,
      host: c.host,
    }));
  }
  /** Close every connection matching pred. The socket close event runs
   *  each connection's own cleanup (leave broadcast), so eviction stays
   *  symmetric with a client-initiated disconnect. */
  evict(
    pred: (room: string, conn: RoomConn) => boolean,
    code: number,
    reason: string,
  ) {
    for (const [room, map] of this.rooms)
      for (const conn of map.values())
        if (pred(room, conn) && conn.socket.readyState === conn.socket.OPEN)
          conn.socket.close(code, reason);
  }
}

export interface PresenceDeps {
  db: Database;
  auth: AuthService;
  config: Config;
}

/** The session cookie's value from a raw Cookie header (name kept in sync
 *  with auth.ts; not imported from there to avoid a module cycle). */
const sessionOf = (header: string | undefined) =>
  header?.match(/(?:^|;\s*)island_session=([^;]*)/)?.[1] ?? null;

/** Nest-side handle on this app instance's rooms: REST handlers push
 *  world-change notices through it. One hub per application, so multiple
 *  apps in one process (tests) never cross their rooms. */
import { Injectable } from "@nestjs/common";
@Injectable()
export class PresenceHub {
  private registry: RoomRegistry | null = null;
  bind(registry: RoomRegistry) {
    this.registry = registry;
  }
  revokeVisitors(worldId: string) {
    this.registry?.revokeVisitors(worldId);
  }
  /** Tell a room its world changed (owner save or visitor planting), so
   *  clients can refresh their snapshots. Silently ignored pre-bind. */
  content(parent: string, scene: string, world: string, revision: number) {
    this.registry?.broadcast(`${parent}:${scene}`, {
      type: "content",
      world,
      scene,
      revision,
    });
  }
  notify(worldId: string, scene: string, revision: number) {
    this.registry?.broadcast(`${worldId}:${scene}`, {
      type: "world",
      world: worldId,
      scene,
      revision,
    });
  }
  /** Sharing was turned off (or the token rotated): every visitor in every
   *  scene of this parent world loses realtime access at once. The owner
   *  keeps their connections. `worldId` is the canonical database uuid. */
  evictVisitors(worldId: string) {
    this.registry?.evict(
      (room, conn) => room.startsWith(`${worldId}:`) && !conn.host,
      4403,
      "SHARING_DISABLED",
    );
  }
  /** A session was deleted (logout): close exactly the connections that
   *  authenticated with it. Argument is the cookie VALUE, as delivered by
   *  fastify's req.cookies. */
  evictSession(sessionValue: string) {
    this.registry?.evict(
      (_room, conn) => conn.session === sessionValue,
      4401,
      "SESSION_ENDED",
    );
  }
}

/** Resolve the room for a connection: access check + child-scene lookup.
 *  Returns the room key and whether this connection is the island's owner. */
async function resolveRoom(
  deps: PresenceDeps,
  worldId: string,
  scene: string,
  user: string,
  token: string | undefined,
): Promise<{ room: string; host: boolean }> {
  let id: string;
  try {
    id = uuid(worldId);
  } catch {
    throw new ApiError(4400, "INVALID_WORLD", "家园地址无效。");
  }
  if (!presenceSceneSchema.safeParse(scene).success)
    throw new ApiError(4400, "INVALID_SCENE", "区域无效。");
  const { rows } = await deps.db.pool.query(
    "SELECT * FROM worlds WHERE id=$1",
    [id],
  );
  const row = rows[0];
  if (!row) throw new ApiError(4404, "WORLD_NOT_FOUND", "找不到这个家园。");
  const host = row.owner_id === user;
  if (!host) {
    if (row.sharing !== "link")
      throw new ApiError(4403, "SHARING_DISABLED", "这个家园没有开放参观。");
    if (!token || token !== row.share_token)
      throw new ApiError(4403, "INVALID_SHARE_TOKEN", "参观链接已失效。");
  }
  if (row.snapshot?.scene !== "island")
    throw new ApiError(4400, "INVALID_PARENT", "请使用主岛的地址。");
  if (scene !== "island") {
    const child = await deps.db.pool.query(
      "SELECT 1 FROM world_scenes WHERE parent_id=$1 AND scene_key=$2",
      [id, scene],
    );
    if (!child.rows.length)
      throw new ApiError(4404, "SCENE_NOT_CREATED", "这处小天地还未开放。");
  }
  return { room: `${id}:${scene}`, host };
}

/**
 * GET /api/presence?world=<parentId>&scene=<key>&t=<shareToken> — the
 * realtime channel for co-present players. The WebSocket upgrade is a GET,
 * so the global Origin hook (which only covers mutating verbs) does not
 * protect it: this handler re-checks Origin itself, then the session
 * cookie, then world access, before the socket joins any room.
 */
export function registerPresence(fastify: FastifyInstance, deps: PresenceDeps) {
  const registry = new RoomRegistry();
  const offAccess = deps.db.onAccessChange((event) => {
    if (event.kind === "world") registry.revokeVisitors(event.id, event.token);
    if (event.kind === "unavailable") registry.closeAll();
  });
  fastify.addHook("onClose", async () => {
    offAccess();
    registry.closeAll();
  });
  fastify.get("/api/presence", { websocket: true }, (socket, req) => {
    let room: string | null = null,
      connId: string | null = null,
      isHost = false,
      strikes = 0,
      lastBubble = 0,
      lastAgents = 0,
      posTimes: number[] = [],
      alive = true,
      settled = false;
    let sessionHash = "",
      sessionExpires = 0,
      expiry: NodeJS.Timeout | undefined;
    const offRevocation = deps.auth.onSessionRevoked((hash, expiresAt) => {
      if (
        hash === sessionHash &&
        (expiresAt === undefined || expiresAt !== sessionExpires)
      )
        close(4401, "SESSION_REVOKED");
    });
    const finish = () => {
      if (settled) return;
      settled = true;
    };
    const close = (code: number, why: string) => {
      finish();
      socket.close(code, why);
    };
    const cleanup = () => {
      finish();
      clearInterval(pinger);
      clearTimeout(expiry);
      offRevocation();
      const pending = waiter;
      waiter = null;
      pending?.(null);
      queued.length = 0;
      if (room && connId) {
        registry.leave(room, connId);
        registry.broadcast(room, { type: "leave", id: connId });
      }
    };
    const pinger = setInterval(() => {
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
    }, 30_000);
    socket.on("pong", () => {
      alive = true;
    });
    socket.on("close", cleanup);
    socket.on("error", cleanup);
    // Clients fire their hello the instant the socket opens, while the
    // handshake above is still awaiting database round-trips — frames that
    // arrive before a listener exists would be dropped by the emitter. So
    // queue everything through one dispatcher from the very first tick.
    const queued: Buffer[] = [];
    let waiter: ((raw: Buffer | null) => void) | null = null;
    socket.on("message", (raw: Buffer) => {
      if (settled) return;
      if (raw.length > 4096 || queued.length >= 32)
        return close(4400, "INVALID_MESSAGE");
      if (waiter) {
        const w = waiter;
        waiter = null;
        w(raw);
      } else queued.push(raw);
    });
    const nextRaw = (timeoutMs: number) =>
      new Promise<Buffer | null>((resolve) => {
        const drain = queued.shift();
        if (drain) return resolve(drain);
        if (settled) return resolve(null);
        // timeoutMs <= 0 means wait indefinitely for the next frame.
        const timer =
          timeoutMs > 0
            ? setTimeout(() => {
                waiter = null;
                resolve(null);
              }, timeoutMs)
            : null;
        waiter = (raw) => {
          if (timer) clearTimeout(timer);
          resolve(raw);
        };
      });

    void (async () => {
      if (!deps.db.realtimeReady)
        return close(1012, "ACCESS_CHANNEL_UNAVAILABLE");
      const origin = req.headers.origin;
      if (!origin || !deps.config.origins.includes(origin))
        return close(4403, "INVALID_ORIGIN");
      let user: { id: string };
      try {
        const session = await deps.auth.sessionInfo(req);
        user = session.user;
        sessionHash = session.tokenHash;
        sessionExpires = session.expiresAt;
        expiry = setTimeout(
          () => close(4401, "SESSION_EXPIRED"),
          Math.max(1, session.expiresAt - Date.now()),
        );
      } catch {
        return close(4401, "UNAUTHENTICATED");
      }
      const q = req.query as Record<string, unknown>;
      const rawWorld = typeof q.world === "string" ? q.world : "";
      const rawScene = typeof q.scene === "string" ? q.scene : "";
      const rawToken = typeof q.t === "string" ? q.t : undefined;
      try {
        const resolved = await resolveRoom(
          deps,
          rawWorld,
          rawScene,
          user.id,
          rawToken,
        );
        room = resolved.room;
        isHost = resolved.host;
      } catch (e) {
        if (e instanceof ApiError) {
          const body = e.getResponse() as { error?: { code?: string } };
          return close(e.getStatus(), body.error?.code ?? "PRESENCE_DENIED");
        }
        return close(4400, "PRESENCE_ERROR");
      }

      // The first frame must be a valid hello, within 5 seconds.
      const first = await nextRaw(5000);
      let hello: { name: string; avatar: AvatarWire } | null = null;
      if (first && first.length <= 4096) {
        try {
          const parsed = presenceClientSchema.parse(JSON.parse(String(first)));
          if (parsed.type === "hello")
            hello = { name: parsed.name, avatar: parsed.avatar };
        } catch {
          hello = null;
        }
      }
      if (!hello) return close(4400, "INVALID_HELLO");

      // Revalidate grants after waiting for hello; logout/sharing may have
      // changed while the socket was completing its handshake.
      try {
        await deps.auth.current(req);
        await resolveRoom(
          deps,
          String(q.world ?? ""),
          String(q.scene ?? ""),
          user.id,
          typeof q.t === "string" ? q.t : undefined,
        );
      } catch {
        return close(4403, "ACCESS_CHANGED");
      }
      if (settled) return;
      connId = randomUUID();
      const conn: RoomConn = {
        id: connId,
        ...hello,
        host: isHost,
        token: typeof q.t === "string" ? q.t : undefined,
        user: user.id,
        session: sessionOf(req.headers.cookie),
        socket,
        lastPos: null,
      };
      registry.join(room, conn);
      // Permission safety net: the handshake checked access once, and REST
      // revocations evict connected sockets immediately — but a session
      // deleted by other means, an expired token or a missed notice would
      // otherwise keep an authorised-at-join connection alive forever.
      // Re-running both checks every 30s bounds that window.
      const recheck = setInterval(() => {
        void (async () => {
          try {
            await deps.auth.current(req);
            await resolveRoom(deps, rawWorld, rawScene, user.id, rawToken);
          } catch (e) {
            if (e instanceof ApiError) {
              const body = e.getResponse() as { error?: { code?: string } };
              close(e.getStatus(), body.error?.code ?? "PRESENCE_DENIED");
            } else close(4401, "SESSION_ENDED");
            clearInterval(recheck);
          }
        })();
      }, 30_000);
      socket.once("close", () => clearInterval(recheck));
      socket.send(
        JSON.stringify({
          type: "welcome",
          you: connId,
          host: isHost,
          players: registry.snapshot(room).filter((p) => p.id !== connId),
        } satisfies PresenceServerMessage),
      );
      // Replay everyone's last pose so the newcomer sees where they stand.
      for (const other of registry.rooms.get(room)?.values() ?? [])
        if (other.id !== connId && other.lastPos)
          socket.send(
            JSON.stringify({ type: "pos", id: other.id, ...other.lastPos }),
          );
      registry.broadcast(
        room,
        {
          type: "join",
          player: {
            id: connId,
            name: hello.name,
            avatar: hello.avatar,
            host: isHost,
          },
        },
        connId,
      );

      // Then a single pump handles every later frame.
      for (;;) {
        const raw = await nextRaw(0);
        if (!raw) return; // settled: close handler is doing the cleanup
        // Agent frames carry up to 24 NPC poses, so the cap is generous.
        if (raw.length > 4096) return close(4400, "INVALID_MESSAGE");
        let parsed: ReturnType<typeof presenceClientSchema.parse>;
        try {
          parsed = presenceClientSchema.parse(JSON.parse(String(raw)));
        } catch {
          if (++strikes >= 3) return close(4400, "INVALID_MESSAGE");
          continue;
        }
        if (parsed.type === "hello") continue;
        if (!room || !connId) return;
        if (parsed.type === "pos") {
          const now = Date.now();
          posTimes = posTimes.filter((t) => now - t < 1000);
          if (posTimes.length >= 20) continue; // client throttles; hard cap anyway
          posTimes.push(now);
          conn.lastPos = {
            x: parsed.x,
            z: parsed.z,
            yaw: parsed.yaw,
            moving: parsed.moving,
          };
          registry.broadcast(
            room,
            {
              type: "pos",
              id: connId,
              x: parsed.x,
              z: parsed.z,
              yaw: parsed.yaw,
              moving: parsed.moving,
            },
            connId,
          );
        } else if (parsed.type === "bubble") {
          const now = Date.now();
          if (now - lastBubble < 800) continue;
          lastBubble = now;
          registry.broadcast(room, { ...parsed, id: connId, at: now }, connId);
        } else if (parsed.type === "agents") {
          // Only the host simulates residents; visitor frames are dropped.
          if (!isHost) continue;
          const now = Date.now();
          if (now - lastAgents < 150) continue; // ≈6.6/s hard cap
          lastAgents = now;
          registry.broadcast(
            room,
            { type: "agents", id: connId, agents: parsed.list },
            connId,
          );
        }
      }
    })();
  });
  return registry;
}
