import {
  Controller,
  Get,
  Post,
  Put,
  Param,
  Req,
  Res,
  Body,
  Inject,
  Injectable,
} from "@nestjs/common";
import type { FastifyRequest, FastifyReply } from "fastify";
import { randomUUID, randomInt, createHash, randomBytes } from "node:crypto";
import {
  worldSchema,
  createWorldSchema,
  saveWorldSchema,
  leaseSchema,
  shareUpdateRequestSchema,
  visitPlaceRequestSchema,
  presenceSceneSchema,
  type WorldRecord,
  type SharingStatus,
  type VisitIsland,
} from "@island/contracts";
import {
  createWorld,
  subScenes,
  validatePlacement,
} from "@island/world-core";
import { Database } from "./database.js";
import { AuthService } from "./auth.js";
import { ApiError, uuid } from "./errors.js";
import { CONFIG, type Config } from "./config.js";
import { PresenceHub } from "./presence.js";
function record(row: Record<string, any>): WorldRecord {
  return {
    id: row.id,
    revision: row.revision,
    snapshot: row.snapshot,
    updatedAt: new Date(row.updated_at ?? row.updatedAt).toISOString(),
  };
}
@Injectable()
export class WorldsService {
  constructor(
    @Inject(Database) private db: Database,
    @Inject(CONFIG) private config: Config,
    @Inject(PresenceHub) private presence: PresenceHub,
  ) {}
  async list(owner: string) {
    const { rows } = await this.db.pool.query(
      "SELECT w.* FROM worlds w WHERE owner_id=$1 AND NOT EXISTS (SELECT 1 FROM world_scenes s WHERE s.world_id=w.id) ORDER BY updated_at DESC",
      [owner],
    );
    return rows.map(record);
  }
  async read(id: string, owner: string) {
    const { rows } = await this.db.pool.query(
      "SELECT * FROM worlds WHERE id=$1 AND owner_id=$2",
      [uuid(id), owner],
    );
    if (!rows[0])
      throw new ApiError(404, "WORLD_NOT_FOUND", "找不到这个家园。");
    return record(rows[0]);
  }
  async create(owner: string, body: unknown) {
    const parsed = createWorldSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_WORLD", "家园名称或种子无效。");
    const id = randomUUID(),
      snapshot = createWorld(parsed.data.seed, parsed.data.name);
    return this.db.transaction(async (c) => {
      const row = (
        await c.query(
          "INSERT INTO worlds(id,owner_id,revision,snapshot) VALUES($1,$2,1,$3) RETURNING *",
          [id, owner, JSON.stringify(snapshot)],
        )
      ).rows[0];
      await c.query(
        "INSERT INTO world_revisions(world_id,revision,snapshot) VALUES($1,1,$2)",
        [id, JSON.stringify(snapshot)],
      );
      return record(row);
    });
  }
  async enterScene(id: string, owner: string, scene: string) {
    uuid(id);
    const def = (subScenes as Record<string, { create: (seed: number) => any }>)[
      scene
    ];
    if (!def)
      throw new ApiError(404, "SCENE_NOT_FOUND", "这个区域还未开放。");
    return this.db.transaction(async (c) => {
      const parent = (
        await c.query(
          "SELECT * FROM worlds WHERE id=$1 AND owner_id=$2 FOR UPDATE",
          [id, owner],
        )
      ).rows[0];
      if (!parent)
        throw new ApiError(404, "WORLD_NOT_FOUND", "找不到这个家园。");
      const parsed = worldSchema.safeParse(parent.snapshot);
      if (!parsed.success || parsed.data.scene !== "island")
        throw new ApiError(422, "INVALID_PARENT", "请从主岛进入这个区域。");
      const existing = (
        await c.query(
          "SELECT w.* FROM world_scenes s JOIN worlds w ON w.id=s.world_id WHERE s.parent_id=$1 AND s.scene_key=$2",
          [id, scene],
        )
      ).rows[0];
      if (existing) return record(existing);
      const childId = randomUUID(),
        snapshot = def.create(parent.snapshot.seed);
      const row = (
        await c.query(
          "INSERT INTO worlds(id,owner_id,revision,snapshot) VALUES($1,$2,1,$3) RETURNING *",
          [childId, owner, JSON.stringify(snapshot)],
        )
      ).rows[0];
      await c.query(
        "INSERT INTO world_scenes(parent_id,scene_key,world_id) VALUES($1,$2,$3)",
        [id, scene, childId],
      );
      await c.query(
        "INSERT INTO world_revisions(world_id,revision,snapshot) VALUES($1,1,$2)",
        [childId, JSON.stringify(snapshot)],
      );
      return record(row);
    });
  }
  async lease(id: string, owner: string, body: unknown) {
    uuid(id);
    const parsed = leaseSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_LEASE", "无效的设备标识。");
    const p = parsed.data;
    return this.db.transaction(async (c) => {
      const w = (
        await c.query(
          "SELECT id FROM worlds WHERE id=$1 AND owner_id=$2 FOR UPDATE",
          [id, owner],
        )
      ).rows[0];
      if (!w) throw new ApiError(404, "WORLD_NOT_FOUND", "找不到这个家园。");
      const old = (
        await c.query("SELECT * FROM world_leases WHERE world_id=$1", [id])
      ).rows[0];
      if (
        old &&
        new Date(old.expires_at) > new Date() &&
        old.device_id !== p.deviceId &&
        !p.takeover
      )
        throw new ApiError(
          409,
          "LEASE_HELD",
          "另一台设备正在编辑，可明确接管后继续。",
        );
      const token = old
        ? Number(old.token) +
          (old.device_id === p.deviceId && new Date(old.expires_at) > new Date()
            ? 0
            : 1)
        : 1;
      const row = (
        await c.query(
          "INSERT INTO world_leases(world_id,device_id,token,expires_at) VALUES($1,$2,$3,now()+interval '90 seconds') ON CONFLICT(world_id) DO UPDATE SET device_id=excluded.device_id,token=excluded.token,expires_at=excluded.expires_at RETURNING *",
          [id, p.deviceId, token],
        )
      ).rows[0];
      return { token, expiresAt: new Date(row.expires_at).toISOString() };
    });
  }
  private shareStatus(row: Record<string, any>): SharingStatus {
    return {
      sharing: row.sharing,
      shareToken: row.share_token ?? null,
      shareUrl:
        row.sharing === "link" && row.share_token
          ? `${this.config.origin}/visit/${row.id}?t=${row.share_token}`
          : null,
      plant: row.sharing === "link" && row.share_plant === true,
    };
  }
  /** Toggle link sharing. Every switch to 'link' mints a fresh token, so
   *  turning sharing off invalidates previously handed-out links at once. */
  async setSharing(id: string, owner: string, body: unknown) {
    uuid(id);
    const parsed = shareUpdateRequestSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_SHARING", "分享设置无效。");
    return this.db.transaction(async (c) => {
      const row = (
        await c.query(
          "SELECT * FROM worlds WHERE id=$1 AND owner_id=$2 FOR UPDATE",
          [id, owner],
        )
      ).rows[0];
      if (!row)
        throw new ApiError(404, "WORLD_NOT_FOUND", "找不到这个家园。");
      // A fresh token only on private→link: later tweaks (like opening
      // planting) must not invalidate links people already hold.
      const token =
        parsed.data.sharing === "link"
          ? row.sharing === "link"
            ? row.share_token
            : randomBytes(16).toString("base64url")
          : null;
      // plant defaults to "keep as-is"; forcing private also clears it.
      const plant = parsed.data.plant ?? row.share_plant === true;
      const next = (
        await c.query(
          "UPDATE worlds SET sharing=$2,share_token=$3,share_plant=$4 WHERE id=$1 RETURNING *",
          [id, parsed.data.sharing, token, plant && parsed.data.sharing === "link"],
        )
      ).rows[0];
      return this.shareStatus(next);
    });
  }
  async sharingStatus(id: string, owner: string) {
    const { rows } = await this.db.pool.query(
      "SELECT * FROM worlds WHERE id=$1 AND owner_id=$2",
      [uuid(id), owner],
    );
    if (!rows[0])
      throw new ApiError(404, "WORLD_NOT_FOUND", "找不到这个家园。");
    return this.shareStatus(rows[0]);
  }
  /** Visitors are any logged-in players with the share token; the owner
   *  always passes. Never creates anything — strictly read-only. */
  private visitRow(id: string, user: string, token: unknown) {
    return this.db.pool
      .query(
        "SELECT w.*, u.name AS owner_name FROM worlds w JOIN users u ON u.id=w.owner_id WHERE w.id=$1",
        [uuid(id)],
      )
      .then(({ rows }) => {
        const row = rows[0];
        if (!row)
          throw new ApiError(404, "WORLD_NOT_FOUND", "找不到这个家园。");
        if (row.owner_id !== user) {
          if (row.sharing !== "link")
            throw new ApiError(403, "SHARING_DISABLED", "这个家园没有开放参观。");
          if (typeof token !== "string" || token !== row.share_token)
            throw new ApiError(403, "INVALID_SHARE_TOKEN", "参观链接已失效。");
        }
        return row as Record<string, any> & { owner_name: string };
      });
  }
  async visitIsland(id: string, user: string, token: unknown) {
    const row = await this.visitRow(id, user, token);
    const parsed = worldSchema.safeParse(row.snapshot);
    if (!parsed.success || parsed.data.scene !== "island")
      throw new ApiError(422, "INVALID_PARENT", "请从主岛开始参观。");
    const { rows } = await this.db.pool.query(
      "SELECT scene_key, world_id FROM world_scenes WHERE parent_id=$1",
      [row.id],
    );
    const island: VisitIsland = {
      world: record(row),
      owner: { name: row.owner_name },
      scenes: rows.map((s) => ({ scene: s.scene_key, id: s.world_id })),
      plant: row.sharing === "link" && row.share_plant === true,
    };
    return island;
  }
  async visitScene(id: string, scene: string, user: string, token: unknown) {
    if (!presenceSceneSchema.safeParse(scene).success || scene === "island")
      throw new ApiError(404, "SCENE_NOT_FOUND", "这个区域还未开放。");
    const row = await this.visitRow(id, user, token);
    const parsed = worldSchema.safeParse(row.snapshot);
    if (!parsed.success || parsed.data.scene !== "island")
      throw new ApiError(422, "INVALID_PARENT", "请从主岛开始参观。");
    const child = (
      await this.db.pool.query(
        "SELECT w.* FROM world_scenes s JOIN worlds w ON w.id=s.world_id WHERE s.parent_id=$1 AND s.scene_key=$2",
        [row.id, scene],
      )
    ).rows[0];
    if (!child)
      throw new ApiError(404, "SCENE_NOT_CREATED", "这处小天地还未开放。");
    return record(child);
  }
  async save(id: string, owner: string, body: unknown) {
    uuid(id);
    const parsed = saveWorldSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(
        400,
        "INVALID_SNAPSHOT",
        "存档格式不正确或对象数量超出限制。",
      );
    const p = parsed.data,
      error = validatePlacement(p.snapshot);
    if (error) throw new ApiError(422, "INVALID_PLACEMENT", error);
    const requestHash = createHash("sha256")
      .update(JSON.stringify(p))
      .digest("hex");
    const outcome = await this.db.transaction(async (c) => {
      const row = (
        await c.query(
          "SELECT * FROM worlds WHERE id=$1 AND owner_id=$2 FOR UPDATE",
          [id, owner],
        )
      ).rows[0];
      if (!row) throw new ApiError(404, "WORLD_NOT_FOUND", "找不到这个家园。");
      const prior = (
        await c.query(
          "SELECT * FROM idempotency_records WHERE world_id=$1 AND key=$2",
          [id, p.idempotencyKey],
        )
      ).rows[0];
      if (prior) {
        if (prior.request_hash !== requestHash)
          throw new ApiError(
            409,
            "IDEMPOTENCY_MISMATCH",
            "同一个提交标识不能用于不同修改。",
          );
        return { result: prior.result as WorldRecord, changed: false as const };
      }
      if (row.revision !== p.baseRevision)
        throw new ApiError(
          409,
          "REVISION_CONFLICT",
          "云端已有更新，本地草稿已保留。请载入云端或将草稿另存。",
        );
      const lease = (
        await c.query("SELECT * FROM world_leases WHERE world_id=$1", [id])
      ).rows[0];
      if (
        !lease ||
        lease.device_id !== p.deviceId ||
        Number(lease.token) !== p.leaseToken ||
        new Date(lease.expires_at) <= new Date()
      )
        throw new ApiError(
          409,
          "LEASE_LOST",
          "编辑权已过期或被接管，本地草稿已保留。",
        );
      if (p.snapshot.scene !== row.snapshot.scene)
        throw new ApiError(
          422,
          "IMMUTABLE_SCENE",
          "不能把当前场景替换成另一种场景。",
        );
      if (p.snapshot.seed !== row.snapshot.seed)
        throw new ApiError(422, "IMMUTABLE_SEED", "世界种子不能在保存时更换。");
      const next = (
        await c.query(
          "UPDATE worlds SET snapshot=$1,revision=revision+1,updated_at=now() WHERE id=$2 RETURNING *",
          [JSON.stringify(p.snapshot), id],
        )
      ).rows[0];
      await c.query(
        "INSERT INTO world_revisions(world_id,revision,snapshot) VALUES($1,$2,$3)",
        [id, next.revision, JSON.stringify(p.snapshot)],
      );
      const result = record(next);
      await c.query(
        "INSERT INTO idempotency_records(world_id,key,request_hash,result) VALUES($1,$2,$3,$4)",
        [id, p.idempotencyKey, requestHash, JSON.stringify(result)],
      );
      return { result, changed: true as const };
    });
    // Outside the transaction: tell the room (co-present visitors and the
    // owner's other tabs) that the world moved on.
    if (outcome.changed)
      await this.notifyRoom(id, outcome.result.revision);
    return outcome.result;
  }

  /** A visitor plants into the host's world: the server applies it
   *  authoritatively (no visitor lease), reusing the full rule engine.
   *  Retrying with the same entity id is a no-op that returns the current
   *  snapshot, so double-clicks cannot duplicate the plant. */
  async visitPlace(
    id: string,
    scene: string,
    user: string,
    token: unknown,
    body: unknown,
  ) {
    uuid(id);
    if (
      !presenceSceneSchema.safeParse(scene).success &&
      scene !== "island"
    )
      throw new ApiError(404, "SCENE_NOT_FOUND", "这个区域还未开放。");
    const parsed = visitPlaceRequestSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_PLACE", "种植请求无效。");
    const p = parsed.data;
    // Gentle per-user cap so a stray script cannot flood an island.
    this.notePlacement(user);
    const outcome = await this.db.transaction(async (c) => {
      const parent = (
        await c.query("SELECT * FROM worlds WHERE id=$1 FOR UPDATE", [id])
      ).rows[0];
      if (!parent)
        throw new ApiError(404, "WORLD_NOT_FOUND", "找不到这个家园。");
      if (parent.owner_id !== user) {
        if (parent.sharing !== "link")
          throw new ApiError(403, "SHARING_DISABLED", "这个家园没有开放参观。");
        if (typeof token !== "string" || token !== parent.share_token)
          throw new ApiError(403, "INVALID_SHARE_TOKEN", "参观链接已失效。");
        if (!parent.share_plant)
          throw new ApiError(403, "PLANTING_DISABLED", "岛主还没有开放一起种植。");
      }
      if (parent.snapshot?.scene !== "island")
        throw new ApiError(422, "INVALID_PARENT", "请从主岛开始种植。");
      let target = parent,
        sceneKey = "island";
      if (scene !== "island") {
        const child = (
          await c.query(
            "SELECT w.*, s.scene_key AS scene_key FROM world_scenes s JOIN worlds w ON w.id=s.world_id WHERE s.parent_id=$1 AND s.scene_key=$2 FOR UPDATE",
            [id, scene],
          )
        ).rows[0];
        if (!child)
          throw new ApiError(404, "SCENE_NOT_CREATED", "这处小天地还未开放。");
        target = child;
        sceneKey = child.scene_key;
      }
      // Idempotent replay: the same entity id plants only once.
      if (p.id && target.snapshot.entities.some((e: any) => e.id === p.id))
        return { result: record(target), sceneKey, changed: false as const };
      const entities = [
        ...target.snapshot.entities,
        {
          id: p.id ?? randomUUID(),
          kind: p.kind,
          x: p.x,
          z: p.z,
          seed: randomInt(0, 4294967296),
          growth: 0,
        },
      ];
      const check = worldSchema.safeParse({
        ...target.snapshot,
        entities,
      });
      if (!check.success)
        throw new ApiError(422, "INVALID_PLACEMENT", "对象数量或数值超出了限制。");
      const error = validatePlacement(check.data);
      if (error) throw new ApiError(422, "INVALID_PLACEMENT", error);
      const next = (
        await c.query(
          "UPDATE worlds SET snapshot=$1,revision=revision+1,updated_at=now() WHERE id=$2 RETURNING *",
          [JSON.stringify(check.data), target.id],
        )
      ).rows[0];
      await c.query(
        "INSERT INTO world_revisions(world_id,revision,snapshot) VALUES($1,$2,$3)",
        [target.id, next.revision, JSON.stringify(check.data)],
      );
      return { result: record(next), sceneKey, changed: true as const };
    });
    if (outcome.changed)
      await this.notifyRoom(id, outcome.result.revision, outcome.sceneKey);
    return outcome.result;
  }

  /** Resolve which room a world save belongs to (island or child scene)
   *  and tell its members the world moved on. */
  private async notifyRoom(
    worldId: string,
    revision: number,
    sceneHint?: string,
  ) {
    if (sceneHint) {
      this.presence.notify(worldId, sceneHint, revision);
      return;
    }
    const { rows } = await this.db.pool.query(
      "SELECT scene_key FROM world_scenes WHERE world_id=$1",
      [worldId],
    );
    this.presence.notify(worldId, rows[0]?.scene_key ?? "island", revision);
  }

  /** In-memory sliding window: at most 30 visitor plants per minute. */
  private placements = new Map<string, number[]>();
  private notePlacement(user: string) {
    const now = Date.now();
    const times = (this.placements.get(user) ?? []).filter(
      (t) => now - t < 60_000,
    );
    if (times.length >= 30)
      throw new ApiError(429, "TOO_MANY_PLANTS", "种得太快啦，休息一下再试试。");
    times.push(now);
    this.placements.set(user, times);
  }
}


@Controller("worlds")
export class WorldsController {
  constructor(
    @Inject(AuthService) private auth: AuthService,
    @Inject(WorldsService) private worlds: WorldsService,
  ) {}
  @Get() async list(@Req() req: FastifyRequest) {
    return this.worlds.list((await this.auth.current(req)).id);
  }
  @Post() async create(@Req() req: FastifyRequest, @Body() body: unknown) {
    return this.worlds.create((await this.auth.current(req)).id, body);
  }
  @Get(":id") async read(@Req() req: FastifyRequest, @Param("id") id: string) {
    return this.worlds.read(id, (await this.auth.current(req)).id);
  }
  @Post(":id/scenes/:scene") async enterScene(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Param("scene") scene: string,
  ) {
    return this.worlds.enterScene(id, (await this.auth.current(req)).id, scene);
  }
  @Post(":id/lease") async lease(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.worlds.lease(id, (await this.auth.current(req)).id, body);
  }
  @Get(":id/sharing") async sharingStatus(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header("Cache-Control", "no-store");
    return this.worlds.sharingStatus(id, (await this.auth.current(req)).id);
  }
  @Put(":id/sharing") async setSharing(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.worlds.setSharing(id, (await this.auth.current(req)).id, body);
  }
  @Get(":id/visit") async visitIsland(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header("Cache-Control", "no-store");
    const user = await this.auth.current(req);
    return this.worlds.visitIsland(
      id,
      user.id,
      (req.query as Record<string, unknown>).t,
    );
  }
  @Get(":id/visit/:scene") async visitScene(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Param("scene") scene: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header("Cache-Control", "no-store");
    const user = await this.auth.current(req);
    return this.worlds.visitScene(
      id,
      scene,
      user.id,
      (req.query as Record<string, unknown>).t,
    );
  }
  @Post(":id/visit/:scene/place") async visitPlace(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Param("scene") scene: string,
    @Body() body: unknown,
  ) {
    const user = await this.auth.current(req);
    return this.worlds.visitPlace(
      id,
      scene,
      user.id,
      (req.query as Record<string, unknown>).t,
      body,
    );
  }
  @Put(":id") async save(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.worlds.save(id, (await this.auth.current(req)).id, body);
  }
}
