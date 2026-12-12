import {
  Controller,
  Get,
  Header,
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
import { resolve } from "node:path";
import {
  animalConfigSchema,
  bookSchema,
  books as builtinBooks,
  builtinCards,
  knowledgeCardSchema,
  placeSchema,
  type AnimalConfig,
  type Book,
  type KnowledgeCard,
  type PlaceConfig,
} from "@island/contracts";
import { Database } from "../core/database.js";
import { AuthService } from "../auth/auth.js";
import { WorldsService } from "../worlds/worlds.js";
import { ApiError, uuid } from "../core/errors.js";
import { requireFeature } from "../core/features.js";
import { assetStoreDir } from "../core/paths.js";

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
  private async bookEditions(ownerId: string | null, bookId?: string) {
    const { rows } = await this.db.pool.query<{ definition: unknown; version: number; reader_pdf: string | null }>(
      `SELECT v.definition - 'sharedOnShelf' AS definition, v.version, rp.sha256 AS reader_pdf
       FROM content_items i
       LEFT JOIN book_reader_pdfs rp ON rp.book_id=i.id
       JOIN content_versions latest ON latest.item_id=i.id AND latest.version=i.latest_version
       LEFT JOIN island_installs n ON n.item_id=i.id AND n.user_id=$1
       JOIN content_versions v ON v.item_id=i.id AND v.version=CASE
         WHEN latest.definition->'sharedOnShelf' = 'true'::jsonb THEN latest.version
         ELSE n.version
       END
       WHERE i.kind='book' AND i.status='published' AND ($2::text IS NULL OR i.id=$2)
       ORDER BY i.id`,
      [ownerId, bookId ?? null],
    );
    return rows.flatMap(({ definition, version, reader_pdf }) => {
      const parsed = bookSchema.safeParse(definition);
      return parsed.success ? [{ book: parsed.data, version, readerPdf: reader_pdf }] : [];
    });
  }
  async guidedCatalog(ownerId: string) {
    return (await this.bookEditions(ownerId)).flatMap(({ book }) => book.passages?.length
      ? [{ id: book.id, title: book.title, author: book.author, count: book.passages.length }]
      : []);
  }
  async booksFor(ownerId: string | null): Promise<Book[]> {
    const books = (await this.bookEditions(ownerId)).map(({ book: { passages, ...book }, readerPdf }) => ({ ...book, ...(readerPdf && passages?.length ? { hasGuidedPdf: true } : {}) }));
    // The original three titles keep their order as the shared shelf grows.
    const byId = new Map(books.map(book => [book.id, book]));
    const original = builtinBooks.flatMap(({ id }) => {
      const book = byId.get(id);
      byId.delete(id);
      return book ? [book] : [];
    });
    return [...original, ...byId.values()];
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
  async bookEdition(ownerId: string | null, bookId: string) {
    return (await this.bookEditions(ownerId, bookId))[0] ?? null;
  }
  async findBook(ownerId: string | null, bookId: string): Promise<Book | null> {
    return (await this.bookEdition(ownerId, bookId))?.book ?? null;
  }
  async chapterFor(ownerId: string | null, bookId: string, chapterId: string) {
    const book = await this.findBook(ownerId, bookId);
    if (!book) return null;
    const index = book.chapters.findIndex((c) => c.id === chapterId);
    const chapter = book.chapters[index];
    return chapter ? { book, chapter, index } : null;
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
  @Header("Cache-Control", "no-store")
  @Get("books") async books(
    @Req() req: FastifyRequest,
    @Query("world") world?: string,
    @Query("t") token?: string,
  ) {
    if (one(world)) {
      return { books: await this.content.booksFor(await this.owner(req, world, token)) };
    }
    const user = await this.auth.current(req).catch((error: unknown) => {
      if (error instanceof ApiError && error.getStatus() === 401) return null;
      throw error;
    });
    return { books: await this.content.booksFor(user?.id ?? null) };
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
