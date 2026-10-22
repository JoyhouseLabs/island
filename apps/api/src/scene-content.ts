import {
  Controller,
  Get,
  Post,
  Param,
  Req,
  Res,
  Body,
  Inject,
  Injectable,
} from "@nestjs/common";
import type { FastifyRequest, FastifyReply } from "fastify";
import { randomUUID, createHash } from "node:crypto";
import {
  contentRequestSchema,
  buildingBudgets,
  visibleLength,
  type SceneDocument,
  type DocumentEntry,
  type WorldSnapshot,
} from "@island/contracts";
import {
  roomBundleSchema,
  type RoomBundle,
} from "@island/contracts/room-bundle";
import {
  validateBuilding,
  validatePlacement,
  createWorld,
  builtinItems,
} from "@island/world-core";
import type { PoolClient } from "@island/database";
import { Database } from "./database.js";
import { PresenceHub } from "./presence.js";
import { AuthService } from "./auth.js";
import { ApiError, uuid } from "./errors.js";
import { requireBuilding, syncLayoutContent } from "./building.js";
const fail = (code: string, message: string, status = 409): never => {
  throw new ApiError(status, code, message);
};
const iso = (v: any) => new Date(v).toISOString();
const document = (v: any): SceneDocument => ({
  id: v.id,
  kind: v.kind,
  title: v.title,
  revision: v.revision,
  createdAt: iso(v.created_at),
  deletedAt: v.deleted_at ? iso(v.deleted_at) : null,
  collectionId: v.collection_id ?? null,
});
const entry = (v: any): DocumentEntry => ({
  id: v.id,
  documentId: v.document_id,
  position: v.position,
  text: v.text,
  revision: v.revision,
});
function pageOptions(q: Record<string, unknown>) {
  const limit = q.limit === undefined ? 20 : Number(q.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    fail("INVALID_PAGE", "每页可读取 1 至 100 条。", 400);
  let cursor: any = null;
  if (q.cursor) {
    try {
      cursor = JSON.parse(
        Buffer.from(String(q.cursor), "base64url").toString(),
      );
      if (
        !Array.isArray(cursor) ||
        cursor.length !== 2 ||
        typeof cursor[0] !== "string" ||
        typeof cursor[1] !== "string"
      )
        throw Error();
      uuid(cursor[1]);
    } catch {
      fail("INVALID_CURSOR", "分页位置无效，请从第一页重新读取。", 400);
    }
  }
  return { limit, cursor };
}
const cursorOf = (a: unknown[]) =>
  Buffer.from(JSON.stringify(a)).toString("base64url");
@Injectable()
export class SceneContentService {
  constructor(
    @Inject(Database) private db: Database,
    @Inject(PresenceHub) private presence: PresenceHub,
  ) {}
  private async owner(c: PoolClient, id: string, user: string) {
    const row = (
      await c.query(
        "SELECT * FROM worlds WHERE id=$1 AND owner_id=$2 FOR UPDATE",
        [uuid(id), user],
      )
    ).rows[0];
    if (!row) fail("WORLD_NOT_FOUND", "找不到这个房间。", 404);
    if (row.snapshot.scene !== "library")
      fail("INVALID_SCENE", "首版书屋作品只在林间书屋开放。", 422);
    return row;
  }
  /** Parent share and child relation are checked on every read, not inferred from an ID. */
  private async readable(
    c: PoolClient,
    id: string,
    user: string,
    token: unknown,
  ) {
    const row = (await c.query("SELECT * FROM worlds WHERE id=$1", [uuid(id)]))
      .rows[0];
    if (!row) fail("WORLD_NOT_FOUND", "找不到这个房间。", 404);
    if (row.owner_id === user) return { row, owner: true };
    const parent = (
      await c.query(
        "SELECT w.* FROM worlds w JOIN world_scenes s ON s.parent_id=w.id WHERE s.world_id=$1",
        [id],
      )
    ).rows[0];
    if (
      !parent ||
      parent.sharing !== "link" ||
      typeof token !== "string" ||
      parent.share_token !== token
    )
      fail("FORBIDDEN", "参观权限已失效。", 403);
    return { row, owner: false };
  }
  private async revision(c: PoolClient, id: string) {
    return (
      (
        await c.query(
          "SELECT content_revision FROM scene_content_state WHERE scene_world_id=$1",
          [id],
        )
      ).rows[0]?.content_revision ?? 0
    );
  }
  private shelfVisible(snapshot: WorldSnapshot, collectionId: string) {
    return (
      snapshot.devices?.some(
        (d) =>
          d.payload.kind === "bookshelf" &&
          d.payload.collectionId === collectionId &&
          d.placement.state === "placed",
      ) ?? false
    );
  }
  async state(id: string, user: string, token: unknown) {
    return this.db.transaction(async (c) => {
      const access = await this.readable(c, id, user, token);
      const collections = (
        await c.query(
          "SELECT id,revision FROM scene_collections WHERE scene_world_id=$1 ORDER BY id",
          [id],
        )
      ).rows.filter(
        (row) => access.owner || this.shelfVisible(access.row.snapshot, row.id),
      );
      return { contentRevision: await this.revision(c, id), collections };
    });
  }
  async documents(id: string, user: string, q: Record<string, unknown>) {
    return this.db.transaction(async (c) => {
      const { row, owner } = await this.readable(c, id, user, q.t),
        { limit, cursor } = pageOptions(q);
      const collection = q.collection ? uuid(String(q.collection)) : null;
      if (
        !owner &&
        (!collection || !this.shelfVisible(row.snapshot, collection))
      )
        fail("FORBIDDEN", "只能阅读已摆放书架中的上架作品。", 403);
      if (
        cursor &&
        !(collection
          ? Number.isInteger(Number(cursor[0]))
          : Number.isFinite(Date.parse(cursor[0])))
      )
        fail("INVALID_CURSOR", "分页位置无效。", 400);
      const filter = owner ? String(q.filter ?? "active") : "active";
      if (!["active", "trash", "unshelved"].includes(filter))
        fail("INVALID_PAGE", "列表类型无效。", 400);
      const search = String(q.search ?? "").slice(0, 60);
      const rows = (
        await c.query(
          `SELECT d.*,ce.collection_id,ce.position AS shelf_position FROM scene_documents d LEFT JOIN scene_collection_entries ce ON ce.document_id=d.id
   WHERE d.scene_world_id=$1 AND ($2::uuid IS NULL OR ce.collection_id=$2)
   AND (($3='trash' AND d.deleted_at IS NOT NULL) OR ($3<>'trash' AND d.deleted_at IS NULL))
   AND ($3<>'unshelved' OR ce.document_id IS NULL) AND position(lower($4) in lower(d.title))>0
   AND ($5::text IS NULL OR ${collection ? "(ce.position,d.id)>($5::integer,$6::uuid)" : "(d.created_at,d.id)>($5::timestamptz,$6::uuid)"}) ORDER BY ${collection ? "ce.position,d.id" : "d.created_at,d.id"} LIMIT $7`,
          [
            id,
            collection,
            filter,
            search,
            cursor?.[0] ?? null,
            cursor?.[1] ?? null,
            limit + 1,
          ],
        )
      ).rows;
      const more = rows.length > limit,
        items = rows.slice(0, limit);
      return {
        items: items.map(document),
        nextCursor: more
          ? cursorOf([
              collection
                ? String(items.at(-1).shelf_position)
                : iso(items.at(-1).created_at),
              items.at(-1).id,
            ])
          : null,
        contentRevision: await this.revision(c, id),
      };
    });
  }
  async entries(
    id: string,
    docId: string,
    user: string,
    q: Record<string, unknown>,
  ) {
    return this.db.transaction(async (c) => {
      const { row, owner } = await this.readable(c, id, user, q.t),
        { limit, cursor } = pageOptions(q);
      const doc = (
        await c.query(
          "SELECT d.*,ce.collection_id,ce.position AS shelf_position FROM scene_documents d LEFT JOIN scene_collection_entries ce ON ce.document_id=d.id WHERE d.id=$1 AND d.scene_world_id=$2",
          [uuid(docId), id],
        )
      ).rows[0];
      if (
        !doc ||
        (!owner &&
          (doc.deleted_at ||
            !doc.collection_id ||
            !this.shelfVisible(row.snapshot, doc.collection_id)))
      )
        fail("FORBIDDEN", "这份作品尚未展示或已收起。", 403);
      const position = cursor ? Number(cursor[0]) : -1;
      if (!Number.isInteger(position))
        fail("INVALID_CURSOR", "条目分页位置无效。", 400);
      const rows = (
        await c.query(
          "SELECT * FROM scene_document_entries WHERE document_id=$1 AND (position,id)>($2,$3::uuid) ORDER BY position,id LIMIT $4",
          [
            docId,
            position,
            cursor?.[1] ?? "00000000-0000-4000-8000-000000000000",
            limit + 1,
          ],
        )
      ).rows;
      const items = rows.slice(0, limit);
      return {
        document: document(doc),
        items: items.map(entry),
        nextCursor:
          rows.length > limit
            ? cursorOf([String(items.at(-1).position), items.at(-1).id])
            : null,
        contentRevision: await this.revision(c, id),
      };
    });
  }
  async singleEntry(id: string, entryId: string, user: string) {
    return this.db.transaction(async (c) => {
      await this.owner(c, id, user);
      const row = (
        await c.query(
          "SELECT e.* FROM scene_document_entries e JOIN scene_documents d ON d.id=e.document_id WHERE e.id=$1 AND d.scene_world_id=$2",
          [uuid(entryId), id],
        )
      ).rows[0];
      if (!row) fail("NOT_FOUND", "正文不存在。", 404);
      return entry(row);
    });
  }
  async history(
    id: string,
    recordId: string,
    user: string,
    q: Record<string, unknown>,
  ) {
    return this.db.transaction(async (c) => {
      await this.owner(c, id, user);
      const limit = q.limit === undefined ? 20 : Number(q.limit),
        cursor = q.cursor === undefined ? null : String(q.cursor);
      if (
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        (cursor && !/^\d+$/.test(cursor))
      )
        fail("INVALID_PAGE", "历史分页参数无效。", 400);
      const rows = (
        await c.query(
          "SELECT id,before_value,command,created_at FROM scene_content_revisions WHERE scene_world_id=$1 AND record_id=$2 AND ($3::bigint IS NULL OR id<$3) ORDER BY id DESC LIMIT $4",
          [id, uuid(recordId), cursor, limit + 1],
        )
      ).rows;
      return {
        items: rows.slice(0, limit).map((r) => ({
          id: String(r.id),
          before: r.before_value,
          command: r.command,
          createdAt: iso(r.created_at),
        })),
        nextCursor: rows.length > limit ? String(rows[limit - 1].id) : null,
      };
    });
  }
  private rates = new Map<string, number[]>();
  private rate(user: string) {
    const now = Date.now(),
      times = (this.rates.get(user) ?? []).filter((t) => now - t < 60000);
    if (times.length >= 120)
      fail("RATE_LIMITED", "保存得太快，请稍后再试。", 429);
    times.push(now);
    this.rates.set(user, times);
  }
  async commands(id: string, user: string, raw: unknown) {
    requireBuilding();
    this.rate(user);
    const parsed = contentRequestSchema.safeParse(raw);
    if (!parsed.success)
      fail("INVALID_CONTENT", "作品内容或文字长度不符合要求。", 400);
    const p = parsed.data!,
      hash = createHash("sha256").update(JSON.stringify(p)).digest("hex");
    const outcome = await this.db.transaction(async (c) => {
      await this.owner(c, id, user);
      const previous = (
        await c.query(
          "SELECT * FROM scene_content_operations WHERE scene_world_id=$1 AND key=$2",
          [id, p.idempotencyKey],
        )
      ).rows[0];
      if (previous) {
        if (previous.request_hash !== hash)
          fail("IDEMPOTENCY_MISMATCH", "这次提交标识已用于其他内容。");
        return previous.result;
      }
      await c.query(
        "INSERT INTO scene_content_state(scene_world_id) VALUES($1) ON CONFLICT DO NOTHING",
        [id],
      );
      const revision = (await this.revision(c, id)) + 1;
      for (const cmd of p.commands) {
        let before: any = null;
        if (cmd.op === "document.create") {
          if (
            (
              await c.query("SELECT id FROM scene_documents WHERE id=$1", [
                cmd.id,
              ])
            ).rowCount
          )
            fail("REVISION_CONFLICT", "该作品标识已经存在。");
          await c.query(
            "INSERT INTO scene_documents(id,scene_world_id,kind,title) VALUES($1,$2,$3,$4)",
            [cmd.id, id, cmd.kind, cmd.title],
          );
        } else if (cmd.op === "entry.edit" || cmd.op === "entry.restore") {
          before = (
            await c.query(
              "SELECT e.*,d.kind,d.deleted_at FROM scene_document_entries e JOIN scene_documents d ON d.id=e.document_id WHERE e.id=$1 AND d.scene_world_id=$2 FOR UPDATE OF e,d",
              [cmd.id, id],
            )
          ).rows[0];
          if (
            !before ||
            before.deleted_at ||
            before.revision !== cmd.expectedRevision
          )
            fail(
              "REVISION_CONFLICT",
              "正文已有新版本，请保留本地文字并比较云端内容。",
            );
          let text = cmd.op === "entry.edit" ? cmd.text : "";
          if (cmd.op === "entry.restore") {
            const h = (
              await c.query(
                "SELECT before_value FROM scene_content_revisions WHERE id=$1 AND scene_world_id=$2 AND record_id=$3",
                [cmd.historyId, id, cmd.id],
              )
            ).rows[0];
            if (typeof h?.before_value?.text !== "string")
              fail("INVALID_HISTORY", "找不到可恢复的正文版本。", 422);
            text = h.before_value.text;
          }
          if (before.kind === "note" && visibleLength(text) > 80)
            fail(
              "INVALID_CONTENT",
              "短笺最多 80 个字；长作品请选择笔记本。",
              422,
            );
          await c.query(
            "UPDATE scene_document_entries SET text=$2,revision=revision+1 WHERE id=$1",
            [cmd.id, text],
          );
        } else if (cmd.op === "entry.move" || cmd.op === "document.move") {
          const chapters = cmd.op === "entry.move",
            parent = chapters ? cmd.documentId : cmd.collectionId;
          before = (
            await c.query(
              `SELECT * FROM ${chapters ? "scene_documents" : "scene_collections"} WHERE id=$1 AND scene_world_id=$2 FOR UPDATE`,
              [parent, id],
            )
          ).rows[0];
          if (
            !before ||
            before.deleted_at ||
            before.revision !== cmd.expectedRevision
          )
            fail("REVISION_CONFLICT", "排序已有新版本，请刷新后重试。");
          const table = chapters
              ? "scene_document_entries"
              : "scene_collection_entries",
            column = chapters ? "document_id" : "collection_id",
            idColumn = chapters ? "id" : "document_id";
          const rows = (
              await c.query(
                `SELECT ${idColumn} AS id FROM ${table} WHERE ${column}=$1 ORDER BY position,${idColumn}`,
                [parent],
              )
            ).rows,
            ids = rows.map((r) => r.id);
          if (
            !ids.includes(cmd.id) ||
            cmd.beforeId === cmd.id ||
            (cmd.beforeId && !ids.includes(cmd.beforeId))
          )
            fail("INVALID_CONTENT", "排序目标不属于同一作品或书架。", 422);
          before = { ...before, order: ids };
          const next = ids.filter((v) => v !== cmd.id);
          next.splice(
            cmd.beforeId ? next.indexOf(cmd.beforeId) : next.length,
            0,
            cmd.id,
          );
          await c.query(
            `UPDATE ${table} SET position=-position-1 WHERE ${column}=$1`,
            [parent],
          );
          await c.query(
            `UPDATE ${table} AS t SET position=u.ordinality-1 FROM unnest($2::uuid[]) WITH ORDINALITY AS u(id,ordinality) WHERE t.${column}=$1 AND t.${idColumn}=u.id`,
            [parent, next],
          );
          await c.query(
            `UPDATE ${chapters ? "scene_documents" : "scene_collections"} SET revision=revision+1 WHERE id=$1`,
            [parent],
          );
        } else if (
          cmd.op === "document.shelve" ||
          cmd.op === "document.unshelve"
        ) {
          before = (
            await c.query(
              "SELECT * FROM scene_collections WHERE id=$1 AND scene_world_id=$2 FOR UPDATE",
              [cmd.collectionId, id],
            )
          ).rows[0];
          const doc = (
            await c.query(
              "SELECT * FROM scene_documents WHERE id=$1 AND scene_world_id=$2",
              [cmd.id, id],
            )
          ).rows[0];
          if (
            !before ||
            before.revision !== cmd.expectedRevision ||
            !doc ||
            doc.deleted_at
          )
            fail("REVISION_CONFLICT", "书架或作品已有变化，请刷新列表。");
          if (cmd.op === "document.shelve") {
            if (
              (
                await c.query(
                  "SELECT document_id FROM scene_collection_entries WHERE document_id=$1",
                  [cmd.id],
                )
              ).rowCount
            )
              fail("REVISION_CONFLICT", "作品已经上架，请先取下。");
            await c.query(
              "INSERT INTO scene_collection_entries(collection_id,document_id,scene_world_id,position) SELECT $1,$2,$3,COALESCE(max(position),-1)+1 FROM scene_collection_entries WHERE collection_id=$1",
              [cmd.collectionId, cmd.id, id],
            );
          } else {
            const n = await c.query(
              "DELETE FROM scene_collection_entries WHERE collection_id=$1 AND document_id=$2",
              [cmd.collectionId, cmd.id],
            );
            if (!n.rowCount)
              fail("REVISION_CONFLICT", "作品已经不在这个书架上。");
          }
          await c.query(
            "UPDATE scene_collections SET revision=revision+1 WHERE id=$1",
            [cmd.collectionId],
          );
        } else {
          const docId = cmd.op === "entry.add" ? cmd.documentId : cmd.id;
          before = (
            await c.query(
              "SELECT * FROM scene_documents WHERE id=$1 AND scene_world_id=$2 FOR UPDATE",
              [docId, id],
            )
          ).rows[0];
          if (
            !before ||
            before.revision !== cmd.expectedRevision ||
            (before.deleted_at && cmd.op !== "document.restore")
          )
            fail("REVISION_CONFLICT", "作品结构已有新版本，请刷新后重试。");
          if (cmd.op === "entry.add") {
            const count = (
              await c.query(
                "SELECT count(*) AS n FROM scene_document_entries WHERE document_id=$1",
                [docId],
              )
            ).rows[0];
            if (
              before.kind === "note" &&
              (Number(count.n) > 0 || visibleLength(cmd.text) > 80)
            )
              fail(
                "INVALID_CONTENT",
                "短笺仅一条、最多 80 字；连续写作请选择笔记本。",
                422,
              );
            if (
              (
                await c.query(
                  "SELECT id FROM scene_document_entries WHERE id=$1",
                  [cmd.id],
                )
              ).rowCount
            )
              fail("REVISION_CONFLICT", "条目标识已存在。");
            await c.query(
              "INSERT INTO scene_document_entries(id,document_id,position,text) SELECT $1,$2,COALESCE(max(position),-1)+1,$3 FROM scene_document_entries WHERE document_id=$2",
              [cmd.id, docId, cmd.text],
            );
            await c.query(
              "UPDATE scene_documents SET revision=revision+1,updated_at=now() WHERE id=$1",
              [docId],
            );
          } else if (cmd.op === "document.title")
            await c.query(
              "UPDATE scene_documents SET title=$2,revision=revision+1,updated_at=now() WHERE id=$1",
              [docId, cmd.title],
            );
          else {
            const memberships = (
              await c.query(
                "DELETE FROM scene_collection_entries WHERE document_id=$1 RETURNING collection_id",
                [docId],
              )
            ).rows;
            for (const m of memberships)
              await c.query(
                "UPDATE scene_collections SET revision=revision+1 WHERE id=$1",
                [m.collection_id],
              );
            await c.query(
              `UPDATE scene_documents SET deleted_at=${cmd.op === "document.archive" ? "now()" : "NULL"},revision=revision+1,updated_at=now() WHERE id=$1`,
              [docId],
            );
          }
        }
        await c.query(
          "INSERT INTO scene_content_revisions(scene_world_id,content_revision,record_id,before_value,command) VALUES($1,$2,$3,$4,$5)",
          [
            id,
            revision,
            cmd.id,
            before ? JSON.stringify(before) : null,
            JSON.stringify(cmd),
          ],
        );
      }
      const bytes = (
        await c.query(
          `SELECT COALESCE((SELECT sum(octet_length(d.title)+128) FROM scene_documents d WHERE scene_world_id=$1),0)+COALESCE((SELECT sum(octet_length(e.text)+128) FROM scene_document_entries e JOIN scene_documents d ON e.document_id=d.id WHERE d.scene_world_id=$1),0) AS bytes`,
          [id],
        )
      ).rows[0];
      if (Number(bytes.bytes) > buildingBudgets.contentBytes)
        fail("QUOTA_EXCEEDED", "书屋文字已达到字节配额，请先完整备份。", 413);
      await c.query(
        "UPDATE scene_content_state SET content_revision=$2 WHERE scene_world_id=$1",
        [id, revision],
      );
      const result = {
        commitId: p.idempotencyKey,
        contentRevision: revision,
        affectedIds: p.commands.map((cmd) => cmd.id),
      };
      await c.query(
        "INSERT INTO scene_content_operations(scene_world_id,key,request_hash,result) VALUES($1,$2,$3,$4)",
        [id, p.idempotencyKey, hash, JSON.stringify(result)],
      );
      await c.query(
        "DELETE FROM scene_content_operations WHERE scene_world_id=$1 AND created_at<now()-interval '7 days'",
        [id],
      );
      // Retain recent text history within a separate 32 MiB room budget.
      await c.query(
        `DELETE FROM scene_content_revisions WHERE id IN (SELECT id FROM (SELECT id,sum(COALESCE(octet_length(r.before_value::text),0)+octet_length(r.command::text)+128) OVER (ORDER BY id DESC) AS bytes FROM scene_content_revisions r WHERE scene_world_id=$1) AS retained WHERE bytes>$2)`,
        [id, buildingBudgets.contentBytes],
      );
      return result;
    });
    const parent = (
      await this.db.pool.query(
        "SELECT parent_id,scene_key FROM world_scenes WHERE world_id=$1",
        [id],
      )
    ).rows[0];
    if (parent)
      this.presence.content(
        parent.parent_id,
        parent.scene_key,
        id,
        outcome.contentRevision,
      );
    return outcome;
  }
  async device(id: string, deviceId: string, user: string, token: unknown) {
    return this.db.transaction(async (c) => {
      const { row, owner } = await this.readable(c, id, user, token),
        d = (row.snapshot as WorldSnapshot).devices?.find(
          (d) => d.id === deviceId,
        );
      if (!d || (!owner && d.placement.state !== "placed"))
        fail("FORBIDDEN", "装置未展示。", 403);
      if (d!.payload.kind !== "displayCase" || !d!.payload.itemRef)
        return { name: "未放展品", available: false };
      const item = d!.payload.itemRef.itemId;
      const owned = (
        await c.query(
          "SELECT quantity FROM inventory_items WHERE user_id=$1 AND item_id=$2",
          [row.owner_id, item],
        )
      ).rows[0];
      const known = builtinItems().find((i) => i.id === item);
      return {
        name: known?.name ?? "岛主的展品",
        available: !!owned && owned.quantity > 0,
      };
    });
  }
  private async bundle(c: PoolClient, row: any): Promise<RoomBundle> {
    const id = row.id;
    const size=(await c.query(`SELECT (SELECT count(*) FROM scene_documents WHERE scene_world_id=$1) AS documents, count(*) AS entries, COALESCE(sum(octet_length(e.text)+128),0) AS bytes FROM scene_document_entries e JOIN scene_documents d ON d.id=e.document_id WHERE d.scene_world_id=$1`,[id])).rows[0];
    if(Number(size.documents)>buildingBudgets.backupEntries||Number(size.entries)>buildingBudgets.backupEntries||Number(size.bytes)>buildingBudgets.contentBytes)fail('QUOTA_EXCEEDED','完整备份超过当前预算，未读取或输出截断内容。',413);
    const collections = (
      await c.query(
        "SELECT id,revision FROM scene_collections WHERE scene_world_id=$1 ORDER BY id",
        [id],
      )
    ).rows;
    const documents = (
      await c.query(
        "SELECT * FROM scene_documents WHERE scene_world_id=$1 ORDER BY created_at,id",
        [id],
      )
    ).rows;
    const entries = (
      await c.query(
        "SELECT e.* FROM scene_document_entries e JOIN scene_documents d ON d.id=e.document_id WHERE d.scene_world_id=$1 ORDER BY document_id,position,id",
        [id],
      )
    ).rows;
    const links = (
      await c.query(
        "SELECT * FROM scene_collection_entries WHERE scene_world_id=$1 ORDER BY collection_id,position",
        [id],
      )
    ).rows;
    const b: RoomBundle = {
      format: "island-room-bundle",
      version: 1,
      scene: "library",
      sourceSceneId: id,
      exportedAt: new Date().toISOString(),
      layoutRevision: row.revision,
      contentRevision: await this.revision(c, id),
      layout: row.snapshot,
      collections,
      documents: documents.map((v) => {
        const { collectionId, ...d } = document(v);
        return d;
      }),
      documentEntries: entries.map(entry),
      collectionEntries: links.map((v) => ({
        collectionId: v.collection_id,
        documentId: v.document_id,
        position: v.position,
      })),
      definitionLocks: [{ id: "island:core", version: 1 }],
      assetReferences: [],
      completeness: { current: true, trash: true, history: false },
    };
    if (
      entries.length > buildingBudgets.backupEntries ||
      documents.length > buildingBudgets.backupEntries ||
      Buffer.byteLength(JSON.stringify(b)) > buildingBudgets.backupBytes
    )
      fail("QUOTA_EXCEEDED", "完整备份超过当前预算，未输出截断备份。", 413);
    return b;
  }
  async export(id: string, user: string) {
    return this.db.transaction(async (c) => {
      await c.query(
        "DELETE FROM room_transfers WHERE owner_id=$1 AND expires_at<now()",
        [user],
      );
      if (
        Number(
          (
            await c.query(
              "SELECT count(*) AS n FROM room_transfers WHERE owner_id=$1",
              [user],
            )
          ).rows[0].n,
        ) >= 20
      )
        fail("QUOTA_EXCEEDED", "暂存备份已达到上限，请在到期后重试。", 413);
      const row = await this.owner(c, id, user),
        bundle = await this.bundle(c, row),
        transfer = randomUUID();
      await c.query(
        "INSERT INTO room_transfers(id,owner_id,scene_world_id,kind,bundle) VALUES($1,$2,$3,'export',$4)",
        [transfer, user, id, JSON.stringify(bundle)],
      );
      return {
        id: transfer,
        bytes: Buffer.byteLength(JSON.stringify(bundle)),
        completeness: bundle.completeness,
      };
    });
  }
  async download(id: string, user: string) {
    const row = (
      await this.db.pool.query(
        "SELECT bundle FROM room_transfers WHERE id=$1 AND owner_id=$2 AND kind='export' AND expires_at>now()",
        [uuid(id), user],
      )
    ).rows[0];
    if (!row) fail("NOT_FOUND", "备份已过期，请重新导出。", 404);
    return row.bundle;
  }
  private validateBundle(raw: unknown) {
    const parsed = roomBundleSchema.safeParse(raw);
    if (!parsed.success)
      fail("INVALID_BACKUP", "备份格式、版本、内容或数量无效。", 422);
    const b = parsed.data!;
    const unique = (v: string[]) => new Set(v).size === v.length;
    if (
      b.layout.scene !== "library" ||
      !unique(b.documents.map((d) => d.id)) ||
      !unique(b.collections.map((d) => d.id)) ||
      !unique(b.documentEntries.map((d) => d.id)) ||
      !unique(b.collectionEntries.map((d) => d.documentId))
    )
      fail("INVALID_BACKUP", "备份含重复或错误引用。", 422);
    const docs = new Map(b.documents.map((d) => [d.id, d])),
      cols = new Set(b.collections.map((c) => c.id)),
      positions = new Set<string>();
    for (const e of b.documentEntries) {
      const doc = docs.get(e.documentId),
        k = `${e.documentId}:${e.position}`;
      if (
        !doc ||
        positions.has(k) ||
        (doc.kind === "note" &&
          (e.position !== 0 || visibleLength(e.text) > 80))
      )
        fail("INVALID_BACKUP", "正文引用或顺序无效。", 422);
      positions.add(k);
    }
    const links = new Set<string>();
    for (const l of b.collectionEntries) {
      const k = `${l.collectionId}:${l.position}`;
      if (
        links.has(k) ||
        !cols.has(l.collectionId) ||
        !docs.has(l.documentId) ||
        docs.get(l.documentId)!.deletedAt
      )
        fail("INVALID_BACKUP", "上架关联或排序无效。", 422);
      links.add(k);
    }
    const shelfCols = (b.layout.devices ?? []).flatMap((d) =>
      d.payload.kind === "bookshelf" ? [d.payload.collectionId] : [],
    );
    if (!unique(shelfCols))
      fail("INVALID_BACKUP", "多个书架不能共用一个集合。", 422);
    if (Buffer.byteLength(JSON.stringify(b)) > buildingBudgets.backupBytes)
      fail("QUOTA_EXCEEDED", "完整备份超过字节预算。", 413);
    if (
      Buffer.byteLength(JSON.stringify([b.documents, b.documentEntries])) >
      buildingBudgets.contentBytes
    )
      fail("QUOTA_EXCEEDED", "作品内容超过房间字节配额。", 413);
    for (const d of b.layout.devices ?? [])
      if (d.payload.kind === "bookshelf" && !cols.has(d.payload.collectionId))
        fail("INVALID_BACKUP", "备份缺少书架集合，不能作为完整备份恢复。", 422);
    const error = validatePlacement(b.layout) || validateBuilding(b.layout);
    if (error) fail("INVALID_BACKUP", error, 422);
    return b;
  }
  async stage(id: string, user: string, raw: unknown) {
    requireBuilding();
    const b = this.validateBundle(raw);
    return this.db.transaction(async (c) => {
      await this.owner(c, id, user);
      const transfer = randomUUID();
      await c.query(
        "DELETE FROM room_transfers WHERE owner_id=$1 AND expires_at<now()",
        [user],
      );
      const count = (
        await c.query("SELECT count(*) FROM room_transfers WHERE owner_id=$1", [
          user,
        ])
      ).rows[0];
      if (Number(count.count) >= 20)
        fail("QUOTA_EXCEEDED", "暂存备份较多，请稍后再导入。", 413);
      await c.query(
        "INSERT INTO room_transfers(id,owner_id,scene_world_id,kind,bundle) VALUES($1,$2,$3,'import',$4)",
        [transfer, user, id, JSON.stringify(b)],
      );
      return {
        id: transfer,
        documents: b.documents.length,
        entries: b.documentEntries.length,
        devices: b.layout.devices?.length ?? 0,
        mode: "copy",
        message: "提交后创建独立岛屿中的书屋副本，原房间保留。",
      };
    });
  }
  async import(id: string, transfer: string, user: string) {
    requireBuilding();
    return this.db.transaction(async (c) => {
      await this.owner(c, id, user);
      const job = (
        await c.query(
          "SELECT * FROM room_transfers WHERE id=$1 AND owner_id=$2 AND scene_world_id=$3 AND kind='import' AND expires_at>now() FOR UPDATE",
          [uuid(transfer), user, id],
        )
      ).rows[0];
      if (!job) fail("NOT_FOUND", "导入暂存已过期。", 404);
      if (job.result) return job.result;
      const b = this.validateBundle(job.bundle);
      const ids = new Map<string, string>(),
        map = (id: string) => {
          if (!ids.has(id)) ids.set(id, randomUUID());
          return ids.get(id)!;
        };
      const warnings: string[] = [];
      const layout = structuredClone(b.layout);
      for (const d of layout.devices ?? []) {
        d.id = map(d.id);
        if (d.payload.kind === "bookshelf")
          d.payload.collectionId = map(d.payload.collectionId);
        if (d.payload.kind === "displayCase" && d.payload.itemRef) {
          const owned = (
            await c.query(
              "SELECT quantity FROM inventory_items WHERE user_id=$1 AND item_id=$2",
              [user, d.payload.itemRef.itemId],
            )
          ).rows[0];
          if (!owned || owned.quantity <= 0) {
            d.payload.itemRef = null;
            warnings.push("未拥有的展示物已清空。");
          }
        }
      }
      for (const e of layout.entities) {
        const old = e.id;
        e.id = map(old);
        for (const p of layout.entityPlacements ?? [])
          if (p.entityId === old) p.entityId = e.id;
      }
      const parent = randomUUID(),
        world = randomUUID(),
        island = createWorld(
          layout.seed,
          `${layout.name.slice(0, 30)} · 备份副本`,
        );
      for (const [wid, snapshot] of [
        [parent, island],
        [world, layout],
      ] as const) {
        await c.query(
          "INSERT INTO worlds(id,owner_id,revision,snapshot) VALUES($1,$2,1,$3)",
          [wid, user, JSON.stringify(snapshot)],
        );
        await c.query(
          "INSERT INTO world_revisions(world_id,revision,snapshot,operations) VALUES($1,1,$2,$3)",
          [
            wid,
            JSON.stringify(snapshot),
            JSON.stringify([{ op: "replace", snapshot }]),
          ],
        );
      }
      await c.query(
        "INSERT INTO world_scenes(parent_id,scene_key,world_id) VALUES($1,'library',$2)",
        [parent, world],
      );
      for (const col of b.collections)
        await c.query(
          "INSERT INTO scene_collections(id,scene_world_id,revision) VALUES($1,$2,1)",
          [map(col.id), world],
        );
      for (const d of b.documents)
        await c.query(
          "INSERT INTO scene_documents(id,scene_world_id,kind,title,revision,created_at,deleted_at) VALUES($1,$2,$3,$4,1,$5,$6)",
          [map(d.id), world, d.kind, d.title, d.createdAt, d.deletedAt],
        );
      for (const e of b.documentEntries)
        await c.query(
          "INSERT INTO scene_document_entries(id,document_id,position,text,revision) VALUES($1,$2,$3,$4,1)",
          [map(e.id), map(e.documentId), e.position, e.text],
        );
      for (const e of b.collectionEntries)
        await c.query(
          "INSERT INTO scene_collection_entries(collection_id,document_id,scene_world_id,position) VALUES($1,$2,$3,$4)",
          [map(e.collectionId), map(e.documentId), world, e.position],
        );
      await c.query(
        "INSERT INTO scene_content_state(scene_world_id,content_revision) VALUES($1,1)",
        [world],
      );
      const result = { worldId: world, parentId: parent, warnings };
      await c.query("UPDATE room_transfers SET result=$2 WHERE id=$1", [
        transfer,
        JSON.stringify(result),
      ]);
      return result;
    });
  }
}
@Controller("worlds/:id")
export class SceneContentController {
  constructor(
    @Inject(AuthService) private auth: AuthService,
    @Inject(SceneContentService) private service: SceneContentService,
  ) {}
  @Get("devices/:device") async device(
    @Param("id") id: string,
    @Param("device") device: string,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    res.header("Cache-Control", "no-store");
    return this.service.device(
      id,
      device,
      (await this.auth.current(req)).id,
      (req.query as any).t,
    );
  }
  @Get("content/state") async state(
    @Param("id") id: string,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    res.header("Cache-Control", "no-store");
    return this.service.state(
      id,
      (await this.auth.current(req)).id,
      (req.query as any).t,
    );
  }
  @Get("documents") async docs(
    @Param("id") id: string,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    res.header("Cache-Control", "no-store");
    return this.service.documents(
      id,
      (await this.auth.current(req)).id,
      req.query as any,
    );
  }
  @Get("documents/:doc/entries") async entries(
    @Param("id") id: string,
    @Param("doc") doc: string,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    res.header("Cache-Control", "no-store");
    return this.service.entries(
      id,
      doc,
      (await this.auth.current(req)).id,
      req.query as any,
    );
  }
  @Get("content/entries/:entry") async singleEntry(
    @Param("id") id: string,
    @Param("entry") entry: string,
    @Req() req: FastifyRequest,
  ) {
    return this.service.singleEntry(
      id,
      entry,
      (await this.auth.current(req)).id,
    );
  }
  @Get("content/history/:record") async history(
    @Param("id") id: string,
    @Param("record") record: string,
    @Req() req: FastifyRequest,
  ) {
    return this.service.history(
      id,
      record,
      (await this.auth.current(req)).id,
      req.query as any,
    );
  }
  @Post("content/commands") async commands(
    @Param("id") id: string,
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ) {
    return this.service.commands(id, (await this.auth.current(req)).id, body);
  }
  @Post("exports") async exp(
    @Param("id") id: string,
    @Req() req: FastifyRequest,
  ) {
    return this.service.export(id, (await this.auth.current(req)).id);
  }
  @Get("exports/:transfer") async download(
    @Param("transfer") transfer: string,
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
  ) {
    const b = await this.service.download(
      transfer,
      (await this.auth.current(req)).id,
    );
    res
      .header("Cache-Control", "no-store")
      .header(
        "Content-Disposition",
        'attachment; filename="island-room-bundle.json"',
      )
      .type("application/json")
      .send(JSON.stringify(b));
  }
  @Post("imports") async stage(
    @Param("id") id: string,
    @Req() req: FastifyRequest,
  ) {
    const user = await this.auth.current(req);
    const file = await req.file({
      limits: { fileSize: buildingBudgets.backupBytes, files: 1 },
    });
    if (!file) fail("INVALID_BACKUP", "请选择完整书屋备份。", 400);
    let b: unknown;
    try {
      b = JSON.parse((await file!.toBuffer()).toString("utf8"));
    } catch {
      fail("INVALID_BACKUP", "文件过大或不是有效的 JSON 备份。", 422);
    }
    return this.service.stage(id, user.id, b);
  }
  @Post("imports/:transfer/commit") async commit(
    @Param("id") id: string,
    @Param("transfer") transfer: string,
    @Req() req: FastifyRequest,
  ) {
    return this.service.import(id, transfer, (await this.auth.current(req)).id);
  }
}
