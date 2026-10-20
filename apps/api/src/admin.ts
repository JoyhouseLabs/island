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
  Req,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, extname } from "node:path";
import {
  animalConfigSchema,
  bookSchema,
  placeSchema,
  type AnimalConfig,
  type AssetInfo,
  type Book,
  type PlaceConfig,
} from "@island/contracts";
import { AuthService } from "./auth.js";
import { Database } from "./database.js";
import { ApiError } from "./errors.js";
import { assetStoreDir, ensureAssetStore } from "./content.js";

type ContentKind = "book" | "animal" | "place";
const schemas = {
  book: bookSchema,
  animal: animalConfigSchema,
  place: placeSchema,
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
  async requireAdmin(req: FastifyRequest) {
    const user = await this.auth.current(req);
    if (user.role !== "admin")
      throw new ApiError(403, "FORBIDDEN", "需要管理员权限。");
    return user;
  }
  async list(kind: ContentKind) {
    const { rows } = await this.db.pool.query(
      `SELECT i.id, i.status, i.latest_version, i.updated_at, i.definition,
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
    await this.requireAdmin(req);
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
    if (kind === "animal") await checkAsset(this.db, parsed.data);
    const { rowCount } = await this.db.pool.query(
      `INSERT INTO content_items(id,kind,status,latest_version,definition,updated_at)
       VALUES($1,$2,'draft',0,$3,now())
       ON CONFLICT(id) DO UPDATE SET definition=$3, updated_at=now()`,
      [id, kind, JSON.stringify(parsed.data)],
    );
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
      if (kind === "animal") await checkAsset(this.db, parsed.data);
      const version = item.latest_version + 1;
      await c.query(
        "UPDATE content_items SET latest_version=$2, status='published', updated_at=now() WHERE id=$1",
        [id, version],
      );
      await c.query(
        "INSERT INTO content_versions(item_id,version,definition) VALUES($1,$2,$3)",
        [id, version, JSON.stringify(parsed.data)],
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
  data: Book | AnimalConfig | PlaceConfig,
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
}

@Controller("admin")
export class AdminController {
  constructor(@Inject(AdminService) private admin: AdminService) {}
  @Get("overview") async overview(@Req() req: FastifyRequest) {
    await this.admin.requireAdmin(req);
    const counts = await Promise.all(
      (["book", "animal", "place"] as const).map(async (kind) => {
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
  @Get("books") async books(@Req() req: FastifyRequest) {
    await this.admin.requireAdmin(req);
    return this.admin.list("book");
  }
  @Get("animals") async animals(@Req() req: FastifyRequest) {
    await this.admin.requireAdmin(req);
    return this.admin.list("animal");
  }
  @Get("places") async places(@Req() req: FastifyRequest) {
    await this.admin.requireAdmin(req);
    return this.admin.list("place");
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
  @Post("assets") upload(@Req() req: FastifyRequest) {
    return this.admin.saveAsset(req);
  }
  @Get("assets") async assets(@Req() req: FastifyRequest) {
    await this.admin.requireAdmin(req);
    return this.admin.listAssets();
  }
  @Delete("assets/:id") deleteAsset(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.admin.deleteAsset(req, id);
  }
}
