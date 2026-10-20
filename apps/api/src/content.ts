import {
  Controller,
  Get,
  Inject,
  Injectable,
  Param,
  Res,
} from "@nestjs/common";
import type { FastifyReply } from "fastify";
import { stat, mkdir } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import {
  animalConfigSchema,
  bookSchema,
  books as builtinBooks,
  findChapter,
  placeSchema,
  type AnimalConfig,
  type Book,
  type PlaceConfig,
} from "@island/contracts";
import { Database } from "./database.js";
import { ApiError } from "./errors.js";

/** Uploaded asset files live outside the app packages: <repo>/data/assets. */
export const assetStoreDir = fileURLToPath(
  new URL("../../../data/assets/", import.meta.url),
);
export async function ensureAssetStore() {
  await mkdir(assetStoreDir, { recursive: true });
}

/** Reads the published content feed. Published versions are immutable rows
 *  in content_versions; drafts on content_items stay invisible until then. */
@Injectable()
export class ContentService {
  constructor(@Inject(Database) private db: Database) {}
  private async published(kind: "book" | "animal" | "place") {
    const { rows } = await this.db.pool.query(
      `SELECT v.item_id AS id, v.definition FROM content_versions v
       JOIN content_items i ON i.id = v.item_id
       WHERE i.kind=$1 AND i.status='published'
         AND v.version = (SELECT max(version) FROM content_versions WHERE item_id = i.id)
       ORDER BY v.published_at, v.item_id`,
      [kind],
    );
    return rows as { id: string; definition: unknown }[];
  }
  /** Published books override built-ins with the same id; new ids append. */
  async publishedBooks(): Promise<Book[]> {
    const rows = await this.published("book");
    const parsed = rows
      .map((r) => bookSchema.safeParse(r.definition))
      .filter(
        (r): r is { success: true; data: Book } => r.success,
      )
      .map((r) => r.data);
    const byId = new Map(parsed.map((b) => [b.id, b]));
    return [
      ...builtinBooks.map((b) => byId.get(b.id) ?? b),
      ...parsed.filter((b) => !builtinBooks.some((x) => x.id === b.id)),
    ];
  }
  async publishedAnimals(): Promise<AnimalConfig[]> {
    const rows = await this.published("animal");
    return rows
      .map((r) => animalConfigSchema.safeParse(r.definition))
      .filter(
        (r): r is { success: true; data: AnimalConfig } => r.success,
      )
      .map((r) => r.data);
  }
  async publishedPlaces(): Promise<PlaceConfig[]> {
    const rows = await this.published("place");
    return rows
      .map((r) => placeSchema.safeParse(r.definition))
      .filter((r): r is { success: true; data: PlaceConfig } => r.success)
      .map((r) => r.data);
  }
  /** One published animal by id, for NPC persona lookup. */
  async animalById(id: string): Promise<AnimalConfig | null> {
    return (await this.publishedAnimals()).find((a) => a.id === id) ?? null;
  }
  /** Chapter grounding for the tutor: published books first, built-in fallback. */
  /** One book by id: published overrides first, built-in fallback. */
  async findBook(bookId: string): Promise<Book | null> {
    const all = await this.publishedBooks();
    return all.find((b) => b.id === bookId) ?? null;
  }
  async getChapter(bookId: string, chapterId: string) {
    for (const book of await this.publishedBooks()) {
      if (book.id !== bookId) continue;
      const index = book.chapters.findIndex((c) => c.id === chapterId);
      const chapter = book.chapters[index];
      if (chapter) return { book, chapter, index };
      return null;
    }
    return findChapter(bookId, chapterId);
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

@Controller("content")
export class ContentController {
  constructor(@Inject(ContentService) private content: ContentService) {}
  @Get("books") async books() {
    return { books: await this.content.publishedBooks() };
  }
  @Get("animals") async animals() {
    return { animals: await this.content.publishedAnimals() };
  }
  @Get("places") async places() {
    return { places: await this.content.publishedPlaces() };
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
