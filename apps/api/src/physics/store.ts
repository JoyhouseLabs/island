import { Inject, Injectable } from "@nestjs/common";
import { randomBytes, randomUUID } from "node:crypto";
import {
  createPhysicsWorldSchema,
  selectPhysicsHomeSchema,
  physicsSharingSchema,
  physicsSceneSchema,
  type User,
  type PhysicsScene,
} from "@island/contracts";
import {
  createPhysicsScene,
  sceneDefinition,
  physicsSceneDefinitions,
  assertSceneTemplate,
} from "@island/physics-core";
import { Database } from "../database.js";
import { ApiError, uuid } from "../errors.js";
import { CONFIG, type Config } from "../config.js";

export interface PhysicsSceneRow {
  id: string;
  world_id: string;
  scene_key: string;
  layout: PhysicsScene;
  layout_revision: number;
  checkpoint: unknown | null;
  checkpoint_revision: number;
  authority_epoch: string | null;
  access_revision: number;
  owner_id: string;
  sharing: string;
  share_token: string | null;
  interactive: boolean;
}
@Injectable()
export class PhysicsStore {
  constructor(
    @Inject(Database) readonly db: Database,
    @Inject(CONFIG) private config: Config,
  ) {}
  enabled() {
    if (!this.config.physicsEnabled)
      throw new ApiError(404, "NOT_FOUND", "在线物理尚未开放");
  }
  async create(user: User, input: unknown) {
    this.enabled();
    const parsed = createPhysicsWorldSchema.safeParse(input);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_WORLD", "世界名称或编号无效");
    const { id, name } = parsed.data;
    await this.db.transaction(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 104))", [
        user.id,
      ]);
      const existing = (
        await c.query("SELECT owner_id,name FROM physics_worlds WHERE id=$1", [
          id,
        ])
      ).rows[0];
      if (existing) {
        if (existing.owner_id !== user.id || existing.name !== name)
          throw new ApiError(409, "ID_CONFLICT", "世界编号已被使用");
        return;
      }
      const count = Number(
        (
          await c.query(
            "SELECT count(*) FROM physics_worlds WHERE owner_id=$1",
            [user.id],
          )
        ).rows[0].count,
      );
      if (count >= (user.provider === "guest" ? 1 : 10))
        throw new ApiError(409, "WORLD_LIMIT", "已达到世界数量上限");
      await c.query(
        "INSERT INTO physics_worlds(id,owner_id,name) VALUES($1,$2,$3)",
        [id, user.id, name],
      );
      const layout = createPhysicsScene("playground", randomUUID);
      await c.query(
        "INSERT INTO physics_scenes(id,world_id,scene_key,layout) VALUES($1,$2,$3,$4)",
        [layout.id, id, "playground", JSON.stringify(layout)],
      );
    });
    return this.world(id, user.id);
  }
  async home(user: User, input: unknown) {
    this.enabled();
    const parsed = selectPhysicsHomeSchema.safeParse(input);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_HOME", "家园编号无效");
    const id = await this.db.transaction(async (c) => {
      // The same account lock as world creation: concurrent first visits create one home.
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 104))", [
        user.id,
      ]);
      let worldId = parsed.data.worldId;
      if (worldId) {
        const owned = await c.query(
          "SELECT id FROM physics_worlds WHERE id=$1 AND owner_id=$2",
          [worldId, user.id],
        );
        if (!owned.rowCount)
          throw new ApiError(404, "WORLD_NOT_FOUND", "找不到自己的家园");
      } else {
        worldId = (
          await c.query(
            "SELECT h.world_id FROM physics_homes h JOIN physics_worlds w ON w.id=h.world_id WHERE h.user_id=$1 AND w.owner_id=$1",
            [user.id],
          )
        ).rows[0]?.world_id;
        worldId ??= (
          await c.query(
            "SELECT id FROM physics_worlds WHERE owner_id=$1 ORDER BY created_at DESC,id LIMIT 1",
            [user.id],
          )
        ).rows[0]?.id;
      }
      if (!worldId) {
        worldId = randomUUID();
        await c.query(
          "INSERT INTO physics_worlds(id,owner_id,name) VALUES($1,$2,$3)",
          [worldId, user.id, "我的家园"],
        );
      }
      // Match openScene's row lock when a direct subscene entry races home setup.
      await c.query("SELECT id FROM physics_worlds WHERE id=$1 FOR UPDATE", [
        worldId,
      ]);
      if (
        !(
          await c.query(
            "SELECT 1 FROM physics_scenes WHERE world_id=$1 AND scene_key='island'",
            [worldId],
          )
        ).rowCount
      ) {
        const layout = createPhysicsScene("island", randomUUID);
        await c.query(
          "INSERT INTO physics_scenes(id,world_id,scene_key,layout) VALUES($1,$2,'island',$3)",
          [layout.id, worldId, JSON.stringify(layout)],
        );
      }
      await c.query(
        "INSERT INTO physics_homes(user_id,world_id) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET world_id=excluded.world_id",
        [user.id, worldId],
      );
      return worldId;
    });
    return this.world(id, user.id);
  }
  async openScene(worldId: string, user: string, key: string) {
    this.enabled();
    uuid(worldId);
    if (!physicsSceneDefinitions.some((d) => d.key === key))
      throw new ApiError(404, "SCENE_UNAVAILABLE", "这个场景尚未开放");
    await this.db.transaction(async (c) => {
      const world = (
        await c.query(
          "SELECT id FROM physics_worlds WHERE id=$1 AND owner_id=$2 FOR UPDATE",
          [worldId, user],
        )
      ).rows[0];
      if (!world)
        throw new ApiError(404, "WORLD_NOT_FOUND", "只有岛主可以开辟场景");
      if (
        (
          await c.query(
            "SELECT 1 FROM physics_scenes WHERE world_id=$1 AND scene_key=$2",
            [worldId, key],
          )
        ).rowCount
      )
        return;
      const layout = createPhysicsScene(key, randomUUID);
      await c.query(
        "INSERT INTO physics_scenes(id,world_id,scene_key,layout) VALUES($1,$2,$3,$4)",
        [layout.id, worldId, key, JSON.stringify(layout)],
      );
    });
    return this.world(worldId, user);
  }
  async list(user: string) {
    this.enabled();
    return {
      items: (
        await this.db.pool.query(
          "SELECT id,name,created_at FROM physics_worlds WHERE owner_id=$1 ORDER BY created_at DESC",
          [user],
        )
      ).rows,
    };
  }
  async world(id: string, user: string, token?: string) {
    this.enabled();
    uuid(id);
    const row = (
      await this.db.pool.query("SELECT * FROM physics_worlds WHERE id=$1", [id])
    ).rows[0];
    if (!row) throw new ApiError(404, "WORLD_NOT_FOUND", "找不到这个世界");
    this.access(row, user, token);
    const owner = row.owner_id === user;
    return {
      id,
      name: row.name,
      owner,
      sharing: row.sharing,
      interactive: row.interactive,
      accessRevision: row.access_revision,
      shareToken: owner ? row.share_token : undefined,
      scenes: (
        await this.db.pool.query(
          "SELECT id,scene_key AS key,layout->>'name' AS name,layout->'template' AS template,layout_revision AS revision,checkpoint_revision,saved_at FROM physics_scenes WHERE world_id=$1 ORDER BY CASE WHEN scene_key='playground' THEN 0 ELSE 1 END,scene_key",
          [id],
        )
      ).rows,
    };
  }
  access(
    row: Pick<PhysicsSceneRow, "owner_id" | "sharing" | "share_token">,
    user: string,
    token?: string,
  ) {
    if (
      row.owner_id !== user &&
      (row.sharing !== "link" || !token || token !== row.share_token)
    )
      throw new ApiError(403, "ACCESS_DENIED", "参观链接已失效或尚未开放");
  }
  async scene(
    id: string,
    user: string,
    token?: string,
  ): Promise<PhysicsSceneRow> {
    this.enabled();
    uuid(id);
    const row = (
      await this.db.pool.query(
        "SELECT s.*,w.owner_id,w.sharing,w.share_token,w.interactive,w.access_revision FROM physics_scenes s JOIN physics_worlds w ON w.id=s.world_id WHERE s.id=$1",
        [id],
      )
    ).rows[0];
    if (!row) throw new ApiError(404, "SCENE_NOT_FOUND", "找不到这个场景");
    this.access(row, user, token);
    try {
      row.layout = physicsSceneSchema.parse(row.layout);
      assertSceneTemplate(row.layout);
      if (sceneDefinition(row.layout.template).key !== row.scene_key)
        throw new Error("场景身份不匹配");
    } catch {
      throw new ApiError(
        409,
        "SCENE_TEMPLATE_INVALID",
        "场景模板不匹配，请更新客户端或重新创建世界",
      );
    }
    return row;
  }
  async sharing(id: string, user: string, input: unknown) {
    this.enabled();
    uuid(id);
    const parsed = physicsSharingSchema.safeParse(input);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_SHARING", "分享设置无效");
    await this.db.transaction(async (c) => {
      const row = (
        await c.query(
          "SELECT * FROM physics_worlds WHERE id=$1 AND owner_id=$2 FOR UPDATE",
          [id, user],
        )
      ).rows[0];
      if (!row) throw new ApiError(404, "WORLD_NOT_FOUND", "找不到这个世界");
      if (row.access_revision !== parsed.data.expectedRevision)
        throw new ApiError(409, "REVISION_CONFLICT", "分享设置已更新，请刷新");
      const token =
        parsed.data.sharing === "link"
          ? (row.share_token ?? randomBytes(24).toString("base64url"))
          : null;
      await c.query(
        "UPDATE physics_worlds SET sharing=$2,share_token=$3,interactive=$4,access_revision=access_revision+1 WHERE id=$1",
        [id, parsed.data.sharing, token, parsed.data.interactive],
      );
    });
    return this.world(id, user);
  }
}
