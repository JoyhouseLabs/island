import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  physicsBundleSchema,
  physicsSceneSchema,
  physicsCreationBlueprintSchema,
  physicsCreationAbilities,
  objectDefinitionSchema,
  furnitureCatalog,
  PHYSICS_BUNDLE_BYTES,
  type PhysicsBundle,
  type PhysicsScene,
} from "@island/contracts";
import {
  assertSceneTemplate,
  officialPhysicsObjects,
  shopPhysicsDefinition,
} from "@island/physics-core";
import type { PoolClient } from "@island/database";
import { Database } from "../database.js";
import { ApiError, uuid } from "../errors.js";
import { PhysicsStore } from "./store.js";
const fail = (message: string): never => {
  throw new ApiError(422, "INVALID_BUNDLE", message);
};
const near = (a: Record<string, number>, b: Record<string, number>) =>
  Object.keys(a).every((k) => Math.abs(a[k]! - b[k]!) < 0.00001);
@Injectable()
export class PhysicsBundles {
  constructor(
    @Inject(Database) private db: Database,
    @Inject(PhysicsStore) private store: PhysicsStore,
  ) {}
  async pack(
    c: Pick<PoolClient, "query">,
    scene: PhysicsScene,
    checkpoint: PhysicsBundle["checkpoint"],
  ): Promise<PhysicsBundle> {
    const refs = [
      ...new Map(
        scene.objects.flatMap((o) =>
          o.contentRef
            ? [
                [
                  `${o.contentRef.id}@${o.contentRef.version}`,
                  o.contentRef,
                ] as const,
              ]
            : [],
        ),
      ).values(),
    ];
    const texts: PhysicsBundle["texts"] = refs.length
      ? (
          await c.query(
            "SELECT v.document_id AS id,v.version,v.title,v.text FROM physics_text_versions v JOIN unnest($1::uuid[],$2::integer[]) AS r(id,version) ON v.document_id=r.id AND v.version=r.version ORDER BY v.document_id,v.version",
            [refs.map((r) => r.id), refs.map((r) => r.version)],
          )
        ).rows
      : [];
    if (texts.length !== refs.length) fail("正文引用缺失，不能生成完整备份");
    const bundle = physicsBundleSchema.parse({
      format: "island-physics",
      version: 1,
      scene,
      checkpoint,
      texts,
    });
    if (Buffer.byteLength(JSON.stringify(bundle)) > PHYSICS_BUNDLE_BYTES)
      fail("完整备份超过 8 MB，请减少装置正文后重试");
    return bundle;
  }
  async exportSaved(sceneId: string, user: string) {
    const row = await this.store.scene(sceneId, user);
    if (row.owner_id !== user)
      throw new ApiError(403, "FORBIDDEN", "只有岛主可以导出");
    if (!row.checkpoint)
      throw new ApiError(
        409,
        "SAVE_REQUIRED",
        "请先保存世界，再导出已保存版本",
      );
    if (
      (row.checkpoint as PhysicsBundle["checkpoint"]).layoutRevision !==
      row.layout_revision
    )
      throw new ApiError(
        409,
        "SAVE_REQUIRED",
        "检查点与布局版本不一致，请重新保存世界",
      );
    return this.pack(
      this.db.pool,
      row.layout,
      row.checkpoint as PhysicsBundle["checkpoint"],
    );
  }
  async backups(sceneId: string, user: string) {
    const scene = await this.store.scene(sceneId, user);
    if (scene.owner_id !== user)
      throw new ApiError(403, "FORBIDDEN", "只有岛主可以查看备份");
    return {
      items: (
        await this.db.pool.query(
          'SELECT command_id AS "commandId",layout_revision AS revision,created_at AS "createdAt" FROM physics_imports WHERE scene_id=$1 AND backup IS NOT NULL ORDER BY created_at DESC LIMIT 3',
          [sceneId],
        )
      ).rows,
    };
  }
  async backup(sceneId: string, user: string, commandId: string) {
    await this.backups(sceneId, user);
    const row = (
      await this.db.pool.query(
        "SELECT backup FROM physics_imports WHERE scene_id=$1 AND command_id=$2",
        [sceneId, uuid(commandId)],
      )
    ).rows[0];
    if (!row?.backup)
      throw new ApiError(404, "BACKUP_NOT_FOUND", "该备份已不在最近三次记录中");
    return row.backup;
  }
  /** All asset inserts and inventory changes belong to the caller's layout transaction. */
  async resolve(
    c: PoolClient,
    user: string,
    target: PhysicsScene,
    input: PhysicsBundle,
  ) {
    const bundle = structuredClone(input);
    if (!isDeepStrictEqual(bundle.scene.template, target.template))
      fail("该包不属于当前场景模板");
    let template: PhysicsScene;
    try {
      template = assertSceneTemplate(bundle.scene);
      assertSceneTemplate(target);
    } catch (e) {
      fail((e as Error).message);
    }

    const source = new Map(
      bundle.scene.definitions.map((d) => [`${d.id}@${d.version}`, d]),
    );
    const used = new Set(
      bundle.scene.objects.map(
        (o) => `${o.definitionId}@${o.definitionVersion}`,
      ),
    );
    if (source.size !== used.size) fail("包中含有未使用的物品定义");
    const canonical = [
      ...officialPhysicsObjects(),
      ...template!.definitions.filter((d) =>
        template!.objects.some(
          (o) =>
            o.infrastructureKey &&
            o.definitionId === d.id &&
            o.definitionVersion === d.version,
        ),
      ),
      ...furnitureCatalog.map((d) => shopPhysicsDefinition(d.id)),
    ];
    const creationMap = new Map<string, string>(),
      textMap = new Map<string, string>();
    const instances: Record<string, string> = {},
      definitions: Record<string, string> = {},
      documents: Record<string, string> = {},
      links: Record<string, string> = {};
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,106))", [
      user,
    ]);
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,108))", [
      user,
    ]);
    for (const d of bundle.scene.definitions) {
      if (d.source !== "creation") {
        const trusted = canonical.find(
          (v) => v.id === d.id && v.version === d.version,
        );
        // Compare schema-canonical JSON values: the wire and jsonb normalize -0 to 0.
        if (
          !trusted ||
          JSON.stringify(objectDefinitionSchema.parse(trusted)) !==
            JSON.stringify(objectDefinitionSchema.parse(d))
        )
          fail("官方或购买物品定义被更改，无法导入");
        continue;
      }
      const match = /^creation:([0-9a-f-]{36})$/.exec(d.id);
      if (!match || d.version > 100) fail("作品定义编号或版本无效");
      const id = uuid(match![1]!);
      const blueprint = physicsCreationBlueprintSchema.safeParse({
        name: d.name,
        material: d.material,
        bodyType: d.bodyType,
        parts: d.parts,
        ...(d.light ? { light: d.light } : {}),
        ...(d.seat ? { seat: d.seat } : {}),
      });
      if (
        !blueprint.success ||
        !isDeepStrictEqual(
          d.abilities,
          physicsCreationAbilities(blueprint.data),
        )
      )
        fail("导入作品不符合工坊几何规则");
      if (!creationMap.has(id)) {
        const own = (
          await c.query(
            "SELECT 1 FROM physics_creations WHERE id=$1 AND user_id=$2",
            [id, user],
          )
        ).rowCount;
        creationMap.set(id, own ? id : randomUUID());
      }
      const next = creationMap.get(id)!;
      definitions[d.id] = `creation:${next}`;
      if (next === id) {
        const saved = (
          await c.query(
            "SELECT definition FROM physics_creation_versions WHERE definition_id=$1 AND version=$2",
            [id, d.version],
          )
        ).rows[0];
        if (
          !saved ||
          !isDeepStrictEqual(objectDefinitionSchema.parse(saved.definition), d)
        )
          fail("自己的作品版本与包内不同，请另存作品再导入");
      }
    }
    const newCreationIds = [...creationMap].filter(([a, b]) => a !== b);
    const count = Number(
      (
        await c.query(
          "SELECT count(*) FROM physics_creations WHERE user_id=$1",
          [user],
        )
      ).rows[0].count,
    );
    if (count + newCreationIds.length > 50) fail("导入后作品库会超过 50 件");
    for (const [old, id] of newCreationIds) {
      const versions = bundle.scene.definitions.filter(
        (d) => d.id === `creation:${old}`,
      );
      await c.query(
        "INSERT INTO physics_creations(id,user_id,version) VALUES($1,$2,$3)",
        [id, user, Math.max(...versions.map((d) => d.version))],
      );
      for (const d of versions)
        await c.query(
          "INSERT INTO physics_creation_versions(definition_id,version,definition) VALUES($1,$2,$3)",
          [id, d.version, JSON.stringify({ ...d, id: `creation:${id}` })],
        );
    }
    for (const t of bundle.texts) {
      if (!textMap.has(t.id)) {
        const own = (
          await c.query(
            "SELECT 1 FROM physics_texts WHERE id=$1 AND user_id=$2",
            [t.id, user],
          )
        ).rowCount;
        textMap.set(t.id, own ? t.id : randomUUID());
      }
      const id = textMap.get(t.id)!;
      documents[t.id] = id;
      if (id === t.id) {
        const saved = (
          await c.query(
            "SELECT title,text FROM physics_text_versions WHERE document_id=$1 AND version=$2",
            [id, t.version],
          )
        ).rows[0];
        if (!saved || saved.title !== t.title || saved.text !== t.text)
          fail("自己的正文版本与包内不同，请另存正文再导入");
      }
    }
    const newTexts = [...textMap].filter(([a, b]) => a !== b);
    const textCount = Number(
      (
        await c.query("SELECT count(*) FROM physics_texts WHERE user_id=$1", [
          user,
        ])
      ).rows[0].count,
    );
    if (textCount + newTexts.length > 100) fail("导入后正文库会超过 100 份");
    for (const [old, id] of newTexts) {
      const versions = bundle.texts.filter((t) => t.id === old);
      await c.query(
        "INSERT INTO physics_texts(id,user_id,version) VALUES($1,$2,$3)",
        [id, user, Math.max(...versions.map((t) => t.version))],
      );
      for (const t of versions)
        await c.query(
          "INSERT INTO physics_text_versions(document_id,version,title,text) VALUES($1,$2,$3,$4)",
          [id, t.version, t.title, t.text],
        );
    }
    const states = new Map(bundle.checkpoint.states.map((s) => [s.id, s]));
    for (const o of bundle.scene.objects) {
      const d = source.get(`${o.definitionId}@${o.definitionVersion}`)!,
        state = states.get(o.id)!;

      if (d.bodyType !== "dynamic") {
        let position = o.position;
        if (o.motion) {
          const phase =
              (bundle.checkpoint.tick % o.motion.periodTicks) /
              o.motion.periodTicks,
            factor = phase < 0.5 ? phase * 2 : (1 - phase) * 2;
          position = {
            x: o.position.x + o.motion.offset.x * factor,
            y: o.position.y + o.motion.offset.y * factor,
            z: o.position.z + o.motion.offset.z * factor,
          };
        }
        if (d.behavior?.kind === "door") {
          if (
            state.position.y < o.position.y - 1e-5 ||
            state.position.y > o.position.y + d.behavior.travel + 1e-5
          )
            fail("门的保存姿态不在合法行程内");
          position = { ...position, y: state.position.y };
        }
        if (
          !near(state.position, position) ||
          !near(state.rotation, o.rotation)
        )
          fail("固定物体或平台状态与布局不符");
      } else {
        o.position = { ...state.position };
        o.rotation = { ...state.rotation };
      }
      const original = o.id;
      const infrastructure = !!o.infrastructureKey;
      o.id =
        d.source === "shop"
          ? o.id
          : infrastructure
            ? target.objects.find(
                (v) => v.infrastructureKey === o.infrastructureKey,
              )!.id
            : randomUUID();
      instances[original] = o.id;
      state.id = o.id;
      state.sleeping = false;
      o.definitionId = definitions[o.definitionId] ?? o.definitionId;
      if (o.contentRef) o.contentRef.id = documents[o.contentRef.id]!;
    }
    bundle.scene.definitions = bundle.scene.definitions.map((d) => ({
      ...d,
      id: definitions[d.id] ?? d.id,
    }));
    bundle.scene.links = bundle.scene.links.map((l) => ({
      ...l,
      id: (links[l.id] = randomUUID()),
      from: { ...l.from, objectId: instances[l.from.objectId]! },
      to: { ...l.to, objectId: instances[l.to.objectId]! },
    }));
    bundle.checkpoint.switches = bundle.checkpoint.switches.map((s) => ({
      ...s,
      id: instances[s.id]!,
    }));
    bundle.scene.id = target.id;
    bundle.scene.name = target.name;
    return {
      scene: physicsSceneSchema.parse(bundle.scene),
      checkpoint: bundle.checkpoint,
      mapping: { instances, definitions, documents, links },
    };
  }
}
