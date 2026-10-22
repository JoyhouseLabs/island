import { Inject, Injectable } from "@nestjs/common";
import { createHash } from "node:crypto";
import {
  savePhysicsTextSchema,
  type PhysicsTextRecord,
  type PhysicsScene,
} from "@island/contracts";
import type { PoolClient } from "@island/database";
import { Database } from "../database.js";
import { ApiError, uuid } from "../errors.js";
import { PhysicsStore } from "./store.js";
const record = (r: any): PhysicsTextRecord => ({
  id: r.document_id,
  version: r.version,
  title: r.title,
  text: r.text,
  updatedAt: new Date(r.created_at).toISOString(),
});
@Injectable()
export class PhysicsContent {
  constructor(
    @Inject(Database) private db: Database,
    @Inject(PhysicsStore) private store: PhysicsStore,
  ) {}
  async list(user: string) {
    const rows = await this.db.pool.query(
      "SELECT v.document_id,v.version,v.title,v.created_at FROM physics_texts d JOIN physics_text_versions v ON v.document_id=d.id AND v.version=d.version WHERE d.user_id=$1 ORDER BY d.updated_at DESC,d.id",
      [user],
    );
    return {
      items: rows.rows.map((r) => {
        const { text, ...summary } = record(r);
        return summary;
      }),
    };
  }
  async read(user: string, id: string, version: string) {
    if (!/^[1-9][0-9]{0,2}$/.test(version) || Number(version) > 100)
      throw new ApiError(400, "INVALID_VERSION", "正文版本无效");
    const row = (
      await this.db.pool.query(
        "SELECT v.* FROM physics_text_versions v JOIN physics_texts d ON d.id=v.document_id WHERE d.id=$1 AND d.user_id=$2 AND v.version=$3",
        [uuid(id), user, Number(version)],
      )
    ).rows[0];
    if (!row)
      throw new ApiError(404, "CONTENT_NOT_FOUND", "找不到属于你的正文版本");
    return record(row);
  }
  async save(user: string, input: unknown) {
    const parsed = savePhysicsTextSchema.safeParse(input);
    if (!parsed.success)
      throw new ApiError(
        400,
        "INVALID_CONTENT",
        "标题为 1–80 字，正文最多 10000 字；每份最多 100 个版本",
      );
    const p = parsed.data,
      fingerprint = createHash("sha256")
        .update(JSON.stringify(p))
        .digest("hex");
    return this.db.transaction(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,108))", [
        user,
      ]);
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,109))", [
        p.id,
      ]);
      const prior = (
        await c.query(
          "SELECT * FROM physics_text_saves WHERE user_id=$1 AND key=$2",
          [user, p.idempotencyKey],
        )
      ).rows[0];
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          throw new ApiError(
            409,
            "IDEMPOTENCY_MISMATCH",
            "提交编号已用于另一份正文",
          );
        return record(
          (
            await c.query(
              "SELECT * FROM physics_text_versions WHERE document_id=$1 AND version=$2",
              [prior.document_id, prior.version],
            )
          ).rows[0],
        );
      }
      const current = (
        await c.query("SELECT * FROM physics_texts WHERE id=$1", [p.id])
      ).rows[0];
      if (current && current.user_id !== user)
        throw new ApiError(403, "CONTENT_NOT_OWNED", "只能修改自己的正文");
      if ((current?.version ?? 0) !== p.expectedVersion)
        throw new ApiError(
          409,
          "CONTENT_VERSION_CONFLICT",
          "正文已有新版本，请保留本机稿并比较账号版本，或另存为新正文",
        );
      if (!current) {
        const count = Number(
          (
            await c.query(
              "SELECT count(*) FROM physics_texts WHERE user_id=$1",
              [user],
            )
          ).rows[0].count,
        );
        if (count >= 100)
          throw new ApiError(
            422,
            "CONTENT_CAPACITY",
            "每个账号最多保存 100 份正文",
          );
        await c.query(
          "INSERT INTO physics_texts(id,user_id,version) VALUES($1,$2,1)",
          [p.id, user],
        );
      }
      const version = p.expectedVersion + 1;
      const row = (
        await c.query(
          "INSERT INTO physics_text_versions(document_id,version,title,text) VALUES($1,$2,$3,$4) RETURNING *",
          [p.id, version, p.document.title, p.document.text],
        )
      ).rows[0];
      await c.query(
        "UPDATE physics_texts SET version=$2,updated_at=$3 WHERE id=$1",
        [p.id, version, row.created_at],
      );
      await c.query(
        "INSERT INTO physics_text_saves(user_id,key,fingerprint,document_id,version) VALUES($1,$2,$3,$4,$5)",
        [user, p.idempotencyKey, fingerprint, p.id, version],
      );
      return record(row);
    });
  }
  /** Body reads require current scene access AND a placed reference, including for read-only visitors. */
  async displayed(
    sceneId: string,
    objectId: string,
    user: string,
    token?: string,
  ) {
    const scene = await this.store.scene(sceneId, user, token);
    const object = scene.layout.objects.find((o) => o.id === uuid(objectId));
    if (!object?.contentRef)
      throw new ApiError(
        404,
        "CONTENT_NOT_DISPLAYED",
        "这个装置没有展示正文或已收起",
      );
    return this.read(
      scene.owner_id,
      object.contentRef.id,
      String(object.contentRef.version),
    );
  }
  /** Same transaction as layout/checkpoint; immutable bodies cannot change underneath a reference. */
  async validateReferences(c: PoolClient, user: string, scene: PhysicsScene) {
    const refs = scene.objects.flatMap((o) =>
      o.contentRef ? [o.contentRef] : [],
    );
    if (!refs.length) return;
    const rows = (
      await c.query(
        "SELECT v.document_id,v.version FROM physics_text_versions v JOIN physics_texts d ON d.id=v.document_id WHERE d.user_id=$1 AND d.id=ANY($2::uuid[])",
        [user, [...new Set(refs.map((r) => r.id))]],
      )
    ).rows;
    const owned = new Set(rows.map((r) => `${r.document_id}@${r.version}`));
    if (refs.some((r) => !owned.has(`${r.id}@${r.version}`)))
      throw new ApiError(
        403,
        "CONTENT_NOT_OWNED",
        "只能展示属于自己的已保存正文版本",
      );
  }
}
