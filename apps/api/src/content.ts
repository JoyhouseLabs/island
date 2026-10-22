import {
  Controller,
  Get,
  Inject,
  Injectable,
  Param,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { stat, mkdir } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import {
  animalConfigSchema,
  bookSchema,
  books as builtinBooks,
  builtinCards,
  findChapter,
  knowledgeCardSchema,
  placeSchema,
  type AnimalConfig,
  type Book,
  type KnowledgeCard,
  type PlaceConfig,
} from "@island/contracts";
import { Database } from "./database.js";
import { AuthService } from "./auth.js";
import { WorldsService } from "./worlds.js";
import { ApiError, uuid } from "./errors.js";
import { requireFeature } from "./features.js";

/** Uploaded asset files live outside the app packages: <repo>/data/assets. */
export const assetStoreDir = fileURLToPath(
  new URL("../../../data/assets/", import.meta.url),
);
export async function ensureAssetStore() {
  await mkdir(assetStoreDir, { recursive: true });
}

/** Reads the content installed on one owner's island. Definitions stay in
 *  content_versions; which version an island uses is island_installs. */
@Injectable()
export class ContentService {
  constructor(@Inject(Database) private db: Database) {}
  private async installed(ownerId: string, kind: "book" | "animal" | "place" | "card") {
    const { rows } = await this.db.pool.query(
      `SELECT v.item_id AS id, v.definition
       FROM island_installs n
       JOIN content_items i ON i.id = n.item_id
       JOIN content_versions v ON v.item_id = n.item_id AND v.version = n.version
       WHERE n.user_id = $1 AND i.kind = $2 AND i.status = 'published'
       ORDER BY n.item_id`,
      [ownerId, kind],
    );
    return rows as { id: string; definition: unknown }[];
  }
  /** Installed books override built-ins with the same id; classics stay. */
  async booksFor(ownerId: string): Promise<Book[]> {
    const parsed = (await this.installed(ownerId, "book"))
      .map((r) => bookSchema.safeParse(r.definition))
      .filter((r): r is { success: true; data: Book } => r.success)
      .map((r) => r.data);
    const byId = new Map(parsed.map((b) => [b.id, b]));
    return [
      ...builtinBooks.map((b) => byId.get(b.id) ?? b),
      ...parsed.filter((b) => !builtinBooks.some((x) => x.id === b.id)),
    ];
  }
  async animalsFor(ownerId: string): Promise<AnimalConfig[]> {
    return (await this.installed(ownerId, "animal"))
      .map((r) => animalConfigSchema.safeParse(r.definition))
      .filter((r): r is { success: true; data: AnimalConfig } => r.success)
      .map((r) => r.data);
  }
  async placesFor(ownerId: string): Promise<PlaceConfig[]> {
    return (await this.installed(ownerId, "place"))
      .map((r) => placeSchema.safeParse(r.definition))
      .filter((r): r is { success: true; data: PlaceConfig } => r.success)
      .map((r) => r.data);
  }
  /** Installed cards override built-ins with the same id, like books. */
  async cardsFor(ownerId: string): Promise<KnowledgeCard[]> {
    const parsed = (await this.installed(ownerId, "card"))
      .map((r) => knowledgeCardSchema.safeParse(r.definition))
      .filter((r): r is { success: true; data: KnowledgeCard } => r.success)
      .map((r) => r.data);
    const byId = new Map(parsed.map((c) => [c.id, c]));
    return [
      ...builtinCards.map((c) => byId.get(c.id) ?? c),
      ...parsed.filter((c) => !builtinCards.some((x) => x.id === c.id)),
    ];
  }
  /** One animal installed on this owner's island, for NPC persona lookup. */
  async animalFor(ownerId: string, id: string): Promise<AnimalConfig | null> {
    return (await this.animalsFor(ownerId)).find((a) => a.id === id) ?? null;
  }
  /** One book this owner can read: an install overrides a built-in of the same id. */
  async findBook(ownerId: string, bookId: string): Promise<Book | null> {
    return (await this.booksFor(ownerId)).find((b) => b.id === bookId) ?? null;
  }
  async chapterFor(ownerId: string | null, bookId: string, chapterId: string) {
    if (!ownerId) return findChapter(bookId, chapterId);
    for (const book of await this.booksFor(ownerId)) {
      if (book.id !== bookId) continue;
      const index = book.chapters.findIndex((c) => c.id === chapterId);
      const chapter = book.chapters[index];
      return chapter ? { book, chapter, index } : null;
    }
    return null;
  }
  async assetById(id: string) {
    const { rows } = await this.db.pool.query(
      "SELECT id,sha256,mime,bytes,storage_path,kind,filename FROM asset_objects WHERE id=$1",
      [id],
    );
    return (rows[0] as
      | {
          id: string;
          sha256: string;
          mime: string;
          bytes: number;
          storage_path: string;
          kind: string;
          filename: string;
        }
      | undefined) ?? null;
  }
}

function one(value: string | string[] | undefined) {
  const raw = Array.isArray(value) ? value[0] : value;
  const trimmed = raw?.trim();
  return trimmed ? trimmed : undefined;
}

@Controller("content")
export class ContentController {
  constructor(
    @Inject(ContentService) private content: ContentService,
    @Inject(AuthService) private auth: AuthService,
    @Inject(WorldsService) private worlds: WorldsService,
  ) {}
  private async owner(req: FastifyRequest, world?: string, token?: string) {
    const user = await this.auth.current(req);
    const worldId = one(world);
    return this.worlds.readableOwner(
      user.id,
      worldId ? uuid(worldId) : undefined,
      one(token),
    );
  }
  @Get("books") async books(
    @Req() req: FastifyRequest,
    @Query("world") world?: string,
    @Query("t") token?: string,
  ) {
    return { books: await this.content.booksFor(await this.owner(req, world, token)) };
  }
  @Get("animals") async animals(
    @Req() req: FastifyRequest,
    @Query("world") world?: string,
    @Query("t") token?: string,
  ) {
    return {
      animals: await this.content.animalsFor(await this.owner(req, world, token)),
    };
  }
  @Get("places") async places(
    @Req() req: FastifyRequest,
    @Query("world") world?: string,
    @Query("t") token?: string,
  ) {
    return {
      places: await this.content.placesFor(await this.owner(req, world, token)),
    };
  }
  @Get("cards") async cards(
    @Req() req: FastifyRequest,
    @Query("world") world?: string,
    @Query("t") token?: string,
  ) {
    requireFeature("cards");
    return {
      cards: await this.content.cardsFor(await this.owner(req, world, token)),
    };
  }
  @Get("asset/:assetId") async asset(
    @Param("assetId") id: string,
    @Res() reply: FastifyReply,
  ) {
    const asset = await this.content.assetById(id);
    if (!asset) throw new ApiError(404, "ASSET_NOT_FOUND", "资源不存在。");
    const path = resolve(assetStoreDir, asset.storage_path);
    // storage_path is server-generated (hash.ext), never client input.
    if (!path.startsWith(resolve(assetStoreDir)))
      throw new ApiError(404, "ASSET_NOT_FOUND", "资源不存在。");
    try {
      await stat(path);
    } catch {
      throw new ApiError(410, "ASSET_GONE", "资源文件缺失，请重新上传。");
    }
    const etag = `"${asset.sha256}"`;
    if (reply.request.headers["if-none-match"] === etag) {
      reply.status(304).header("ETag", etag);
      return reply.send("");
    }
    reply
      .header("Cache-Control", "public, max-age=31536000, immutable")
      .header("ETag", etag)
      .type(asset.mime);
    return reply.send(createReadStream(path));
  }
}
