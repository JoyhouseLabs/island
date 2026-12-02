/**
 * The admin console's "write some with AI": the model is asked for a batch
 * of questions of one theme's kind, the reply is read question by question,
 * and the ones that hold are added to the theme's draft. Never to the
 * island: a draft is published by a person, after looking.
 *
 * Every attempt is kept — what was asked for, what came back, what was kept
 * and why the rest was refused — so the console can show it.
 */
import { randomUUID } from "node:crypto";
import {
  Body,
  Controller,
  Get,
  Inject,
  Injectable,
  Param,
  Post,
  Req,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import {
  STUDY_MAX_QUESTIONS,
  studyBriefSchema,
  studyDraftSchema,
  type StudyDraft,
  type StudyItem,
} from "@island/contracts";
import { AdminService } from "../../content/admin.js";
import { Database } from "../../core/database.js";
import { ApiError, uuid } from "../../core/errors.js";
import { requireFeature } from "../../core/features.js";
import { LlmService, SlidingWindow } from "../../core/llm.js";
import {
  duplicateOf,
  readReply,
  studyPrompts,
  type ChatTurn,
  type ReadReply,
} from "./prompts.js";

/** Model calls per administrator per minute. */
const LIMIT = { count: 6, windowMs: 60_000 };
/** Whole-process ceiling per day, so many themes cannot add up unnoticed. */
const GLOBAL_PER_DAY = 200;
/** The model gets this long; the console should not sit on a slow one. */
const MODEL_WAIT_MS = 40_000;
/** Attempts kept per theme for the console's list. */
const KEEP = 50;

type AttemptRow = {
  id: string;
  theme_id: string;
  brief: string;
  accepted: number;
  refused: number;
  refusals: { index: number; reason: string }[];
  raw_output: string | null;
  error: string | null;
  model: string | null;
  created_at: Date;
};

const first = (value: string | string[] | undefined) =>
  (Array.isArray(value) ? value[0] : value)?.trim() || undefined;

const attemptOf = (r: AttemptRow) => ({
  id: r.id,
  themeId: r.theme_id,
  brief: r.brief,
  accepted: r.accepted,
  refused: r.refused,
  refusals: r.refusals,
  rawOutput: r.raw_output,
  error: r.error,
  model: r.model,
  createdAt: r.created_at.toISOString(),
});

@Injectable()
export class StudyGenerateService {
  private hits = new SlidingWindow();
  private day = "";
  private dayCount = 0;
  constructor(
    @Inject(Database) private db: Database,
    @Inject(AdminService) private admin: AdminService,
    @Inject(LlmService) private llm: LlmService,
  ) {}

  /** Asks the model for questions of one theme and adds the good ones to its
   *  draft. Returns what was added and what was refused, with the reasons. */
  async generate(req: FastifyRequest, id: string, body: unknown) {
    await this.allow(req);
    if (!this.llm.available)
      throw new ApiError(503, "INTELLIGENCE_NOT_CONFIGURED", "还没有配置模型，暂时不能生成题目。");
    const parsed = studyBriefSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "STUDY_BRIEF", "生成要求写得不清楚。");
    const brief = parsed.data;
    // The theme is read, and the model asked, with nothing held: a slow
    // model must not keep the theme locked while the operator wants to edit
    // it, nor tie up a connection of the pool.
    const stored = (
      await this.db.pool.query("SELECT draft FROM study_themes WHERE id=$1", [id])
    ).rows[0] as { draft: unknown } | undefined;
    if (!stored) throw new ApiError(404, "NOT_FOUND", "主题不存在。");
    const draft = studyDraftSchema.parse(stored.draft);
    if (brief.themeId !== draft.id)
      throw new ApiError(400, "ID_MISMATCH", "主题 id 与地址不一致。");
    const room = Math.max(0, STUDY_MAX_QUESTIONS - draft.questions.length);
    if (!room) throw new ApiError(409, "THEME_FULL", "这个主题的题目已经满了。");
    if (!this.spendDay())
      throw new ApiError(429, "STUDY_MODEL_BUSY", "今天生成的题目已经很多了，明天再来。");
    const count = Math.min(brief.count, room);
    const raw = await this.ask(studyPrompts(draft.kind, draft.level, brief.brief, count));
    const read: ReadReply = raw === null ? { questions: [], failure: "unparseable" } : readReply(raw);
    return this.db.transaction(async (c) => {
      // Read again under the lock: the draft may have been edited while the
      // model was thinking, and what is added must not repeat what is there now.
      const row = (
        await c.query("SELECT draft FROM study_themes WHERE id=$1 FOR UPDATE", [id])
      ).rows[0] as { draft: unknown } | undefined;
      if (!row) throw new ApiError(404, "NOT_FOUND", "主题不存在。");
      const latest = studyDraftSchema.parse(row.draft);
      const refusals: { index: number; reason: string }[] = [];
      const added: StudyItem[] = [];
      for (const [index, q] of read.questions.entries()) {
        // Judged by whether there is a question, not by whether there is a
        // reason: the reason is a string, and an empty one would read as "none".
        if (q.item === null) refusals.push({ index, reason: q.refusal });
        else if (duplicateOf(q.item, latest.questions) || duplicateOf(q.item, added))
          refusals.push({ index, reason: "duplicate" });
        else if (latest.questions.length + added.length >= STUDY_MAX_QUESTIONS)
          refusals.push({ index, reason: "theme_full" });
        else added.push(q.item);
      }
      const failure = raw === null ? "no_reply" : read.failure;
      if (failure) refusals.push({ index: -1, reason: failure });
      await c.query(
        `INSERT INTO study_generations(id,theme_id,brief,accepted,refused,refusals,raw_output,error,model)
         VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9)`,
        [
          randomUUID(),
          id,
          brief.brief,
          added.length,
          refusals.filter((f) => f.index >= 0).length,
          JSON.stringify(refusals),
          raw ? raw.slice(0, 8000) : null,
          raw === null ? "no_reply" : null,
          this.llm.model,
        ],
      );
      await c.query(
        `DELETE FROM study_generations WHERE theme_id=$1 AND id NOT IN (
           SELECT id FROM study_generations WHERE theme_id=$1
           ORDER BY created_at DESC LIMIT ${KEEP})`,
        [id],
      );
      if (added.length) {
        const next: StudyDraft = { ...latest, questions: [...latest.questions, ...added] };
        await c.query(
          "UPDATE study_themes SET draft=$2::jsonb, updated_at=now() WHERE id=$1",
          [id, JSON.stringify(next)],
        );
      }
      return {
        added,
        refusals,
        failure,
        questionsInDraft: latest.questions.length + added.length,
      };
    });
  }

  /** The theme's recent attempts, newest first. */
  async list(req: FastifyRequest, id: string) {
    await this.admin.requireAdmin(req);
    const { rows } = await this.db.pool.query(
      `SELECT id,theme_id,brief,accepted,refused,refusals,raw_output,error,model,created_at
       FROM study_generations WHERE theme_id=$1
       ORDER BY created_at DESC LIMIT ${KEEP}`,
      [id],
    );
    return { attempts: (rows as AttemptRow[]).map(attemptOf) };
  }

  /** The stored reply of one attempt, for looking at what was refused. */
  async attempt(req: FastifyRequest, id: string, attempt: string) {
    await this.admin.requireAdmin(req);
    const row = (
      await this.db.pool.query(
        "SELECT id,theme_id,brief,accepted,refused,refusals,raw_output,error,model,created_at FROM study_generations WHERE theme_id=$1 AND id=$2",
        [id, uuid(attempt)],
      )
    ).rows[0] as AttemptRow | undefined;
    if (!row) throw new ApiError(404, "NOT_FOUND", "没有这次生成记录。");
    return attemptOf(row);
  }

  /** Who may, and how often. */
  private async allow(req: FastifyRequest) {
    const user = await this.admin.requireAdmin(req);
    requireFeature("study");
    if (!this.hits.allow(`study-generate:${user.id}`, LIMIT.count, LIMIT.windowMs))
      throw new ApiError(429, "STUDY_MODEL_BUSY", "生成得太快了，稍等一下再试。");
    return user;
  }

  /** Counts one model call against the day's ceiling; false when spent. */
  private spendDay() {
    const day = new Date().toISOString().slice(0, 10);
    if (day !== this.day) {
      this.day = day;
      this.dayCount = 0;
    }
    if (this.dayCount >= GLOBAL_PER_DAY) return false;
    this.dayCount++;
    return true;
  }

  /** One completion, or null when the model fails, runs late or says nothing. */
  private async ask(messages: ChatTurn[]) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const text = await Promise.race([
        this.llm.completion({ temperature: 0.8, maxTokens: 4000, messages }),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), MODEL_WAIT_MS);
        }),
      ]);
      return text && text.trim() ? text : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}

@Controller("admin/study")
export class StudyGenerateController {
  constructor(@Inject(StudyGenerateService) private service: StudyGenerateService) {}
  @Post(":id/generate") generate(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.service.generate(req, id, body);
  }
  @Get(":id/generations") list(@Req() req: FastifyRequest, @Param("id") id: string) {
    return this.service.list(req, id);
  }
  @Get(":id/generations/:attempt") attempt(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Param("attempt") attempt: string,
  ) {
    return this.service.attempt(req, id, attempt);
  }
}
