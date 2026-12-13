import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  Put,
  Req,
  Res,
} from "@nestjs/common";
import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { CompanionFocus } from "@island/contracts";
import { AuthService, sessionToken } from "../auth/auth.js";
import { ContentService } from "../content/content.js";
import { Database } from "../core/database.js";
import { ApiError, uuid } from "../core/errors.js";
import { SlidingWindow } from "../core/llm.js";
import { recordSeen } from "../content/journal.js";

import { observation, registeredCard, resolveScreen } from "./companion.js";
import { GuidedVoice } from "./guided-voice.js";

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const invalid = () =>
  new ApiError(400, "INVALID_READING", "请检查精读内容和段落。");
const changed = () =>
  new ApiError(
    409,
    "READING_CHANGED",
    "另一端已更新阅读位置或书稿，请刷新后继续。",
  );
const unpaired = () =>
  new ApiError(401, "DEVICE_EXPIRED", "配对已过期，请重新连接。");

@Controller("guided")
export class GuidedReadingController {
  private limits = new SlidingWindow();
  constructor(
    @Inject(Database) private db: Database,
    @Inject(AuthService) private auth: AuthService,
    @Inject(ContentService) private content: ContentService,
    @Inject(GuidedVoice) private voice: GuidedVoice,
  ) {}

  private limit(key: string, count: number) {
    if (!this.limits.allow(key, count, 60_000))
      throw new ApiError(429, "READING_BUSY", "操作较快，请稍后重试。");
  }
  private async owner(req: FastifyRequest) {
    const user = await this.auth.current(req);
    if (user.provider === "guest")
      throw new ApiError(403, "ACCOUNT_REQUIRED", "请用正式账号连接眼镜。");
    return user.id;
  }
  @Get("books")
  async catalog(@Req() req: FastifyRequest) {
    return { books: await this.content.guidedCatalog(await this.owner(req)) };
  }

  private async edition(userId: string, bookId: string) {
    const edition = await this.content.bookEdition(userId, bookId);
    if (!edition?.book.passages?.length)
      throw new ApiError(404, "NO_GUIDE", "这本书的精读内容暂未发布。");
    return {
      readerPdf: edition.readerPdf,
      title: edition.book.title,
      version: edition.version,
      passages: edition.book.passages,
    };
  }
  @Get("books/:bookId/pdf")
  async readerPdf(@Req() req: FastifyRequest, @Param("bookId") bookId: string, @Res() reply: FastifyReply) {
    const edition = await this.edition(await this.owner(req), bookId);
    if (edition.readerPdf) {
      const { rows } = await this.db.pool.query(
        "SELECT pdf FROM book_reader_pdfs WHERE book_id=$1 AND sha256=$2",
        [bookId, edition.readerPdf],
      );
      if (rows[0]) return reply.header("Cache-Control", "private, no-store").type("application/pdf").send(rows[0].pdf);
    }
    throw new ApiError(404, "NO_READER_PDF", "此书还没有可读的原书 PDF。");
  }

  // A pending device has a short-lived code plus a separate high-entropy bearer.
  // Once linked it can read and annotate only the selected book, for this login session.
  @Post("devices")
  async begin(@Req() req: FastifyRequest) {
    this.limit("begin:" + req.ip, 12);
    await this.db.pool.query(
      "DELETE FROM guided_devices WHERE expires_at<=now()",
    );
    const token = randomBytes(32).toString("base64url");
    for (let attempt = 0; attempt < 3; attempt++) {
      const code = String(randomInt(10000000, 100000000));
      const result = await this.db.pool.query(
        `INSERT INTO guided_devices(token_hash,code_hash,expires_at)
        VALUES($1,$2,now()+interval '5 minutes') ON CONFLICT DO NOTHING`,
        [hash(token), hash(code)],
      );
      if (result.rowCount) return { code, token };
    }
    throw new ApiError(503, "RETRY_PAIR", "请再取一次配对码。");
  }

  @Post("books/:bookId/pair")
  async pair(
    @Req() req: FastifyRequest,
    @Param("bookId") bookId: string,
    @Body() body: { code?: unknown },
  ) {
    const userId = await this.owner(req);
    this.limit("pair:" + userId, 8);
    await this.edition(userId, bookId);
    if (typeof body?.code !== "string" || !/^\d{8}$/.test(body.code))
      throw invalid();
    const result = await this.db.pool.query(
      `UPDATE guided_devices SET code_hash=NULL, book_id=$1,
      session_hash=$2, expires_at=now()+interval '8 hours'
      WHERE code_hash=$3 AND expires_at>now() AND session_hash IS NULL`,
      [bookId, hash(sessionToken(req)!), hash(body.code)],
    );
    if (!result.rowCount)
      throw new ApiError(404, "CODE_EXPIRED", "配对码无效或已过期。");
    return { ok: true };
  }
  @Delete("books/:bookId/devices")
  async revoke(@Req() req: FastifyRequest, @Param("bookId") bookId: string) {
    const userId = await this.owner(req);
    const session = hash(sessionToken(req)!);
    await this.db.pool.query(
      "DELETE FROM guided_devices WHERE session_hash=$1 AND book_id=$2",
      [session, bookId],
    );
    await this.voice.stop(userId, bookId, session);
    return { ok: true };
  }

  private async device(req: FastifyRequest) {
    const match = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization ?? "");
    if (!match) throw unpaired();
    const r = await this.db.pool.query(
      `SELECT s.user_id, d.book_id, d.session_hash, d.token_hash,
      CASE WHEN excerpt_until>now() THEN excerpt END AS excerpt, excerpt_version, excerpt_passage, excerpt_page
      FROM guided_devices d LEFT JOIN sessions s ON d.session_hash=s.token_hash AND s.expires_at>now()
      WHERE d.token_hash=$1 AND d.expires_at>now()`,
      [hash(match[1]!)],
    );
    if (!r.rows.length || (r.rows[0].session_hash && !r.rows[0].user_id))
      throw unpaired();
    return r.rows[0];
  }
  private async user(req: FastifyRequest, bookId: string) {
    if (!req.headers.authorization) return this.owner(req);
    const device = await this.device(req);
    if (!device.user_id || device.book_id !== bookId) throw unpaired();
    return device.user_id as string;
  }
  private async focus(session: string, book: string): Promise<CompanionFocus> {
    const { rows } = await this.db.pool.query(
      "SELECT card_code, revision FROM companion_focus WHERE session_hash=$1 AND book_id=$2", [session, book]);
    return { card: registeredCard(rows[0]?.card_code), revision: Number(rows[0]?.revision ?? 0) };
  }

  @Put("books/:bookId/focus")
  async chooseFocus(@Req() req: FastifyRequest, @Param("bookId") book: string,
    @Body() body: { card: string | null; revision: number }) {
    const user = await this.owner(req);
    await this.edition(user, book);
    if (!Number.isSafeInteger(body?.revision) || body.revision < 0) throw invalid();
    if (body.card !== null && !registeredCard(body.card))
      throw new ApiError(404, "UNKNOWN_CARD", "未找到此卡，请核对卡面编号。");
    const session = hash(sessionToken(req)!);
    await this.db.transaction(async client => {
      await client.query("SELECT token_hash FROM sessions WHERE token_hash=$1 FOR UPDATE", [session]);
      const voice = await client.query(
        "SELECT 1 FROM guided_voice_sessions WHERE session_hash=$1 AND book_id=$2 AND status<>'ended' AND expires_at>now()",
        [session, book]);
      if (voice.rowCount) throw new ApiError(409, "VOICE_BUSY", "请先结束当前对话，再切换资料。");
      const result = body.revision === 0
        ? await client.query("INSERT INTO companion_focus(session_hash,book_id,card_code,revision) VALUES($1,$2,$3,1) ON CONFLICT DO NOTHING",
            [session, book, body.card])
        : await client.query("UPDATE companion_focus SET card_code=$3,revision=revision+1 WHERE session_hash=$1 AND book_id=$2 AND revision=$4",
            [session, book, body.card, body.revision]);
      if (!result.rowCount) throw changed();
    });
    return {ok:true};
  }

  @Get("device")
  async glasses(@Req() req: FastifyRequest) {
    const device = await this.device(req);
    if (!device.user_id) return { paired: false };
    const current = await this.current(device.user_id, device.book_id);
    const excerpt =
      current.version === device.excerpt_version &&
      current.passageId === device.excerpt_passage && current.pdfPage === device.excerpt_page
        ? device.excerpt
        : null;
    const index = current.passages.findIndex((p) => p.id === current.passageId);
    const original = current.passages[index]!;
    const page = current.pdfPage ?? original.page;
    const card = await this.pageCard(current.readerPdf, page);
    const passage = {
      ...original,
      page,
      ...(current.unguided ? { title: "阅读原书", guide: "本页暂无导读。", question: "", text: "" } : {}),
      ...(card?.explanation ? { title: current.title, guide: card.explanation, question: card.question ?? "", text: "" } : {}),
    };
    const focus = await this.focus(device.session_hash, device.book_id);
    return {
      focus,
      observation: observation(focus.card, {kind:"book", objectId:[device.book_id,current.version,page].join("/"),
        source:"原书第 " + page + " 页", title:passage.title, guide:passage.guide, question:passage.question ?? ""}),
      pageCount: card?.page_count ?? null,
      pagePrepared: !!card?.explanation,
      voice: await this.voice.state({
        user: device.user_id,
        session: device.session_hash,
        book: device.book_id,
      }, { id: req.headers["x-island-voice"], device: device.token_hash }),
      paired: true,
      noteId: randomUUID(),
      bookId: device.book_id,
      version: current.version,
      revision: current.revision,
      // The installed glasses display passage.page in their HUD.
      passage,
      index,
      count: current.passages.length,
      previous: current.passages[index - 1]?.id,
      next: current.passages[index + 1]?.id,
      excerpt: current.unguided ? null : excerpt,
    };
  }
  private async pageCard(sha: string | null | undefined, page: number, includeText = false) {
    if (!sha) return null;
    const result = await this.db.pool.query(
      "SELECT page_count,explanation,question,CASE WHEN $3 THEN left(body,4000) END AS text FROM guided_pdf_pages WHERE pdf_sha=$1 AND page=$2",
      [sha,page,includeText]);
    return result.rows[0];
  }
  private async current(userId: string, bookId: string) {
    const edition = await this.edition(userId, bookId);
    const { rows } = await this.db.pool.query(
      "SELECT passage_id,revision,pdf_page,page_version FROM guided_positions WHERE user_id=$1 AND book_id=$2",
      [userId, bookId],
    );
    const current =
      edition.passages.find((p) => p.id === rows[0]?.passage_id) ??
      edition.passages[0]!;
    const pdfPage: number | null = rows[0]?.page_version === edition.version ? rows[0].pdf_page : null;
    return {
      ...edition,
      pdfPage,
      unguided: pdfPage !== null && (pdfPage < current.page || pdfPage > (current.endPage ?? current.page)),
      passageId: current.id,
      revision: rows[0]?.revision ?? 0,
    };
  }
  @Get("books/:bookId")
  async state(@Req() req: FastifyRequest, @Param("bookId") bookId: string) {
    const user = await this.owner(req);
    const session = hash(sessionToken(req)!);
    const [current, notes, devices, voice, dictations] = await Promise.all([
      this.current(user, bookId),
      this.db.pool.query(
        "SELECT id,passage_id,version,title,body FROM guided_notes WHERE user_id=$1 AND book_id=$2 ORDER BY created_at DESC",
        [user, bookId],
      ),
      this.db.pool.query(
        "SELECT count(*)::int AS count FROM guided_devices WHERE session_hash=$1 AND book_id=$2 AND expires_at>now()",
        [session, bookId],
      ),
      this.voice.state({ user, session, book: bookId }),
      this.db.pool.query(
        `SELECT t.id,t.version,t.passage_id AS "passageId",t.body AS text FROM guided_dictations t
         JOIN guided_devices d ON t.device_hash=d.token_hash
         WHERE d.session_hash=$1 AND d.book_id=$2 AND d.expires_at>now() AND t.expires_at>now()
         ORDER BY t.expires_at,t.id`, [session, bookId],
      ),
    ]);
    return {
      ...current,
      focus: await this.focus(session, bookId),
      notes: notes.rows,
      dictations: dictations.rows,
      pairedDevices: devices.rows[0].count,
      voice,
    };
  }

  private async target(
    user: string,
    book: string,
    body: { version?: unknown; passageId?: unknown },
  ) {
    const edition = await this.edition(user, book);
    if (edition.version !== body?.version) throw changed();
    const passage = edition.passages.find((p) => p.id === body.passageId);
    if (!passage) throw invalid();
    return passage;
  }

  @Put("books/:bookId/position")
  async position(
    @Req() req: FastifyRequest,
    @Param("bookId") bookId: string,
    @Body() body: { version: number; passageId?: string; revision: number; page?: number },
  ) {
    const user = await this.user(req, bookId);
    const current = await this.current(user, bookId);
    if (body?.version !== current.version || body.revision !== current.revision) throw changed();
    const page = body.page;
    if (page !== undefined && (!current.readerPdf || !Number.isSafeInteger(page) || page <= 0 || page > 20000))
      throw invalid();
    if (page !== undefined) {
      const first = await this.pageCard(current.readerPdf, 1);
      if (first && page > first.page_count) throw invalid();
    }
    const passage = page === undefined
      ? current.passages.find(p => p.id === body.passageId)
      : current.passages.find(p => p.page <= page && page <= (p.endPage ?? p.page));
    if (!passage && page === undefined) throw invalid();
    const nextId = passage?.id ?? current.passageId;
    const nextPage = current.readerPdf ? page ?? passage!.page : null;
    const { revision, deeds } = await this.db.transaction(async (c) => {
      const result = await c.query(body.revision === 0
        ? `INSERT INTO guided_positions (user_id, book_id, passage_id, pdf_page, page_version, revision)
           VALUES ($1,$2,$3,$4,$5,1) ON CONFLICT DO NOTHING RETURNING revision`
        : `UPDATE guided_positions SET passage_id=$3,pdf_page=$4,page_version=$5,revision=revision+1
           WHERE user_id=$1 AND book_id=$2 AND revision=$6 RETURNING revision`,
        [user, bookId, nextId, nextPage, current.version, ...(body.revision ? [body.revision] : [])]);
      if (!result.rowCount) throw changed();
      // Read as far as the guide goes: a book finished is a deed the server
      // has seen itself, written here, with the move that finished it.
      const deeds = passage && passage.id === current.passages[current.passages.length - 1]!.id
        ? await recordSeen(c, user, { type: "book.finished", detail: bookId })
        : [];
      return { revision: result.rows[0].revision, deeds };
    });
    if (page === undefined || nextId !== current.passageId || current.unguided !== !passage)
      await this.voice.stop(user, bookId);
    else if (nextPage !== current.pdfPage)
      await this.voice.stop(user, bookId, undefined, undefined, revision);
    // What reaching here earned, for the browser to say aloud; absent when nothing did.
    return { revision, ...(deeds.length ? { deeds } : {}) };
  }

  @Put("books/:bookId/dictations/:id")
  async sendDictation(@Req() req: FastifyRequest, @Param("bookId") book: string,
    @Param("id") id: string, @Body() body: {version: number; passageId: string; text: string}) {
    const device = await this.device(req);
    if (!device.user_id || device.book_id !== book) throw unpaired();
    await this.target(device.user_id, book, body);
    if (typeof body.text !== "string" || !body.text.trim() || body.text.length > 1000) throw invalid();
    await this.db.pool.query("DELETE FROM guided_dictations WHERE expires_at<=now()");
    const result = await this.db.pool.query(
      `INSERT INTO guided_dictations(device_hash,id,version,passage_id,body)
       SELECT token_hash,$2,$3,$4,$5 FROM guided_devices WHERE token_hash=$1 AND expires_at>now()
       ON CONFLICT(device_hash,id) DO UPDATE SET id=EXCLUDED.id
       WHERE (guided_dictations.version,guided_dictations.passage_id,guided_dictations.body)=
             (EXCLUDED.version,EXCLUDED.passage_id,EXCLUDED.body)`,
      [device.token_hash, uuid(id), body.version, body.passageId, body.text.trim()],
    );
    if (!result.rowCount) throw changed();
    return { ok: true };
  }

  @Delete("books/:bookId/dictations/:id")
  async clearDictation(@Req() req: FastifyRequest, @Param("bookId") book: string, @Param("id") id: string) {
    await this.owner(req);
    await this.db.pool.query(
      `DELETE FROM guided_dictations t USING guided_devices d WHERE t.device_hash=d.token_hash
       AND d.session_hash=$1 AND d.book_id=$2 AND t.id=$3`, [hash(sessionToken(req)!), book, uuid(id)],
    );
    return { ok: true };
  }

  @Post("books/:bookId/notes")
  async note(
    @Req() req: FastifyRequest,
    @Param("bookId") bookId: string,
    @Body()
    body: { id: string; version: number; passageId: string; text: string },
  ) {
    const user = await this.user(req, bookId);
    const p = await this.target(user, bookId, body);
    if (
      typeof body.id !== "string" ||
      typeof body.text !== "string" ||
      !body.text.trim() ||
      body.text.length > 1000
    )
      throw invalid();
    this.limit("note:" + user, 30);
    const values = [
      user,
      uuid(body.id),
      bookId,
      body.version,
      p.id,
      p.title,
      body.text.trim(),
    ];
    const result = await this.db.pool.query(
      `INSERT INTO guided_notes(user_id,id,book_id,version,passage_id,title,body)
      VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(user_id,id) DO UPDATE SET id=EXCLUDED.id
      WHERE (guided_notes.book_id,guided_notes.version,guided_notes.passage_id,guided_notes.body)=
        (EXCLUDED.book_id,EXCLUDED.version,EXCLUDED.passage_id,EXCLUDED.body)`,
      values,
    );
    if (!result.rowCount) throw changed();
    return { ok: true };
  }

  private async voiceScope(req: FastifyRequest, book: string) {
    if (!req.headers.authorization)
      return {
        user: await this.owner(req),
        session: hash(sessionToken(req)!),
        book,
      };
    const d = await this.device(req);
    if (!d.user_id || d.book_id !== book) throw unpaired();
    return {
      user: d.user_id as string,
      session: d.session_hash as string,
      book,
    };
  }
  private async voiceContext(
    user: string,
    book: string,
    t: { version: number; passageId: string; revision?: number; screen?: unknown },
    device?: { excerpt?: string; excerpt_version?: number; excerpt_passage?: string; excerpt_page?: number | null },
    focus?: CompanionFocus,
  ) {
    const now = await this.current(user, book);
    if (!t || (device && now.revision !== t.revision) || now.version !== t.version || now.passageId !== t.passageId)
      throw changed();
    if (focus?.card) {
      const c = focus.card;
      return {book: "实体观察卡", title: c.title, source: c.source, guide: c.guide,
        question: c.question, pageText: c.evidence, screen: resolveScreen(t.screen, c.guide, c.question)};
    }
    const p = now.passages.find((p) => p.id === t.passageId)!;
    const page = now.pdfPage ?? p.page;
    const card = await this.pageCard(now.readerPdf, page, true);
    if (now.unguided && !card?.text) throw changed();
    const usePassage = !now.unguided && page === p.page && !card?.text;
    const selection = device && device.excerpt_version === now.version && device.excerpt_passage === p.id &&
      device.excerpt_page === now.pdfPage ? device.excerpt : undefined;
    return {
      screen: resolveScreen(t.screen, card?.explanation || (now.unguided ? "本页暂无导读。" : p.guide),
        card?.question ?? (now.unguided ? "" : p.question)),
      book: now.title,
      title: usePassage ? p.title : now.title,
      source: now.readerPdf ? "原书 PDF 第 " + page + " 页" : p.source,
      pageText: card?.text || (usePassage ? p.text : undefined),
      readerSelection: selection || undefined,
      guide: card?.explanation || (usePassage ? p.guide : ""),
      question: card?.question || (usePassage ? p.question : ""),
    };
  }
  @Get("books/:bookId/voice")
  async voiceStatus(@Req() req: FastifyRequest, @Param("bookId") book: string) {
    const s = await this.voiceScope(req, book);
    const v = await this.voice.state(s, req.headers.authorization ? undefined : {
      id: req.headers["x-island-voice"], device: null,
    });
    if (v.id && v.status !== "closing") {
      try {
        await this.voiceContext(s.user, book, {
          version: v.version,
          passageId: v.passageId,
        }, undefined, await this.focus(s.session, book));
      } catch (e) {
        await this.voice.stop(s.user, book, s.session, v.id);
        throw e;
      }
    }
    return v;
  }
  @Post("books/:bookId/voice/request")
  async requestVoice(
    @Req() req: FastifyRequest,
    @Param("bookId") book: string,
    @Body() t: { version: number; passageId: string },
  ) {
    const s = await this.voiceScope(req, book);
    const focus = await this.focus(s.session, book);
    await this.voiceContext(s.user, book, t, undefined, focus);
    return this.voice.request(s, t, undefined, focus.revision);
  }
  private async glassesVoice(req: FastifyRequest, book: string, t: { version: number; passageId: string; revision: number; focusRevision?: number; screen?: unknown }) {
    const device = await this.device(req);
    if (!device.user_id || device.book_id !== book) throw unpaired();
    if (!Number.isSafeInteger(t?.revision) || t.revision < 0) throw invalid();
    const focus = await this.focus(device.session_hash, book);
    if ((t.focusRevision ?? (focus.card ? -1 : focus.revision)) !== focus.revision) throw changed();
    const ctx = await this.voiceContext(device.user_id, book, t, device, focus);
    return {
      scope: { user: device.user_id as string, session: device.session_hash as string, book },
      binding: { device: device.token_hash as string, revision: t.revision, focusRevision: focus.revision }, ctx,
    };
  }
  @Post("books/:bookId/voice/glasses")
  async reserveGlassesVoice(@Req() req: FastifyRequest, @Param("bookId") book: string,
    @Body() t: { version: number; passageId: string; revision: number }, @Res({ passthrough: true }) reply: FastifyReply) {
    const { scope, binding } = await this.glassesVoice(req, book, t);
    reply.header("Cache-Control", "no-store");
    return this.voice.request(scope, t, binding);
  }
  @Post("books/:bookId/voice/:id/glasses-start")
  async startGlassesVoice(@Req() req: FastifyRequest, @Param("bookId") book: string, @Param("id") id: string,
    @Body() t: { version: number; passageId: string; revision: number }) {
    const { scope, binding, ctx } = await this.glassesVoice(req, book, t);
    return this.voice.start(scope, t, uuid(id), ctx, binding);
  }
  @Post("books/:bookId/voice/:id/start")
  async startVoice(
    @Req() req: FastifyRequest,
    @Param("bookId") book: string,
    @Param("id") id: string,
    @Body() t: { version: number; passageId: string },
  ) {
    const user = await this.owner(req);
    const session = hash(sessionToken(req)!);
    const focus = await this.focus(session, book);
    const ctx = await this.voiceContext(user, book, t, undefined, focus);
    return this.voice.start(
      { user, session: hash(sessionToken(req)!), book },
      t,
      uuid(id),
      ctx, undefined, focus.revision,
    );
  }
  @Delete("books/:bookId/voice/:id")
  async stopVoice(
    @Req() req: FastifyRequest,
    @Param("bookId") book: string,
    @Param("id") id: string,
  ) {
    const s = await this.voiceScope(req, book);
    return this.voice.stop(s.user, book, s.session, uuid(id));
  }

  @Put("books/:bookId/excerpt")
  async excerpt(
    @Req() req: FastifyRequest,
    @Param("bookId") bookId: string,
    @Body() body: { version: number; passageId: string; text: string },
  ) {
    const user = await this.owner(req);
    const current = await this.current(user, bookId);
    if (current.version !== body?.version || current.passageId !== body.passageId || current.unguided) throw changed();
    if (
      typeof body.text !== "string" ||
      !body.text.trim() ||
      body.text.length > 600
    )
      throw invalid();
    const result = await this.db.pool.query(
      `UPDATE guided_devices SET excerpt=$1,excerpt_version=$2,excerpt_passage=$3,excerpt_page=$6,
      excerpt_until=now()+interval '10 minutes' WHERE session_hash=$4 AND book_id=$5 AND expires_at>now()`,
      [
        body.text.trim(),
        body.version,
        body.passageId,
        hash(sessionToken(req)!),
        bookId,
        current.pdfPage,
      ],
    );
    if (!result.rowCount) throw unpaired();
    return { ok: true };
  }
}
