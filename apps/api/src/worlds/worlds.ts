import { verifyStarlightLayout } from "../residents/starlight-play.js";
import { hasCreationInteractions } from "@island/contracts";
import { verifyWorldCreations } from "../studio/creations.js";
import { syncShopFurniture } from "../payments/shop.js";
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
  buildingBudgets, hasBlockForms, hasBuildingDoors,
  islandGrid,
  worldSchema,
  createWorldSchema,
  saveWorldSchema,
  leaseSchema,
  shareUpdateRequestSchema,
  visitPlaceRequestSchema,
  presenceSceneSchema,
  type WorldOp,
  type WorldRecord,
  type WorldSnapshot,
  type SharingStatus,
  type VisitIsland,
  isRoomScene,
} from "@island/contracts";
import {
  applyWorldOps,
  canRebase,
  createWorld,
  diffWorld,
  subScenes,
  terrainScale,
  validatePlacement,
  hasBuilding,
  validateBuilding,
  operationTargets,
  operationDependencies,
} from "@island/world-core";
import type { PoolClient } from "@island/database";
import {
  checkBuildingClient, islandBuildingEnabled,
  requireBuilding,
  syncLayoutContent,
} from "./building.js";
import { Database } from "../core/database.js";
import { AuthService } from "../auth/auth.js";
import { ApiError, uuid } from "../core/errors.js";
import { CONFIG, type Config } from "../core/config.js";
import { PresenceHub } from "../core/presence.js";
import { SlidingWindow } from "../core/llm.js";
import { recordSeen } from "../content/journal.js";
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
  async create(owner: string, body: unknown, provider?: string) {
    const parsed = createWorldSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_WORLD", "家园名称或种子无效。");
    const id = randomUUID(),
      snapshot = createWorld(parsed.data.seed, parsed.data.name);
    return this.db.transaction(async (c) => {
      if (provider === "guest") {
        await c.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [owner]);
        const count = (
          await c.query(
            `SELECT count(*) FROM worlds w WHERE owner_id=$1 AND NOT EXISTS (
               SELECT 1 FROM world_scenes s WHERE s.world_id = w.id)`,
            [owner],
          )
        ).rows[0];
        if (Number(count.count) >= 1)
          throw new ApiError(
            403,
            "GUEST_LIMIT",
            "访客先保存一座自己的岛就好。想要更多，请用微信登录。",
          );
      }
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
    if (!isRoomScene(scene))
      throw new ApiError(404, "SCENE_NOT_FOUND", "这个区域还未开放。");
    const def = subScenes[scene];
    if (!def) throw new ApiError(404, "SCENE_NOT_FOUND", "这个区域还未开放。");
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
    const status = await this.db.transaction(async (c) => {
      const row = (
        await c.query(
          "SELECT * FROM worlds WHERE id=$1 AND owner_id=$2 FOR UPDATE",
          [id, owner],
        )
      ).rows[0];
      if (!row) throw new ApiError(404, "WORLD_NOT_FOUND", "找不到这个家园。");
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
          [
            id,
            parsed.data.sharing,
            token,
            plant && parsed.data.sharing === "link",
          ],
        )
      ).rows[0];
      return this.shareStatus(next);
    });
    // After the commit: visitors lose realtime access the moment sharing
    // goes private. Staying 'link' (e.g. planting tweaks) keeps the token,
    // so already-connected visitors are deliberately left alone.
    if (parsed.data.sharing !== "link") this.presence.evictVisitors(id);
    return status;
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
            throw new ApiError(
              403,
              "SHARING_DISABLED",
              "这个家园没有开放参观。",
            );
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
  /** Content on an island follows its owner. Callers who omit a world read
   *  their own configuration; a world id is allowed only when this user may
   *  already visit that island. */
  async readableOwner(userId: string, worldId?: string, token?: unknown) {
    if (!worldId) return userId;
    const row = await this.visitRow(worldId, userId, token);
    return row.owner_id as string;
  }
  /** A world row the user may read (owner or share-token visitor), used to
   *  resolve device speakers; same sharing rules as visits. Child scenes
   *  share their parent's sharing setting, like visit links do. */
  async readableWorld(id: string, user: string, token: unknown) {
    const { rows } = await this.db.pool.query(
      `SELECT w.id AS child_id, p.id AS root_id
       FROM worlds w
       LEFT JOIN world_scenes s ON s.world_id = w.id
       LEFT JOIN worlds p ON p.id = s.parent_id
       WHERE w.id = $1`,
      [uuid(id)],
    );
    const link = rows[0] as { child_id: string; root_id: string | null } | undefined;
    if (!link)
      throw new ApiError(404, "WORLD_NOT_FOUND", "找不到这个家园。");
    // Access is checked on the sharing root (the parent island, if any).
    const root = await this.visitRow(link.root_id ?? link.child_id, user, token);
    const row = await this.db.pool.query(
      "SELECT id, owner_id, snapshot FROM worlds WHERE id=$1",
      [uuid(id)],
    );
    return row.rows[0] as {
      id: string;
      owner_id: string;
      snapshot: unknown;
    };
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
    const publicSnapshot: WorldSnapshot = {
      ...child.snapshot,
      devices: (child.snapshot.devices ?? []).filter(
        (d: any) => d.placement.state === "placed",
      ),
    };
    return record({ ...child, snapshot: publicSnapshot });
  }
  async save(id: string, owner: string, body: unknown) {
    uuid(id);
    const conflict = () =>
      new ApiError(
        409,
        "REVISION_CONFLICT",
        "云端已有更新，本地草稿已保留。请载入云端或将草稿另存。",
      );
    const outcome = await this.db.transaction(async (c) => {
      const row = (
        await c.query(
          "SELECT * FROM worlds WHERE id=$1 AND owner_id=$2 FOR UPDATE",
          [id, owner],
        )
      ).rows[0];
      if (!row) throw new ApiError(404, "WORLD_NOT_FOUND", "找不到这个家园。");
      const modern = checkBuildingClient(body, row.snapshot);
      const parsed = saveWorldSchema.safeParse(body);
      if (!parsed.success)
        throw new ApiError(
          400,
          "INVALID_SNAPSHOT",
          "存档格式不正确或对象数量超出限制。",
        );
      const p = parsed.data;
      if ((row.snapshot.furniture?.length || p.operations.some(op => op.op === "furniture.put" || (op.op === "replace" && op.snapshot.furniture?.length))) && !p.capabilities?.includes("furnitureV1"))
        throw new ApiError(409, "CLIENT_UPGRADE_REQUIRED", "这座岛使用了家具，请更新客户端后再编辑。");
      if ((row.snapshot.creations?.length || p.operations.some(op => op.op === "creation.put" || (op.op === "replace" && op.snapshot.creations?.length))) && !p.capabilities?.includes("creationsV1"))
        throw new ApiError(409, "CLIENT_UPGRADE_REQUIRED", "这座岛使用了造物，请更新客户端后再编辑。");
      if (
        !p.capabilities?.includes("creationInteractionsV1") &&
        ((row.snapshot.creations ?? []).some(
          (f: import("@island/contracts").CreationPlacement) => hasCreationInteractions(f.blueprint),
        ) || p.operations.some(op =>
          op.op === "creation.put"
            ? op.value && hasCreationInteractions(op.value.blueprint)
            : op.op === "replace" && (op.snapshot.creations ?? []).some(f => hasCreationInteractions(f.blueprint)),
        ))
      )
        throw new ApiError(409, "CLIENT_UPGRADE_REQUIRED", "这座岛使用了造物交互，请更新客户端后再编辑。");
      const requestHash = createHash("sha256")
        .update(JSON.stringify(p))
        .digest("hex");
      const extensionOps = p.operations.some(
        (op) =>
          op.op === "block.set" ||
          op.op === "device.put" ||
          op.op === "entity.support" ||
          (op.op === "replace" && hasBuilding(op.snapshot)),
      );
      if (extensionOps) {
        requireBuilding();
        if (!modern)
          throw new ApiError(
            409,
            "CLIENT_UPGRADE_REQUIRED",
            "请使用支持建造的客户端。",
          );
      }
      if (modern && operationTargets(p.operations).size > buildingBudgets.layoutTargets)
        throw new ApiError(
          413,
          "QUOTA_EXCEEDED",
          "单次布局最多修改 256 个目标，请使用完整备份导入大型布局。",
        );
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
        return {
          result: prior.result.commitId
            ? { ...record(row), receipt: prior.result }
            : await this.savedRecord(c, id, prior.result),
          changed: false as const,
        };
      }
      const terrain = terrainScale(p.operations);
      if (terrain) {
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
            "大范围修改需要编辑权。编辑权已过期或被接管，本地草稿已保留。",
          );
      }
      const replacing =
        p.operations[0]?.op === "replace" ? p.operations[0].snapshot : null;
      if (replacing && replacing.scene !== row.snapshot.scene)
        throw new ApiError(
          422,
          "IMMUTABLE_SCENE",
          "不能把当前场景替换成另一种场景。",
        );
      if (replacing && replacing.seed !== row.snapshot.seed)
        throw new ApiError(422, "IMMUTABLE_SEED", "世界种子不能在保存时更换。");
      const target: WorldSnapshot = row.snapshot;
      if (row.revision !== p.baseRevision) {
        if (terrain) throw conflict();
        const logs = (
          await c.query(
            "SELECT revision,targets FROM world_operation_log WHERE world_id=$1 AND revision>$2 ORDER BY revision",
            [id, p.baseRevision],
          )
        ).rows;
        if (modern || hasBuilding(row.snapshot)) {
          if (logs.length !== row.revision - p.baseRevision) throw conflict();
          const touched = operationDependencies(p.operations, row.snapshot);
          if (
            logs.some((log) =>
              log.targets.some(
                (key: string) => key === "*" || touched.has(key),
              ),
            )
          )
            throw conflict();
        } else {
          const base = (
            await c.query(
              "SELECT snapshot FROM world_revisions WHERE world_id=$1 AND revision=$2",
              [id, p.baseRevision],
            )
          ).rows[0];
          if (
            !base ||
            !canRebase(p.operations, diffWorld(base.snapshot, row.snapshot))
          )
            throw conflict();
        }
      }
      let applied;
      try {
        applied = applyWorldOps(target, p.operations);
      } catch {
        throw conflict();
      }
      if (!applied.ok)
        throw applied.code === "CONFLICT"
          ? conflict()
          : new ApiError(
              422,
              "INVALID_PLACEMENT",
              "对象数量或数值超出了限制。",
            );
      if (hasBuildingDoors(applied.snapshot.construction) && !p.capabilities?.includes("buildingDoorsV1"))
        throw new ApiError(409, "CLIENT_UPGRADE_REQUIRED", "请更新客户端后再保存木门。");
      if (hasBlockForms(applied.snapshot.construction) && !p.capabilities?.includes("blockFormsV1"))
        throw new ApiError(409, "CLIENT_UPGRADE_REQUIRED", "请更新客户端后再保存半砖或楼梯。");
      const effectiveOps = diffWorld(target, applied.snapshot);
      if (target.construction?.gridId === islandGrid.id || applied.snapshot.construction?.gridId === islandGrid.id) {
        if (!p.capabilities?.includes("islandBuildingV1"))
          throw new ApiError(409, "CLIENT_UPGRADE_REQUIRED", "请更新客户端后再保存主岛宅地。");
        if (!islandBuildingEnabled() && (target.construction?.gridId !== applied.snapshot.construction?.gridId ||
          effectiveOps.some(op => op.op === "block.set")))
          throw new ApiError(403, "FEATURE_DISABLED", "主岛宅地建造暂未开放。");
      }
      if (terrainScale(effectiveOps) && !terrain)
        throw new ApiError(
          409,
          "LEASE_LOST",
          "连带收起多个装置需要取得编辑权后再提交。",
        );
      const error = validatePlacement(applied.snapshot);
      if (error) throw new ApiError(422, "INVALID_PLACEMENT", error);
      await verifyStarlightLayout(c, id, applied.snapshot);
      await syncLayoutContent(c, id, owner, target, applied.snapshot);
      await verifyWorldCreations(c, owner, applied.snapshot);
      await syncShopFurniture(c, owner, id, target, applied.snapshot);
      const next = await this.commitRevision(
        c,
        id,
        applied.snapshot,
        effectiveOps,
        target,
      );
      const result = record(next);
      // A creation standing on the owner's own island is a deed the server
      // has seen itself, so it — not the browser — writes it to the journal,
      // in the same transaction as the save that put it there. Once: after
      // that the journal holds the fact, and the save goes on as before.
      const deeds =
        row.snapshot.scene === "island" && applied.snapshot.creations?.length
          ? await recordSeen(c, owner, { type: "creation.placed" })
          : [];
      // 新协议保存独立的紧凑提交回执，重试返回当前世界；旧协议仍引用
      // 历史版本。两种方式都不在每份幂等记录里重复存储整个家园。
      await c.query(
        "INSERT INTO idempotency_records(world_id,key,request_hash,result) VALUES($1,$2,$3,$4)",
        [
          id,
          p.idempotencyKey,
          requestHash,
          JSON.stringify(
            modern
              ? { commitId: p.idempotencyKey, appliedRevision: result.revision }
              : { revision: result.revision, updatedAt: result.updatedAt },
          ),
        ],
      );
      await this.pruneHistory(c, id);
      return {
        result: {
          ...(modern
            ? {
                ...result,
                receipt: {
                  commitId: p.idempotencyKey,
                  appliedRevision: result.revision,
                },
              }
            : result),
          // What this save earned, for the browser to say aloud. Absent when
          // it earned nothing, and on a retry, which earns nothing again.
          ...(deeds.length ? { deeds } : {}),
        },
        changed: true as const,
      };
    });
    // Outside the transaction: tell the room (co-present visitors and the
    // owner's other tabs) that the world moved on.
    if (outcome.changed) await this.notifyRoom(id, outcome.result.revision);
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
    if (!presenceSceneSchema.safeParse(scene).success && scene !== "island")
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
          throw new ApiError(
            403,
            "PLANTING_DISABLED",
            "岛主还没有开放一起种植。",
          );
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
        throw new ApiError(
          422,
          "INVALID_PLACEMENT",
          "对象数量或数值超出了限制。",
        );
      const error =
        validatePlacement(check.data) ||
        validateBuilding(check.data, target.snapshot);
      if (error) throw new ApiError(422, "INVALID_PLACEMENT", error);
      await verifyStarlightLayout(c, target.id, check.data);
      const placed = check.data.entities.at(-1)!;
      const next = await this.commitRevision(c, target.id, check.data, [
        { op: "place", entity: placed },
      ]);
      await this.pruneHistory(c, target.id);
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
      "SELECT parent_id,scene_key FROM world_scenes WHERE world_id=$1",
      [worldId],
    );
    this.presence.notify(
      rows[0]?.parent_id ?? worldId,
      rows[0]?.scene_key ?? "island",
      revision,
    );
  }

  /** Write the checkpoint and the operations that produced it. */
  private async commitRevision(
    c: PoolClient,
    worldId: string,
    snapshot: WorldSnapshot,
    operations: WorldOp[],
    before?: WorldSnapshot,
  ) {
    const next = (
      await c.query(
        "UPDATE worlds SET snapshot=$1,revision=revision+1,updated_at=now() WHERE id=$2 RETURNING *",
        [JSON.stringify(snapshot), worldId],
      )
    ).rows[0];
    await c.query(
      "INSERT INTO world_revisions(world_id,revision,snapshot,operations) VALUES($1,$2,$3,$4)",
      [
        worldId,
        next.revision,
        JSON.stringify(snapshot),
        JSON.stringify(operations),
      ],
    );
    await c.query(
      "INSERT INTO world_operation_log(world_id,revision,targets) VALUES($1,$2,$3)",
      [
        worldId,
        next.revision,
        JSON.stringify([
          ...new Set([
            ...operationDependencies(operations, before),
            ...operationDependencies(operations, snapshot),
          ]),
        ]),
      ],
    );
    return next;
  }

  /** 重放时还原当时的存档。旧记录里存过整份快照，新记录只存版本号。 */
  private async savedRecord(
    c: PoolClient,
    worldId: string,
    stored: {
      snapshot?: WorldRecord["snapshot"];
      revision: number;
      updatedAt: string;
    },
  ): Promise<WorldRecord> {
    if (stored.snapshot)
      return {
        id: worldId,
        revision: stored.revision,
        snapshot: stored.snapshot,
        updatedAt: stored.updatedAt,
      };
    const row = (
      await c.query(
        "SELECT snapshot FROM world_revisions WHERE world_id=$1 AND revision=$2",
        [worldId, stored.revision],
      )
    ).rows[0];
    if (!row)
      throw new ApiError(
        409,
        "IDEMPOTENCY_EXPIRED",
        "这次保存的记录已经过期，请载入云端后再试。",
      );
    return {
      id: worldId,
      revision: stored.revision,
      snapshot: row.snapshot,
      updatedAt: stored.updatedAt,
    };
  }

  /**
   * 新协议回执和目标变化记录保留 7 天，旧协议保留最近 3 条回执。
   * 快照保留最近 30 个版本、7 天内每小时 1 个版本及旧回执引用的版本。
   */
  private async pruneHistory(c: PoolClient, worldId: string) {
    await c.query(
      "DELETE FROM world_operation_log WHERE world_id=$1 AND created_at<now()-interval '7 days'",
      [worldId],
    );
    await c.query(
      `DELETE FROM idempotency_records
       WHERE world_id=$1
         AND ((result ? 'commitId' AND created_at<now()-interval '7 days') OR
          (NOT (result ? 'commitId') AND (world_id, key) NOT IN (
           SELECT world_id, key FROM idempotency_records
           WHERE world_id=$1 AND NOT (result ? 'commitId')
           ORDER BY created_at DESC, key DESC
           LIMIT 3
         )))`,
      [worldId],
    );
    await c.query(
      `DELETE FROM world_revisions
       WHERE world_id=$1
         AND revision NOT IN (
           SELECT revision FROM world_revisions
           WHERE world_id=$1 ORDER BY revision DESC LIMIT 30
         )
         AND revision NOT IN (
           SELECT DISTINCT ON (date_trunc('hour', created_at)) revision
           FROM world_revisions
           WHERE world_id=$1 AND created_at > now() - interval '7 days'
           ORDER BY date_trunc('hour', created_at), revision DESC
         )
         AND revision NOT IN (
           SELECT (result->>'revision')::int FROM idempotency_records
           WHERE world_id=$1 AND result ? 'revision'
         )`,
      [worldId],
    );
  }

  /** In-memory sliding window: at most 30 visitor plants per minute. */
  private placements = new SlidingWindow();
  private notePlacement(user: string) {
    if (!this.placements.allow(user, 30, 60_000))
      throw new ApiError(
        429,
        "TOO_MANY_PLANTS",
        "种得太快啦，休息一下再试试。",
      );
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
    const user = await this.auth.current(req);
    return this.worlds.create(user.id, body, user.provider);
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
