import { missingPlugins, requirePlugins } from "../../learning/plugins.js";
import { activityRequirements } from "@island/contracts";
import {
  downloadFromMarket,
  markets,
  refresh,
  requireOffered,
} from "./market.js";
import { grantMapBadge } from "./completions.js";
import { Inject, Injectable } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import {
  buildArchive,
  inspectBytes,
  preflightFlatMap,
} from "@island/pack-tools/archive";
import {
  learnerView,
  packComposeSchema,
  type CoursePack,
  type PackComparison,
  lessonExportSchema,
  type BindingChange,
  type PackRelease,
  type PackPlace,
  type ReleaseChange,
} from "@island/contracts";
import { flatPackConfig } from "@island/world-core";
import type { PoolClient } from "@island/database";
import { Database } from "../../core/database.js";
import { ApiError, uuid } from "../../core/errors.js";

const unavailable = () =>
  new ApiError(404, "PACK_UNAVAILABLE", "这个版本暂时不可用。");
const conflict = () =>
  new ApiError(409, "PACK_CONFLICT", "版本或操作已变化，请刷新列表后再试。");
// Limit new distribution without interrupting an existing learner's pinned release.
function publishBlock(capabilities: readonly string[]) {
  const scope =
    process.env.ISLAND_PACK_ROLLOUT ??
    (process.env.NODE_ENV === "production" ? "review" : "all");
  if (scope === "all") return;
  if (scope === "flat")
    return capabilities.includes("surfaces@1")
      ? "多层地图目前仅供管理台编辑和试玩。"
      : undefined;
  return "本站暂时只开放草稿与试玩。";
}
function requireDistribution(capabilities: readonly string[]) {
  const reason = publishBlock(capabilities);
  if (reason) throw new ApiError(403, "PACK_PILOT", reason);
  requirePlugins(capabilities);
}
const columns = "r.id,p.source,p.revision,r.manifest,r.sha256,r.state";
const join = "pack_releases r JOIN course_packs p ON p.id=r.pack_id";
type Change = ReleaseChange | BindingChange;
type Locked = PackRelease & {
  pack_id: string;
  item_id: string | null;
};

async function checked(bytes: Buffer, activating = true) {
  try {
    const result = await inspectBytes(bytes);
    if (activating) preflightFlatMap(result.pack);
    return result;
  } catch (error) {
    const detail = error instanceof Error ? error.message.slice(0, 300) : "";
    throw new ApiError(400, "INVALID_PACK", "归档校验失败。" + detail);
  }
}

async function event(
  c: PoolClient,
  actor: string,
  operation: string,
  row: { pack_id: string; id: string },
  action: string,
  before: object,
  revision: number,
) {
  const receipt = { id: row.id, action, revision };
  await c.query(
    `INSERT INTO pack_events(actor,operation,pack_id,release_id,action,before_state,receipt)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [actor, operation, row.pack_id, row.id, action, before, receipt],
  );
  return receipt;
}

/** The same parent row serializes binding, version and emergency-stop changes.
 * Learner writes hold a shared lock on it until their checkpoint commits. */
export async function lockPackLesson(
  c: PoolClient,
  user: string,
  item: string,
  version?: number,
) {
  const pack = await c.query(
    "SELECT p.id FROM course_packs p JOIN pack_members m ON m.pack_id=p.id WHERE m.item_id=$1 FOR SHARE OF p",
    [item],
  );
  if (!pack.rowCount) return;
  const access = await c.query(
    "SELECT item_version FROM enabled_pack_lessons WHERE user_id=$1 AND item_id=$2",
    [user, item],
  );
  const active = access.rows[0]?.item_version;
  if (!active || (version !== undefined && version !== active))
    throw unavailable();
  return active as number;
}

@Injectable()
export class PackService {
  constructor(@Inject(Database) private db: Database) {}

  async list() {
    return (
      await this.db.pool.query<PackRelease>(
        `SELECT ${columns},octet_length(r.archive) AS bytes,
         (SELECT count(*)::int FROM pack_bindings b WHERE b.release_id=r.id) AS "references",
         (SELECT count(*)::int FROM pack_bindings b WHERE b.release_id=r.id AND b.active) AS active
         FROM ${join} WHERE r.archive IS NOT NULL ORDER BY r.created_at DESC`,
      )
    ).rows.map((row) => ({
      ...row,
      publishBlocked: publishBlock(row.manifest.requires),
    }));
  }

  async compose(actor: string, body: unknown) {
    const parsed = packComposeSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(
        400,
        "PACK_INPUT",
        "请核对包信息、课程、秘境、版本和授权确认。",
      );
    const { manifest: m, sources, prerequisites } = parsed.data;
    const ids = [...m.lessons, ...(m.map?.scenes.map((n) => n.id) ?? [])];
    if (
      new Set(ids).size !== ids.length ||
      sources.length !== ids.length ||
      prerequisites.some((p) => !m.lessons.includes(p.lesson)) ||
      new Set(prerequisites.map((p) => p.lesson)).size !== prerequisites.length
    )
      throw new ApiError(
        400,
        "PACK_INPUT",
        "来源或前置课重复，请检查选中的内容。",
      );
    // Read the entire set at one database snapshot and reject stale editor tabs.
    const rows = (
      await this.db.pool.query(
        "SELECT id,kind,definition,updated_at::text AS revision FROM content_items WHERE id=ANY($1::text[]) AND kind IN ('lesson','place') AND status<>'retired'",
        [ids],
      )
    ).rows;
    const source = (id: string, kind: string) => {
      const row = rows.find((r) => r.id === id && r.kind === kind);
      if (
        !row ||
        !sources.some((s) => s.id === id && s.revision === row.revision)
      )
        throw conflict();
      return row.definition;
    };
    const lessons = m.lessons.map((id) => {
      const lesson = source(id, "lesson");
      const override = prerequisites.find((p) => p.lesson === id);
      return override
        ? { ...lesson, prerequisite: override.requires ?? undefined }
        : lesson;
    });
    const scenes = m.map?.scenes.map((n) => source(n.id, "place")) ?? [];
    let bytes: Buffer;
    try {
      bytes = buildArchive({ manifest: m, lessons, scenes });
    } catch (e) {
      throw new ApiError(
        400,
        "INVALID_PACK",
        String((e as Error).message).slice(0, 300),
      );
    }
    return this.import(actor, bytes, "compose");
  }

  async design(actor: string, id: string | null, input: unknown) {
    const original = id === null ? undefined : await this.read(id);
    let bytes: Buffer;
    try {
      bytes = buildArchive(input);
    } catch (e) {
      throw new ApiError(
        400,
        "INVALID_PACK",
        String((e as Error).message).slice(0, 300),
      );
    }
    const { pack } = await checked(bytes);
    if (!pack.manifest.map || (original && !original.pack.manifest.map))
      throw conflict();
    if (
      original &&
      pack.manifest.id === original.pack.manifest.id &&
      pack.manifest.version === original.pack.manifest.version
    )
      throw new ApiError(
        409,
        "PACK_VERSION",
        "请先填写新版本或更换包编号，原版保持不变。",
      );
    return this.import(actor, bytes, "design");
  }

  async compare(base: string, id: string): Promise<PackComparison> {
    const load = async (key: string) => {
      return (await this.read(key)).pack;
    };
    const a = await load(base),
      b = await load(id);
    if (a.manifest.id !== b.manifest.id) throw conflict();
    const files = (pack: CoursePack) => {
      const map = new Map<string, string>();
      map.set("manifest.json", JSON.stringify(pack.manifest));
      for (const kind of ["lessons", "scenes"] as const)
        for (const item of pack[kind])
          map.set(kind + "/" + item.id + ".json", JSON.stringify(item));
      return map;
    };
    const before = files(a),
      after = files(b);
    return {
      base: a.manifest.version,
      version: b.manifest.version,
      added: [...after.keys()].filter((k) => !before.has(k)),
      removed: [...before.keys()].filter((k) => !after.has(k)),
      changed: [...before.keys()].filter(
        (k) => after.has(k) && before.get(k) !== after.get(k),
      ),
    };
  }

  catalogs() {
    return markets(this.db);
  }
  async sync(id: string, offline?: Buffer) {
    await refresh(this.db, id, offline);
    return this.catalogs();
  }
  async acquire(actor: string, id: string, hash: string) {
    return this.import(
      actor,
      await downloadFromMarket(this.db, id, hash),
      "acquire",
      "hub:" + id,
    );
  }
  async import(
    actor: string,
    bytes: Buffer,
    action = "import",
    origin = "local-file",
  ) {
    if (
      (process.env.ISLAND_PACK_IMPORT_ENABLED ??
        (process.env.NODE_ENV === "production" ? "false" : "true")) !== "true"
    )
      throw new ApiError(
        403,
        "PACK_IMPORT_OFF",
        "本站尚未开放新包导入与保存。",
      );
    const { pack, hash } = await checked(bytes);
    const m = pack.manifest;
    const missing = missingPlugins(m.requires);
    if (missing.length) return { accepted: false, title: m.title, missing };
    if (!m.map && pack.lessons.length !== 1)
      return {
        accepted: false,
        title: m.title,
        missing: [
          ...m.requires.filter((v) => v !== "lessons@1" && v !== "places@1"),
          ...(!m.map && pack.lessons.length !== 1 ? ["多课绑定"] : []),
        ],
      };
    return this.db.transaction(async (c) => {
      await c.query(
        "INSERT INTO course_packs(id,source,name) VALUES($1,$3,$2) ON CONFLICT DO NOTHING",
        [randomUUID(), m.id, origin],
      );
      const p = (
        await c.query(
          "SELECT id,revision FROM course_packs WHERE source=$2 AND name=$1 FOR UPDATE",
          [m.id, origin],
        )
      ).rows[0];
      await requireOffered(c, origin, hash);
      const old = (
        await c.query(
          "SELECT id,sha256,archive IS NULL AS discarded FROM pack_releases WHERE pack_id=$1 AND version=$2",
          [p.id, m.version],
        )
      ).rows[0];
      if (old) {
        if (old.sha256 !== hash)
          throw new ApiError(
            409,
            "PACK_COLLISION",
            "同名同版本的文件摘要不同，请核对来源并使用新版本。",
          );
        if (old.discarded) {
          await c.query("UPDATE pack_releases SET archive=$2 WHERE id=$1", [
            old.id,
            bytes,
          ]);
          await event(
            c,
            actor,
            randomUUID(),
            { id: old.id, pack_id: p.id },
            "reimport",
            {},
            p.revision,
          );
        }
        return { accepted: true, id: old.id, duplicate: !old.discarded };
      }
      const id = randomUUID();
      await c.query(
        "INSERT INTO pack_releases(id,pack_id,version,manifest,sha256,archive) VALUES($1,$2,$3,$4,$5,$6)",
        [id, p.id, m.version, m, hash, bytes],
      );
      await event(
        c,
        actor,
        randomUUID(),
        { id, pack_id: p.id },
        action,
        {},
        p.revision,
      );
      return { accepted: true, id, duplicate: false };
    });
  }

  async read(id: string) {
    const row = (
      await this.db.pool.query(
        "SELECT archive,sha256 FROM pack_releases WHERE id=$1 AND archive IS NOT NULL",
        [uuid(id)],
      )
    ).rows[0];
    if (!row) throw unavailable();
    const { pack, hash } = await checked(row.archive, false);
    if (hash !== row.sha256) throw conflict();
    return {
      bytes: row.archive as Buffer,
      pack,
      preview: {
        manifest: pack.manifest,
        scenes: pack.scenes,
        lessons: pack.lessons.map(learnerView),
      },
    };
  }

  async exportLesson(id: string, body: unknown) {
    const input = lessonExportSchema.safeParse(body);
    if (!input.success)
      throw new ApiError(
        400,
        "PACK_INPUT",
        "请填写发布者编号、署名、授权说明和课程版本。",
      );
    const { publisher, author, license, version } = input.data;
    const lesson = (
      await this.db.pool.query(
        `SELECT v.definition FROM content_items i JOIN content_versions v
      ON v.item_id=i.id AND v.version=i.latest_version
      WHERE i.kind='lesson' AND i.status='published' AND i.id=$1 AND v.version=$2`,
        [id, version],
      )
    ).rows[0]?.definition;
    if (!lesson) throw conflict();
    if (lesson.prerequisite)
      throw new ApiError(
        409,
        "PACK_PREREQUISITE",
        "这门课需要前置课，暂不能单独导出。",
      );
    return buildArchive({
      manifest: {
        schemaVersion: 1,
        id: publisher + "/" + id,
        version: version + ".0.0",
        title: lesson.title,
        author,
        license,
        requires: ["lessons@1", ...activityRequirements([lesson])],
        lessons: [id],
      },
      lessons: [lesson],
      scenes: [],
    });
  }

  private async materialize(c: PoolClient, row: Locked) {
    const bytes = (
      await c.query("SELECT archive FROM pack_releases WHERE id=$1", [row.id])
    ).rows[0].archive;
    const { pack, hash } = await checked(bytes);
    const m = pack.manifest;
    if (hash !== row.sha256 || (!m.map && pack.lessons.length !== 1))
      throw conflict();
    const scoped = (prefix: string, local: string) =>
      prefix +
      createHash("sha256")
        .update(row.pack_id + ":" + local)
        .digest("hex")
        .slice(0, 32);
    const members = new Map<string, string>();
    for (const member of (
      await c.query(
        "SELECT local_id,item_id FROM pack_members WHERE pack_id=$1",
        [row.pack_id],
      )
    ).rows)
      members.set(member.local_id, member.item_id);
    // Assign every ID before resolving prerequisites, even for forward references.
    for (const lesson of pack.lessons) {
      if (members.has(lesson.id)) continue;
      const id = "pk-" + randomUUID();
      await c.query(
        "INSERT INTO content_items(id,kind,definition) VALUES($1,'pack-lesson','{}')",
        [id],
      );
      await c.query(
        "INSERT INTO pack_members(pack_id,local_id,item_id) VALUES($1,$2,$3)",
        [row.pack_id, lesson.id, id],
      );
      members.set(lesson.id, id);
    }
    let first: { id: string; v: number } | undefined;
    for (const lesson of pack.lessons) {
      const id = members.get(lesson.id)!;
      const definition = {
        ...lesson,
        id,
        prerequisite: lesson.prerequisite && members.get(lesson.prerequisite),
        series: lesson.series && {
          ...lesson.series,
          id: scoped("ps-", lesson.series.id),
        },
      };
      const result = await c.query(
        `UPDATE content_items SET latest_version=latest_version+1,definition=$2,updated_at=now()
         WHERE id=$1 AND kind='pack-lesson' RETURNING latest_version`,
        [id, definition],
      );
      const v = result.rows[0].latest_version;
      await c.query(
        "INSERT INTO content_versions(item_id,version,definition) VALUES($1,$2,$3)",
        [id, v, definition],
      );
      await c.query(
        "INSERT INTO pack_release_lessons(release_id,pack_id,item_id,item_version,hint) VALUES($1,$2,$3,$4,$5)",
        [
          row.id,
          row.pack_id,
          id,
          v,
          m.hints?.find((h) => h.lesson === lesson.id)?.fallback ?? null,
        ],
      );
      first ??= { id, v };
    }
    if (m.map) {
      const place = (key: string) => scoped("pm-", key);
      for (const [i, node] of m.map.scenes.entries()) {
        const id = place(node.id);
        const scene = pack.scenes[i]!;
        const config = scene.space
          ? {
              ...scene,
              id,
              space: {
                ...scene.space,
                anchors: scene.space.anchors.map((a) =>
                  a.lesson ? { ...a, lesson: members.get(a.lesson)! } : a,
                ),
              },
            }
          : flatPackConfig({ ...scene, id });
        await c.query(
          `INSERT INTO pack_release_places(release_id,place_id,config,entry,home_gate,exits,lessons)
          VALUES($1,$2,$3,$4,$5,$6,$7)`,
          [
            row.id,
            id,
            config,
            node.id === m.map.entry,
            node.exits.includes("island"),
            node.exits.filter((key) => key !== "island").map(place),
            node.lessons.map((key) => members.get(key)!),
          ],
        );
      }
    }
    return first!;
  }

  async place(
    user: string,
    id: string,
    placeId: string,
    surfaces: boolean,
  ): Promise<PackPlace> {
    const result = await this.db.pool.query<PackPlace>(
      `SELECT r.id AS "releaseId",r.manifest->>'title' AS title,p.config,p.home_gate AS "homeGate",
       ARRAY(SELECT json_build_object('id',q.place_id,'name',q.config->>'name')
         FROM pack_release_places q WHERE q.release_id=p.release_id AND q.place_id=ANY(p.exits)
         ORDER BY array_position(p.exits,q.place_id)) AS exits,
       ARRAY(SELECT json_build_object('id',l.item_id,'title',v.definition->>'title','hint',l.hint,
           'prerequisite',pv.definition->>'title',
           'locked',pl.item_id IS NOT NULL AND NOT EXISTS(
             SELECT 1 FROM learning_sessions s WHERE s.user_id=$1 AND s.lesson_id=pl.item_id AND s.status='completed'),
           'completed',EXISTS(
             SELECT 1 FROM learning_sessions s WHERE s.user_id=$1 AND s.lesson_id=l.item_id AND s.status='completed'))
         FROM pack_release_lessons l JOIN content_versions v ON v.item_id=l.item_id AND v.version=l.item_version
         LEFT JOIN pack_release_lessons pl ON pl.release_id=l.release_id AND pl.item_id=v.definition->>'prerequisite'
         LEFT JOIN content_versions pv ON pv.item_id=pl.item_id AND pv.version=pl.item_version
         WHERE l.release_id=p.release_id AND l.item_id=ANY(p.lessons)
         ORDER BY array_position(p.lessons,l.item_id)) AS lessons
       FROM pack_release_places p JOIN pack_releases r ON r.id=p.release_id
       JOIN pack_bindings b ON b.release_id=r.id
       WHERE b.user_id=$1 AND b.active AND r.state IN ('published','retired') AND r.id=$2 AND p.place_id=$3`,
      [user, uuid(id), placeId],
    );
    if (!result.rows[0]) throw unavailable();
    if (result.rows[0].config.space && !surfaces)
      throw new ApiError(
        409,
        "MISSING_SURFACES",
        "此地图需要 surfaces@1，请更新客户端。学习进度已保留。",
      );
    return result.rows[0];
  }

  async change(actor: string, id: string, input: Change) {
    return this.db.transaction(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        actor + ":" + input.operation,
      ]);
      const old = (
        await c.query(
          "SELECT receipt FROM pack_events WHERE actor=$1 AND operation=$2",
          [actor, input.operation],
        )
      ).rows[0]?.receipt;
      if (old) {
        if (
          old.id !== id ||
          old.action !== input.action ||
          old.revision !== input.revision + 1
        )
          throw conflict();
        return old;
      }
      // Lock first, then take a fresh READ COMMITTED snapshot of the selected release.
      const locked = await c.query(
        `SELECT p.id FROM ${join} WHERE r.id=$1 AND r.archive IS NOT NULL FOR UPDATE OF p`,
        [uuid(id)],
      );
      if (!locked.rowCount) throw unavailable();
      const row = (
        await c.query<Locked>(
          `SELECT ${columns},r.pack_id,r.item_id FROM ${join} WHERE r.id=$1 AND r.archive IS NOT NULL`,
          [id],
        )
      ).rows[0]!;
      if (!row) throw unavailable();
      const { action, revision, operation } = input;
      if (action === "add" || action === "remove") {
        if (
          action === "add" &&
          !(
            await c.query(
              "SELECT 1 FROM pack_bindings WHERE user_id=$1 AND release_id=$2",
              [actor, id],
            )
          ).rowCount
        )
          requireDistribution(row.manifest.requires);
        const b = (
          await c.query(
            "SELECT release_id,active,revision FROM pack_bindings WHERE user_id=$1 AND pack_id=$2",
            [actor, row.pack_id],
          )
        ).rows[0];
        if ((b?.revision ?? 0) !== revision || (b && b.release_id !== row.id))
          throw conflict();
        if (
          action === "add"
            ? b?.active ||
              !(row.state === "published" || (b && row.state === "retired"))
            : !b?.active
        )
          throw unavailable();
        await c.query(
          `INSERT INTO pack_bindings(user_id,pack_id,release_id,active,revision) VALUES($1,$2,$3,$4,1)
          ON CONFLICT(user_id,pack_id) DO UPDATE SET active=EXCLUDED.active, revision=pack_bindings.revision+1`,
          [actor, row.pack_id, row.id, action === "add"],
        );
        return event(c, actor, operation, row, action, b ?? {}, revision + 1);
      }
      if (row.revision !== revision) throw conflict();
      const current =
        (
          await c.query(
            "SELECT id FROM pack_releases WHERE pack_id=$1 AND state='published'",
            [row.pack_id],
          )
        ).rows[0]?.id ?? null;
      if (action === "discard") {
        const removed = await c.query(
          `UPDATE pack_releases SET archive=NULL WHERE id=$1 AND state='pending' AND archive IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM pack_bindings WHERE release_id=$1)`,
          [id],
        );
        if (!removed.rowCount) throw conflict();
      } else if (action === "publish") {
        requireDistribution(row.manifest.requires);
        await requireOffered(c, row.source, row.sha256);
        if (row.state === "disabled" || row.state === "published")
          throw conflict();
        const item = row.item_id ? null : await this.materialize(c, row);
        await c.query(
          "UPDATE pack_releases SET state='retired' WHERE pack_id=$1 AND state='published'",
          [row.pack_id],
        );
        await c.query(
          "UPDATE pack_releases SET state='published',item_id=coalesce(item_id,$2),item_version=coalesce(item_version,$3) WHERE id=$1",
          [id, item?.id, item?.v],
        );
      } else {
        if (
          action === "retire"
            ? row.state !== "published"
            : action === "restore"
              ? row.state !== "disabled"
              : !["published", "retired"].includes(row.state)
        )
          throw conflict();
        await c.query("UPDATE pack_releases SET state=$2 WHERE id=$1", [
          id,
          action === "disable" ? "disabled" : "retired",
        ]);
      }
      await c.query("UPDATE course_packs SET revision=revision+1 WHERE id=$1", [
        row.pack_id,
      ]);
      return event(
        c,
        actor,
        operation,
        row,
        action,
        { current, state: row.state },
        revision + 1,
      );
    });
  }

  async claim(user: string, id: string) {
    return this.db.transaction(async (c) => {
      const access = await c.query(
        `SELECT p.id FROM course_packs p JOIN pack_releases r ON r.pack_id=p.id
        WHERE r.id=$1 FOR SHARE OF p`,
        [uuid(id)],
      );
      if (
        !access.rowCount ||
        !(
          await c.query(
            "SELECT 1 FROM enabled_pack_lessons WHERE user_id=$1 AND release_id=$2",
            [user, id],
          )
        ).rowCount
      )
        throw unavailable();
      return grantMapBadge(c, user, id);
    });
  }

  async offers(user: string) {
    const { rows } = await this.db.pool.query(
      `SELECT r.id,r.version,p.name,p.source,r.manifest->'requires' AS capabilities,b.release_id AS bound,r.manifest->>'title' AS title,r.manifest->>'author' AS author,
      (SELECT CASE WHEN pc.journaled_at IS NULL THEN 'pending' ELSE 'granted' END FROM pack_completions pc WHERE pc.user_id=$1 AND pc.release_id=r.id) AS completion,
      coalesce(b.active,false) AS added, coalesce(b.revision,0) AS revision, r.state='disabled' AS disabled,
      CASE WHEN b.active AND r.state<>'disabled' AND NOT (r.manifest ? 'map') THEN r.item_id END AS "lessonId",
      CASE WHEN b.active AND r.state<>'disabled' THEN
       (SELECT place_id FROM pack_release_places WHERE release_id=r.id AND entry) END AS "mapEntry",
      ARRAY(SELECT item_id FROM pack_release_lessons WHERE release_id=r.id AND b.active AND r.state<>'disabled') AS "lessonIds",
      CASE WHEN b.active AND r.state<>'disabled' AND NOT (r.manifest ? 'map') THEN r.manifest->'hints'->0->>'fallback' END AS hint
      FROM ${join} LEFT JOIN pack_bindings b ON b.pack_id=p.id AND b.user_id=$1
      WHERE (b.release_id=r.id OR (b.release_id IS NULL AND r.state='published'))
      ORDER BY p.name`,
      [user],
    );
    return rows
      .filter(
        (row) =>
          row.bound ||
          (!publishBlock(row.capabilities) &&
            !missingPlugins(row.capabilities).length),
      )
      .map(({ bound, capabilities, ...row }) => row);
  }
}
