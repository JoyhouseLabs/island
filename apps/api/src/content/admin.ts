import {requireLessonPlugins} from "../learning/plugins.js";
import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Injectable,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, extname } from "node:path";
import {
  lessonSchema,
  animalConfigSchema,
  bookDraftSchema,
  knowledgeCardSchema,
  placeSchema,
  type Lesson,
  type AnimalConfig,
  type AssetInfo,
  type Book,
  type KnowledgeCard,
  type PlaceConfig,
} from "@island/contracts";
import { AuthService } from "../auth/auth.js";
import { Database } from "../core/database.js";
import { ApiError, uuid } from "../core/errors.js";
import { requireFeature } from "../core/features.js";
import { ensureAssetStore } from "./content.js";
import { assetStoreDir } from "../core/paths.js";

type ContentKind = "book" | "animal" | "place" | "card" | "lesson";
const itemIdPattern = /^[a-z0-9-]{2,40}$/;
const schemas = {
  lesson: lessonSchema,
  book: bookDraftSchema,
  animal: animalConfigSchema,
  place: placeSchema,
  card: knowledgeCardSchema,
} as const;
/** Upload whitelist. No SVG: served same-origin, scripts inside would be XSS. */
const uploadTypes: Record<string, { kind: AssetInfo["kind"]; ext: string }> = {
  "model/gltf-binary": { kind: "model", ext: ".glb" },
  "audio/wav": { kind: "audio", ext: ".wav" },
  "audio/mpeg": { kind: "audio", ext: ".mp3" },
  "audio/ogg": { kind: "audio", ext: ".ogg" },
  "audio/mp4": { kind: "audio", ext: ".m4a" },
  "image/png": { kind: "image", ext: ".png" },
  "image/jpeg": { kind: "image", ext: ".jpg" },
  "image/webp": { kind: "image", ext: ".webp" },
  "application/pdf": { kind: "pdf", ext: ".pdf" },
};

@Injectable()
export class AdminService {
  constructor(
    @Inject(Database) private db: Database,
    @Inject(AuthService) private auth: AuthService,
  ) {}
  /** The signed-in account behind a console request. Console requests only
   *  count from a console origin; a game page cannot act as the console. */
  private async consoleUser(req: FastifyRequest) {
    const origin = req.headers.origin;
    if (!origin || !this.auth.config.adminOrigins.includes(origin))
      throw new ApiError(403, "ADMIN_ORIGIN", "请从管理台打开。");
    const user = await this.auth.current(req);
    if (user.provider === "guest")
      throw new ApiError(403, "FORBIDDEN", "访客不能使用管理台。");
    return user;
  }
  /** Who may do everything: an admin. Publishing, assets, users, agents
   *  and operations ask for this. */
  async requireAdmin(req: FastifyRequest) {
    const user = await this.consoleUser(req);
    if (user.role !== "admin")
      throw new ApiError(403, "FORBIDDEN", "需要管理员权限。");
    return user;
  }
  /** Who may edit content and its drafts: a content editor or an admin.
   *  An editor reads the content lists, saves drafts, and nothing else. */
  async requireEditor(req: FastifyRequest) {
    const user = await this.consoleUser(req);
    if (user.role !== "admin" && user.role !== "editor")
      throw new ApiError(403, "FORBIDDEN", "需要内容编辑或管理员权限。");
    return user;
  }
  async searchUsers(query: string) {
    const needle = query.trim().slice(0, 40).replace(/[%_\\]/g, "");
    const { rows } = await this.db.pool.query(
      `SELECT id, name FROM users
       WHERE $1 = '' OR name ILIKE '%' || $1 || '%'
       ORDER BY created_at DESC
       LIMIT 20`,
      [needle],
    );
    return rows as { id: string; name: string }[];
  }
  async listInstalls(userId: string) {
    const { rows } = await this.db.pool.query(
      `SELECT n.item_id AS "itemId", n.version, i.kind, i.status,
              COALESCE(v.definition->>'name', v.definition->>'title', n.item_id) AS name
       FROM island_installs n
       JOIN content_items i ON i.id = n.item_id
       JOIN content_versions v ON v.item_id = n.item_id AND v.version = n.version
       WHERE n.user_id = $1
       ORDER BY i.kind, n.item_id`,
      [uuid(userId)],
    );
    return rows as {
      itemId: string;
      version: number;
      kind: string;
      status: string;
      name: string;
    }[];
  }
  async installFor(userId: string, itemId: string) {
    if (!itemIdPattern.test(itemId))
      throw new ApiError(400, "INVALID_ITEM", "要装上的内容编号无效。");
    const ownerId = uuid(userId);
    const { rows } = await this.db.pool.query(
      "SELECT latest_version, status FROM content_items WHERE id=$1 AND kind NOT IN ('adult-practice','pack-lesson')",
      [itemId],
    );
    const item = rows[0] as
      | { latest_version: number; status: string }
      | undefined;
    if (!item || item.status !== "published" || item.latest_version < 1)
      throw new ApiError(
        409,
        "NOT_PUBLISHED",
        "先发布这一份内容，再装到某个人的岛上。",
      );
    const owner = await this.db.pool.query("SELECT 1 FROM users WHERE id=$1", [
      ownerId,
    ]);
    if (!owner.rowCount) throw new ApiError(404, "USER_NOT_FOUND", "找不到这个人。");
    await this.db.pool.query(
      `INSERT INTO island_installs(user_id, item_id, version)
       VALUES($1,$2,$3)
       ON CONFLICT (user_id, item_id)
       DO UPDATE SET version = EXCLUDED.version, installed_at = now()`,
      [ownerId, itemId, item.latest_version],
    );
    return { ok: true as const, version: item.latest_version };
  }
  async uninstall(userId: string, itemId: string) {
    if (!itemIdPattern.test(itemId))
      throw new ApiError(400, "INVALID_ITEM", "要卸下的内容编号无效。");
    await this.db.pool.query(
      "DELETE FROM island_installs WHERE user_id=$1 AND item_id=$2",
      [uuid(userId), itemId],
    );
    return { ok: true as const };
  }
  async list(kind: ContentKind | "adult-practice") {
    const { rows } = await this.db.pool.query(
      `SELECT i.id, i.status, i.latest_version, i.updated_at, i.updated_at::text AS revision, i.definition,
         (SELECT max(v.version) FROM content_versions v WHERE v.item_id = i.id) AS published_version
       FROM content_items i WHERE i.kind=$1 ORDER BY i.updated_at DESC`,
      [kind],
    );
    return rows;
  }
  async save(
    req: FastifyRequest,
    kind: ContentKind,
    id: string,
    body: unknown,
  ) {
    await this.requireEditor(req);
    const parsed = schemas[kind].safeParse(
      typeof body === "object" && body !== null && "definition" in body
        ? (body as { definition: unknown }).definition
        : null,
    );
    if (!parsed.success)
      throw new ApiError(
        400,
        "INVALID_CONTENT",
        `内容校验未通过：${parsed.error.issues[0]?.message ?? "格式错误"}`,
      );
    if (parsed.data.id !== id)
      throw new ApiError(400, "ID_MISMATCH", "内容 id 与地址不一致。");
    if (kind === "card") requireFeature("cards");
    if (kind === "animal") await checkAsset(this.db, parsed.data);
    if (kind === "card") await checkAsset(this.db, parsed.data);
    const { rowCount } = await this.db.pool.query(
      `INSERT INTO content_items(id,kind,status,latest_version,definition,updated_at)
       VALUES($1,$2,'draft',0,$3,now())
       ON CONFLICT(id) DO UPDATE SET definition=$3, updated_at=now() WHERE content_items.kind=EXCLUDED.kind`,
      [id, kind, JSON.stringify(parsed.data)],
    );
    if (!rowCount) throw new ApiError(409, "CONTENT_KIND_CONFLICT", "这个编号已被其他类型的内容使用。");
    return { ok: true, rowCount };
  }
  /** Freezes the current draft as a new immutable published version. */
  async publish(req: FastifyRequest, kind: ContentKind, id: string) {
    await this.requireAdmin(req);
    return this.db.transaction(async (c) => {
      const { rows } = await c.query(
        "SELECT * FROM content_items WHERE id=$1 AND kind=$2 FOR UPDATE",
        [id, kind],
      );
      const item = rows[0] as
        | { definition: unknown; latest_version: number }
        | undefined;
      if (!item) throw new ApiError(404, "NOT_FOUND", "内容不存在。");
      const parsed = schemas[kind].safeParse(item.definition);
      if (!parsed.success)
        throw new ApiError(
          400,
          "INVALID_CONTENT",
          `草稿校验未通过：${parsed.error.issues[0]?.message ?? "格式错误"}`,
        );
      if (kind === "card") requireFeature("cards");
      if (kind === "animal") await checkAsset(this.db, parsed.data);
      if (kind === "card") await checkAsset(this.db, parsed.data);
      if(kind==="lesson")requireLessonPlugins(lessonSchema.parse(parsed.data));
      // Only the editorial draft carries the private lesson plan.
      let edition = parsed.data;
      if ("readingDesign" in edition) {
        const { readingDesign, ...readerBook } = edition;
        edition = readerBook;
      }
      const version = item.latest_version + 1;
      await c.query(
        "UPDATE content_items SET latest_version=$2, status='published', updated_at=now() WHERE id=$1",
        [id, version],
      );
      await c.query(
        "INSERT INTO content_versions(item_id,version,definition) VALUES($1,$2,$3)",
        [id, version, JSON.stringify(edition)],
      );
      return { ok: true, version };
    });
  }
  async retire(req: FastifyRequest, kind: ContentKind, id: string) {
    await this.requireAdmin(req);
    const { rowCount } = await this.db.pool.query(
      "UPDATE content_items SET status='retired', updated_at=now() WHERE id=$1 AND kind=$2",
      [id, kind],
    );
    if (!rowCount) throw new ApiError(404, "NOT_FOUND", "内容不存在。");
    return { ok: true };
  }
  async bookSourceInfo(req: FastifyRequest, bookId: string) {
    await this.requireEditor(req);
    const { rows } = await this.db.pool.query(
      `SELECT f.filename, f.sha256, octet_length(f.pdf) AS bytes FROM content_items i
       LEFT JOIN book_editor_sources f ON f.book_id=i.id WHERE i.kind='book' AND i.id=$1`,
      [bookId],
    );
    if (!rows.length)
      throw new ApiError(404, "NO_BOOK", "先保存书稿，再上传编辑原稿。");
    return { file: rows[0].sha256 ? rows[0] : null, voiceConfigured: !!this.auth.config.guidedVoice };
  }
  async saveBookSource(req: FastifyRequest, bookId: string) {
    await this.bookSourceInfo(req, bookId);
    const file = await req.file();
    if (!file) throw new ApiError(400, "NO_FILE", "请选择 PDF 文件。");
    const bytes = await file.toBuffer();
    if (
      bytes.subarray(0, 5).toString("ascii") !== "%PDF-" ||
      !bytes.subarray(-2048).includes(Buffer.from("%%EOF"))
    )
      throw new ApiError(415, "INVALID_PDF", "请选择完整的 PDF 文件。");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const filename =
      (file.filename || "原稿.pdf")
        .split(/[\\/]/)
        .pop()!
        .replace(/[\x00-\x1f\x7f]/g, "")
        .slice(0, 160) || "原稿.pdf";
    const previous = req.headers["if-match"];
    const fields = [bookId, filename, sha256, bytes];
    const returning = " RETURNING filename,sha256,octet_length(pdf) AS bytes";
    const { rows } =
      typeof previous === "string"
        ? await this.db.pool.query(
            `UPDATE book_editor_sources SET filename=$2,sha256=$3,pdf=$4,updated_at=now()
           WHERE book_id=$1 AND (sha256=$5 OR sha256=$3)` + returning,
            [...fields, previous.replace(/^"|"$/g, "")],
          )
        : await this.db.pool.query(
            `INSERT INTO book_editor_sources(book_id,filename,sha256,pdf) VALUES($1,$2,$3,$4)
           ON CONFLICT(book_id) DO UPDATE SET filename=EXCLUDED.filename
           WHERE book_editor_sources.sha256=EXCLUDED.sha256` + returning,
            fields,
          );
    if (!rows.length)
      throw new ApiError(
        409,
        "SOURCE_CHANGED",
        "另一位编辑已更新原稿。请重新查看后再替换。",
      );
    return { file: rows[0] };
  }
  async removeBookSource(req: FastifyRequest, bookId: string) {
    await this.requireEditor(req);
    const previous = req.headers["if-match"];
    const { rowCount } = await this.db.pool.query(
      "DELETE FROM book_editor_sources WHERE book_id=$1 AND sha256=$2",
      [
        bookId,
        typeof previous === "string" ? previous.replace(/^"|"$/g, "") : null,
      ],
    );
    if (!rowCount)
      throw new ApiError(409, "SOURCE_CHANGED", "原稿已改变，请刷新后再操作。");
    return { file: null };
  }
  async bookSourceFile(
    req: FastifyRequest,
    bookId: string,
    reply: FastifyReply,
  ) {
    await this.requireEditor(req);
    const { rows } = await this.db.pool.query(
      "SELECT pdf FROM book_editor_sources WHERE book_id=$1",
      [bookId],
    );
    if (!rows.length) throw new ApiError(404, "NO_SOURCE", "尚未录入原稿。");
    return reply
      .header("Cache-Control", "private, no-store")
      .header("Content-Security-Policy", "sandbox")
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Disposition", 'inline; filename="source.pdf"')
      .type("application/pdf")
      .send(rows[0].pdf);
  }
  async saveAsset(req: FastifyRequest): Promise<AssetInfo> {
    await this.requireAdmin(req);
    const file = await req.file();
    if (!file) throw new ApiError(400, "NO_FILE", "请选择要上传的文件。");
    const info = uploadTypes[file.mimetype];
    // Browsers often label GLB as a generic binary stream; trust the suffix.
    const glbByName =
      file.mimetype === "application/octet-stream" &&
      file.filename?.toLowerCase().endsWith(".glb")
        ? uploadTypes["model/gltf-binary"]
        : undefined;
    const type = info ?? glbByName;
    if (!type)
      throw new ApiError(
        415,
        "UNSUPPORTED_MEDIA",
        "只支持 GLB、常见音频与 PNG/JPG/WebP 图片。",
      );
    const bytes = await file.toBuffer();
    if (!bytes.length) throw new ApiError(400, "EMPTY_FILE", "文件是空的。");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const existing = (
      await this.db.pool.query(
        "SELECT id,sha256,mime,bytes,kind,filename FROM asset_objects WHERE sha256=$1",
        [sha256],
      )
    ).rows[0] as AssetInfo | undefined;
    if (existing) return existing;
    await ensureAssetStore();
    const storage = sha256 + (extname(file.filename || "").toLowerCase() || type.ext);
    const path = join(assetStoreDir, storage);
    if (!existsSync(path)) await writeFile(path, bytes);
    const asset: AssetInfo = {
      id: randomUUID(),
      sha256,
      mime: file.mimetype === "application/octet-stream" ? "model/gltf-binary" : file.mimetype,
      bytes: bytes.length,
      kind: type.kind,
      filename: (file.filename || storage).slice(0, 120),
    };
    await this.db.pool.query(
      "INSERT INTO asset_objects(id,sha256,mime,bytes,storage_path,kind,filename) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [
        asset.id,
        asset.sha256,
        asset.mime,
        asset.bytes,
        storage,
        asset.kind,
        asset.filename,
      ],
    );
    return asset;
  }
  async listAssets() {
    const { rows } = await this.db.pool.query(
      "SELECT id,sha256,mime,bytes,kind,filename,uploaded_at FROM asset_objects ORDER BY uploaded_at DESC LIMIT 200",
    );
    return rows;
  }
  async deleteAsset(req: FastifyRequest, id: string) {
    await this.requireAdmin(req);
    const { rowCount } = await this.db.pool.query(
      "DELETE FROM asset_objects WHERE id=$1",
      [id],
    );
    if (!rowCount) throw new ApiError(404, "NOT_FOUND", "资源不存在。");
    return { ok: true };
  }
}

/** Content asset references must point at uploaded objects that still exist. */
async function checkAsset(
  db: Database,
  data: Book | AnimalConfig | PlaceConfig | KnowledgeCard | Lesson,
) {
  if ("species" in data && data.species === "custom" && data.assetId) {
    const { rowCount } = await db.pool.query(
      "SELECT 1 FROM asset_objects WHERE id=$1 AND kind='model'",
      [data.assetId],
    );
    if (!rowCount)
      throw new ApiError(400, "ASSET_MISSING", "所选 GLB 素材不存在。");
  }
  if ("ambience" in data && data.ambience?.assetId) {
    const { rowCount } = await db.pool.query(
      "SELECT 1 FROM asset_objects WHERE id=$1 AND kind='audio'",
      [data.ambience.assetId],
    );
    if (!rowCount)
      throw new ApiError(400, "ASSET_MISSING", "所选环境声音频不存在。");
  }
  if ("look" in data && data.image) {
    const { rowCount } = await db.pool.query(
      "SELECT 1 FROM asset_objects WHERE id=$1 AND kind='image'",
      [data.image],
    );
    if (!rowCount)
      throw new ApiError(400, "ASSET_MISSING", "所选卡片图片不存在。");
  }
}

@Controller("admin")
export class AdminController {
  constructor(@Inject(AdminService) private admin: AdminService) {}
  @Get("overview") async overview(@Req() req: FastifyRequest) {
    await this.admin.requireEditor(req);
    const counts = await Promise.all(
      (["book", "animal", "place", "card"] as const).map(async (kind) => {
        const items = await this.admin.list(kind);
        return {
          [kind]: {
            total: items.length,
            published: items.filter(
              (r: { status: string }) => r.status === "published",
            ).length,
          },
        };
      }),
    );
    return Object.assign({}, ...counts);
  }
  @Get("lessons") async lessons(@Req() req: FastifyRequest) {
    await this.admin.requireEditor(req);
    return this.admin.list("lesson");
  }
  @Put("lessons/:id") saveLesson(@Req() req: FastifyRequest, @Param("id") id: string, @Body() body: unknown) {
    return this.admin.save(req, "lesson", id, body);
  }
  @Post("lessons/:id/publish") publishLesson(@Req() req: FastifyRequest, @Param("id") id: string) {
    return this.admin.publish(req, "lesson", id);
  }
  @Post("lessons/:id/retire") retireLesson(@Req() req: FastifyRequest, @Param("id") id: string) {
    return this.admin.retire(req, "lesson", id);
  }
  @Get("books") async books(@Req() req: FastifyRequest) {
    await this.admin.requireEditor(req);
    return this.admin.list("book");
  }
  @Get("animals") async animals(@Req() req: FastifyRequest) {
    await this.admin.requireEditor(req);
    return this.admin.list("animal");
  }
  @Get("places") async places(@Req() req: FastifyRequest) {
    await this.admin.requireEditor(req);
    return this.admin.list("place");
  }
  @Get("cards") async cards(@Req() req: FastifyRequest) {
    await this.admin.requireEditor(req);
    return this.admin.list("card");
  }
  @Get("books/:id/source") bookSourceInfo(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.admin.bookSourceInfo(req, id);
  }
  @Post("books/:id/source") saveBookSource(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.admin.saveBookSource(req, id);
  }
  @Delete("books/:id/source") removeBookSource(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.admin.removeBookSource(req, id);
  }
  @Get("books/:id/source/pdf") bookSourceFile(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Res() reply: FastifyReply,
  ) {
    return this.admin.bookSourceFile(req, id, reply);
  }
  @Put("books/:id") saveBook(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.admin.save(req, "book", id, body);
  }
  @Put("animals/:id") saveAnimal(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.admin.save(req, "animal", id, body);
  }
  @Put("places/:id") savePlace(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.admin.save(req, "place", id, body);
  }
  @Put("cards/:id") saveCard(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.admin.save(req, "card", id, body);
  }
  @Post("books/:id/publish") publishBook(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.admin.publish(req, "book", id);
  }
  @Post("animals/:id/publish") publishAnimal(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.admin.publish(req, "animal", id);
  }
  @Post("places/:id/publish") publishPlace(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.admin.publish(req, "place", id);
  }
  @Post("cards/:id/publish") publishCard(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.admin.publish(req, "card", id);
  }
  @Post("books/:id/retire") retireBook(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.admin.retire(req, "book", id);
  }
  @Post("animals/:id/retire") retireAnimal(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.admin.retire(req, "animal", id);
  }
  @Post("places/:id/retire") retirePlace(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.admin.retire(req, "place", id);
  }
  @Post("cards/:id/retire") retireCard(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.admin.retire(req, "card", id);
  }
  @Post("assets") upload(@Req() req: FastifyRequest) {
    return this.admin.saveAsset(req);
  }
  @Get("users") async users(@Req() req: FastifyRequest, @Query("q") q?: string) {
    await this.admin.requireAdmin(req);
    const raw = Array.isArray(q) ? q[0] : q;
    return { users: await this.admin.searchUsers(raw ?? "") };
  }
  @Get("users/:id/installs") async installs(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    await this.admin.requireAdmin(req);
    return { installs: await this.admin.listInstalls(id) };
  }
  @Post("users/:id/installs") async install(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    await this.admin.requireAdmin(req);
    const itemId =
      body && typeof body === "object" && "itemId" in body
        ? String((body as { itemId?: unknown }).itemId ?? "").trim()
        : "";
    return this.admin.installFor(id, itemId);
  }
  @Delete("users/:id/installs/:itemId") async uninstall(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Param("itemId") itemId: string,
  ) {
    await this.admin.requireAdmin(req);
    return this.admin.uninstall(id, itemId);
  }
  @Get("assets") async assets(@Req() req: FastifyRequest) {
    await this.admin.requireEditor(req);
    return this.admin.listAssets();
  }
  @Delete("assets/:id") deleteAsset(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.admin.deleteAsset(req, id);
  }
}
