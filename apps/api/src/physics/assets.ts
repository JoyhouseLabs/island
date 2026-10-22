import { Inject, Injectable } from "@nestjs/common";
import { createHash } from "node:crypto";
import {
  furnitureCatalog,
  physicsCreationAbilities,
  objectDefinitionSchema,
  savePhysicsCreationSchema,
  type ObjectDefinition,
  type ObjectInstance,
  type PhysicsCreationRecord,
  type PhysicsScene,
} from "@island/contracts";
import {
  officialPhysicsObjects,
  shopPhysicsDefinition,
} from "@island/physics-core";
import type { PoolClient } from "@island/database";
import { Database } from "../database.js";
import { ApiError } from "../errors.js";
import { lockShop } from "../shop.js";

const record = (row: any): PhysicsCreationRecord => ({
  id: row.definition_id,
  version: row.version,
  definition: objectDefinitionSchema.parse(row.definition),
  updatedAt: new Date(row.created_at).toISOString(),
});
@Injectable()
export class PhysicsAssets {
  constructor(@Inject(Database) private db: Database) {}
  async creations(user: string) {
    const rows = await this.db.pool.query(
      "SELECT v.* FROM physics_creations d JOIN physics_creation_versions v ON v.definition_id=d.id AND v.version=d.version WHERE d.user_id=$1 ORDER BY d.updated_at DESC,d.id",
      [user],
    );
    return { items: rows.rows.map(record) };
  }
  async saveCreation(user: string, input: unknown) {
    const parsed = savePhysicsCreationSchema.safeParse(input);
    if (!parsed.success)
      throw new ApiError(
        400,
        "INVALID_CREATION",
        parsed.error.issues[0]?.message ?? "作品无效",
      );
    const p = parsed.data,
      fingerprint = createHash("sha256")
        .update(JSON.stringify(p))
        .digest("hex");
    return this.db.transaction(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,106))", [
        user,
      ]);
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,107))", [
        p.id,
      ]);
      const prior = (
        await c.query(
          "SELECT * FROM physics_creation_saves WHERE user_id=$1 AND key=$2",
          [user, p.idempotencyKey],
        )
      ).rows[0];
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          throw new ApiError(
            409,
            "IDEMPOTENCY_MISMATCH",
            "保存编号已用于另一份作品",
          );
        return record(
          (
            await c.query(
              "SELECT * FROM physics_creation_versions WHERE definition_id=$1 AND version=$2",
              [prior.definition_id, prior.version],
            )
          ).rows[0],
        );
      }
      const current = (
        await c.query("SELECT * FROM physics_creations WHERE id=$1", [p.id])
      ).rows[0];
      if (current && current.user_id !== user)
        throw new ApiError(403, "CREATION_NOT_OWNED", "只能修改自己的作品");
      if ((current?.version ?? 0) !== p.expectedVersion)
        throw new ApiError(
          409,
          "CREATION_VERSION_CONFLICT",
          "作品已有新版本，请重新打开或另存为新作品",
        );
      if (p.expectedVersion >= 100)
        throw new ApiError(
          422,
          "CREATION_VERSION_LIMIT",
          "已达 100 个版本，请另存为新作品",
        );
      if (!current) {
        const n = Number(
          (
            await c.query(
              "SELECT count(*) FROM physics_creations WHERE user_id=$1",
              [user],
            )
          ).rows[0].count,
        );
        if (n >= 50)
          throw new ApiError(
            422,
            "CREATION_CAPACITY",
            "工坊最多保存 50 件作品",
          );
        await c.query(
          "INSERT INTO physics_creations(id,user_id,version) VALUES($1,$2,1)",
          [p.id, user],
        );
      }
      const version = p.expectedVersion + 1;
      const definition = objectDefinitionSchema.parse({
        id: `creation:${p.id}`,
        version,
        source: "creation",
        ...p.blueprint,
        abilities: physicsCreationAbilities(p.blueprint),
      });
      const row = (
        await c.query(
          "INSERT INTO physics_creation_versions(definition_id,version,definition) VALUES($1,$2,$3) RETURNING *",
          [p.id, version, JSON.stringify(definition)],
        )
      ).rows[0];
      await c.query(
        "UPDATE physics_creations SET version=$2,updated_at=$3 WHERE id=$1",
        [p.id, version, row.created_at],
      );
      await c.query(
        "INSERT INTO physics_creation_saves(user_id,key,fingerprint,definition_id,version) VALUES($1,$2,$3,$4,$5)",
        [user, p.idempotencyKey, fingerprint, p.id, version],
      );
      return record(row);
    });
  }
  async catalog(user: string) {
    const creations = await this.creations(user);
    const inventory = (
      await this.db.pool.query(
        'SELECT id,item_id AS "itemId",world_id AS "worldId",physics_scene_id AS "physicsSceneId" FROM shop_furniture WHERE user_id=$1 ORDER BY created_at,id',
        [user],
      )
    ).rows;
    return {
      items: officialPhysicsObjects(),
      shop: furnitureCatalog.map((d) => ({
        itemId: d.id,
        price: d.price,
        definition: shopPhysicsDefinition(d.id),
      })),
      creations: creations.items,
      inventory,
    };
  }
  async resolve(
    user: string,
    object: ObjectInstance,
  ): Promise<ObjectDefinition> {
    const official = officialPhysicsObjects().find(
      (d) =>
        d.id === object.definitionId && d.version === object.definitionVersion,
    );
    const item = furnitureCatalog.find(
      (d) =>
        `shop:${d.id}` === object.definitionId &&
        object.definitionVersion === 1,
    );
    if (item) {
      const stock = (
        await this.db.pool.query(
          "SELECT * FROM shop_furniture WHERE id=$1 AND user_id=$2 AND item_id=$3",
          [object.id, user, item.id],
        )
      ).rows[0];
      if (!stock)
        throw new ApiError(
          403,
          "ITEM_NOT_OWNED",
          "请从已购买的家具中选择，不能复制购买权益",
        );
      return shopPhysicsDefinition(item.id);
    }
    if (
      (
        await this.db.pool.query("SELECT 1 FROM shop_furniture WHERE id=$1", [
          object.id,
        ])
      ).rowCount
    )
      throw new ApiError(
        409,
        "RESERVED_OBJECT_ID",
        "这个物品编号已属于购买家具",
      );
    if (official) return official;
    const match = /^creation:([0-9a-f-]{36})$/.exec(object.definitionId);
    if (match) {
      const row = (
        await this.db.pool.query(
          "SELECT v.* FROM physics_creation_versions v JOIN physics_creations d ON d.id=v.definition_id WHERE d.id::text=$1 AND d.user_id=$2 AND v.version=$3",
          [match[1], user, object.definitionVersion],
        )
      ).rows[0];
      if (!row)
        throw new ApiError(
          403,
          "CREATION_NOT_OWNED",
          "找不到属于你的这个作品版本",
        );
      return objectDefinitionSchema.parse(row.definition);
    }
    throw new ApiError(400, "INVALID_DEFINITION", "该物品尚不能放置");
  }
  /** Run with the same transaction as layout+checkpoint, serializing all inventory locations. */
  async syncInventory(
    c: PoolClient,
    user: string,
    sceneId: string,
    before: PhysicsScene,
    after: PhysicsScene,
  ) {
    const purchased = (scene: PhysicsScene) =>
      scene.objects.filter((o) =>
        scene.definitions.some(
          (d) =>
            d.id === o.definitionId &&
            d.version === o.definitionVersion &&
            d.source === "shop",
        ),
      );
    const old = purchased(before),
      next = purchased(after);
    if (!old.length && !next.length) return;
    await lockShop(c, user);
    const stocks = (
      await c.query("SELECT * FROM shop_furniture WHERE user_id=$1", [user])
    ).rows;
    for (const object of next) {
      const stock = stocks.find((s) => s.id === object.id);
      if (
        !stock ||
        object.definitionId !== `shop:${stock.item_id}` ||
        object.definitionVersion !== 1
      )
        throw new ApiError(403, "ITEM_NOT_OWNED", "物品编号或购买权益不匹配");
      if (
        stock.world_id ||
        (stock.physics_scene_id && stock.physics_scene_id !== sceneId)
      )
        throw new ApiError(
          409,
          "FURNITURE_IN_USE",
          "这件家具已摆在另一场景，请先在那里收起",
        );
    }
    await c.query(
      "UPDATE shop_furniture SET physics_scene_id=NULL WHERE user_id=$1 AND physics_scene_id=$2",
      [user, sceneId],
    );
    if (next.length)
      await c.query(
        "UPDATE shop_furniture SET physics_scene_id=$2 WHERE user_id=$1 AND id=ANY($3::uuid[])",
        [user, sceneId, next.map((o) => o.id)],
      );
  }
}
