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
  Res,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  books as builtinBooks,
  bookExplainSchema,
  bookNoteCreateSchema,
  bookProgressSchema,
  type BookNote,
  type BookReader,
} from "@island/contracts";
import { CONFIG, type Config } from "../core/config.js";
import { Database } from "../core/database.js";
import { AuthService } from "../auth/auth.js";
import { ApiError } from "../core/errors.js";
import { SlidingWindow } from "../core/llm.js";
import { LlmService } from "../core/llm.js";
import { ContentService } from "../content/content.js";

const NOTE_LIMIT = { count: 20, windowMs: 60_000 };
const EXPLAIN_LIMIT = { count: 8, windowMs: 60_000 };
const SPEAK_LIMIT = { count: 10, windowMs: 60_000 };

/** A gentle reading companion for children, grounded in the page text. */
function explainPrompt(bookTitle: string, page: number, text: string) {
  return [
    `你是「心灵家园」里的陪读老师，读者是小朋友。`,
    `他们正在读《${bookTitle}》，翻到了第 ${page} 页。这一页的内容是：`,
    ``,
    text,
    ``,
    `请用不超过 200 字，温柔、简单地讲讲这一页在说什么：`,
    `先概括大意，再挑一两个小朋友可能不懂的词解释一下。`,
    `如果内容是古文，先用大白话讲一遍意思。`,
    `语气亲切自然，像坐在旁边一起读书，不要列提纲，不要 markdown。`,
  ].join("\n");
}

/**
 * The shared-reading service: notes everyone can see, reading progress
 * for the 共读伙伴 strip, and an AI page explainer streamed over SSE.
 */
@Injectable()
export class ReadingService {
  private readonly limits = new SlidingWindow();

  constructor(
    @Inject(Database) private db: Database,
    @Inject(AuthService) private auth: AuthService,
    @Inject(LlmService) private llm: LlmService,
    @Inject(ContentService) private content: ContentService,
    @Inject(CONFIG) private config: Config,
  ) {}

  private async readableBook(req:FastifyRequest,bookId:string){
    let user:Awaited<ReturnType<AuthService['current']>>|null=null;
    try{user=await this.auth.current(req);}catch{}
    const book=user?await this.content.findBook(user.id,bookId):builtinBooks.find(b=>b.id===bookId);
    if(!book)throw new ApiError(403,"FORBIDDEN","这本书尚未安装或没有阅读权限。");
    const installed=user?(await this.db.pool.query('SELECT version FROM island_installs WHERE user_id=$1 AND item_id=$2',[user.id,bookId])).rows[0]:null;
    return {book,version:installed?.version??1};
  }
  /** Stable pagination keeps old notes reachable, with explicit edition labels. */
  async notes(req:FastifyRequest,bookId:string) {
    await this.readableBook(req,bookId);
    const q=req.query as Record<string,unknown>,limit=q.limit===undefined?20:Number(q.limit);
    if(!Number.isInteger(limit)||limit<1||limit>100)throw new ApiError(400,'INVALID_PAGE','每页数量无效。');
    let cursor:string[]|null=null;
    if(q.cursor){try{cursor=JSON.parse(Buffer.from(String(q.cursor),'base64url').toString());if(!Array.isArray(cursor)||cursor.length!==2||!Number.isFinite(Date.parse(cursor[0]!))||!/^[0-9a-f-]{36}$/.test(cursor[1]!))throw Error();}catch{throw new ApiError(400,'INVALID_CURSOR','分页位置无效。');}}
    // Keep PostgreSQL microseconds in the cursor; JS Date truncates them and skips nearby notes.
    const {rows}=await this.db.pool.query(`SELECT n.*,n.created_at::text AS cursor_time,u.id AS uid,u.name FROM book_notes n JOIN users u ON u.id=n.user_id WHERE n.book_id=$1 AND ($2::timestamptz IS NULL OR (n.created_at,n.id)<($2,$3::uuid)) ORDER BY n.created_at DESC,n.id DESC LIMIT $4`,[bookId,cursor?.[0]??null,cursor?.[1]??null,limit+1]);
    const items=rows.slice(0,limit);
    return {notes:items.map(r=>({id:r.id,bookId:r.book_id,page:r.page,text:r.text,createdAt:new Date(r.created_at).toISOString(),author:{id:r.uid,name:r.name},bookVersion:r.book_version,locationKind:r.location_kind})),nextCursor:rows.length>limit?Buffer.from(JSON.stringify([items.at(-1).cursor_time,items.at(-1).id])).toString('base64url'):null};
  }

  async createNote(
    req: FastifyRequest,
    bookId: string,
    body: unknown,
  ): Promise<BookNote> {
    const user = await this.auth.current(req);
    const book=await this.readableBook(req,bookId);
    const parsed = bookNoteCreateSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_NOTE", "笔记内容或页码不合适。");
    if (
      !this.limits.allow(`note:${user.id}`, NOTE_LIMIT.count, NOTE_LIMIT.windowMs)
    )
      throw new ApiError(429, "TOO_MANY_NOTES", "先读一会儿，稍后再写吧。");
    const row = (
      await this.db.pool.query(
        `INSERT INTO book_notes(id, book_id, user_id, page, text, book_version, location_kind)
         VALUES($1, $2, $3, $4, $5, $6, 'page')
         RETURNING id, book_id, page, text, created_at, book_version, location_kind`,
        [randomUUID(), bookId, user.id, parsed.data.page, parsed.data.text,book.version],
      )
    ).rows[0];
    return {
      id: row.id,
      bookId: row.book_id,
      page: row.page,
      text: row.text,
      createdAt: new Date(row.created_at).toISOString(),
      author: { id: user.id, name: user.name },
      bookVersion:row.book_version,locationKind:row.location_kind,
    };
  }

  async removeNote(req: FastifyRequest, noteId: string) {
    const user = await this.auth.current(req);
    const row = (
      await this.db.pool.query(
        "DELETE FROM book_notes WHERE id=$1 AND user_id=$2 RETURNING id",
        [noteId, user.id],
      )
    ).rows[0];
    if (!row)
      throw new ApiError(404, "NOTE_NOT_FOUND", "找不到这条笔记。");
  }

  /** Who is reading along, and how far each reader has got. */
  async readers(bookId: string): Promise<BookReader[]> {
    const { rows } = await this.db.pool.query(
      `SELECT u.name, p.page, p.updated_at
         FROM book_progress p JOIN users u ON u.id = p.user_id
        WHERE p.book_id = $1
        ORDER BY p.updated_at DESC LIMIT 20`,
      [bookId],
    );
    return rows.map((r) => ({
      name: r.name,
      page: r.page,
      updatedAt: new Date(r.updated_at).toISOString(),
    }));
  }

  async saveProgress(
    req: FastifyRequest,
    bookId: string,
    body: unknown,
  ): Promise<{ page: number }> {
    const user = await this.auth.current(req);
    const parsed = bookProgressSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_PROGRESS", "页码不合适。");
    await this.db.pool.query(
      `INSERT INTO book_progress(user_id, book_id, page, updated_at)
       VALUES($1, $2, $3, now())
       ON CONFLICT (user_id, book_id)
       DO UPDATE SET page = GREATEST(book_progress.page, excluded.page),
                     updated_at = now()`,
      [user.id, bookId, parsed.data.page],
    );
    return { page: parsed.data.page };
  }

  /** Reads one page aloud: synthesize via the provider TTS endpoint and
   *  stream the audio bytes back (same shape as the tutor's speech). */
  async speak(
    req: FastifyRequest,
    reply: FastifyReply,
    bookId: string,
    body: unknown,
  ): Promise<void> {
    const user = await this.auth.current(req);
    const parsed = bookExplainSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_SPEAK", "这一页的内容没法朗读。");
    const book = await this.content.findBook(user.id, bookId);
    if (!book) throw new ApiError(404, "BOOK_NOT_FOUND", "找不到这本书。");
    const llm = this.config.llm;
    if (!llm)
      throw new ApiError(
        503,
        "TUTOR_NOT_CONFIGURED",
        "朗读声暂时不在。（服务端未配置语音服务）",
      );
    if (!this.limits.allow(`speak:${user.id}`, SPEAK_LIMIT.count, SPEAK_LIMIT.windowMs))
      throw new ApiError(429, "TUTOR_BUSY", "让嗓子歇一下，稍后再读。");
    let upstream: Response;
    try {
      upstream = await fetch(`${llm.ttsBaseUrl ?? llm.baseUrl}/audio/speech`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${llm.ttsApiKey ?? llm.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: llm.ttsModel,
          input: parsed.data.text.slice(0, 600),
          // MiniMax speech-* models reject response_format (hex/url only)
          // and answer mp3; OpenAI-shaped models happily give us wav.
          ...(llm.ttsModel.startsWith("speech-")
            ? {}
            : { response_format: "wav" }),
          ...(llm.ttsVoice ? { voice: llm.ttsVoice } : {}),
        }),
      });
    } catch {
      throw new ApiError(502, "TTS_UPSTREAM", "朗读声一时没有出来，稍后再试。");
    }
    if (!upstream.ok)
      throw new ApiError(502, "TTS_UPSTREAM", "朗读声一时没有出来，稍后再试。");
    const bytes = Buffer.from(await upstream.arrayBuffer());
    if (!bytes.length)
      throw new ApiError(502, "TTS_UPSTREAM", "朗读声一时没有出来，稍后再试。");
    reply
      .header("Cache-Control", "no-store")
      .header("Content-Length", String(bytes.length))
      .type(upstream.headers.get("content-type") ?? "audio/wav");
    reply.send(bytes);
  }

  /** Streams the AI explanation of one page over SSE. */
  async explain(
    req: FastifyRequest,
    reply: FastifyReply,
    bookId: string,
    body: unknown,
  ): Promise<void> {
    const user = await this.auth.current(req);
    const parsed = bookExplainSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_EXPLAIN", "这一页的内容没法讲解。");
    const book = await this.content.findBook(user.id, bookId);
    if (!book) throw new ApiError(404, "BOOK_NOT_FOUND", "找不到这本书。");
    if (!this.config.llm)
      throw new ApiError(
        503,
        "TUTOR_NOT_CONFIGURED",
        "陪读老师暂时不在。（服务端未配置 LLM_API_KEY）",
      );
    if (
      !this.limits.allow(
        `explain:${user.id}`,
        EXPLAIN_LIMIT.count,
        EXPLAIN_LIMIT.windowMs,
      )
    )
      throw new ApiError(429, "TUTOR_BUSY", "小歇一下，稍后再问问老师吧。");
    await this.llm.streamChat(req, reply, {
      temperature: 0.6,
      maxTokens: 400,
      messages: [
        {
          role: "system",
          content: explainPrompt(book.title, parsed.data.page, parsed.data.text),
        },
        ...(parsed.data.question
          ? [{ role: "user" as const, content: parsed.data.question }]
          : []),
      ],
    });
  }
}

@Controller("books")
export class ReadingController {
  constructor(@Inject(ReadingService) private reading: ReadingService) {}

  @Get(":bookId/notes")
  async notes(@Param("bookId") bookId: string,@Req()req:FastifyRequest) {
    return this.reading.notes(req,bookId);
  }
  @Post(":bookId/notes")
  async createNote(
    @Req() req: FastifyRequest,
    @Param("bookId") bookId: string,
    @Body() body: unknown,
  ) {
    return this.reading.createNote(req, bookId, body);
  }
  @Delete("notes/:noteId")
  async removeNote(@Req() req: FastifyRequest, @Param("noteId") noteId: string) {
    await this.reading.removeNote(req, noteId);
    return { ok: true };
  }
  @Get(":bookId/readers")
  async readers(@Param("bookId") bookId: string) {
    return { readers: await this.reading.readers(bookId) };
  }
  @Put(":bookId/progress")
  async progress(
    @Req() req: FastifyRequest,
    @Param("bookId") bookId: string,
    @Body() body: unknown,
  ) {
    return this.reading.saveProgress(req, bookId, body);
  }
  @Post(":bookId/speak")
  async speak(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Param("bookId") bookId: string,
    @Body() body: unknown,
  ) {
    await this.reading.speak(req, reply, bookId, body);
  }
  @Post(":bookId/explain")
  async explain(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Param("bookId") bookId: string,
    @Body() body: unknown,
  ) {
    await this.reading.explain(req, reply, bookId, body);
  }
}
