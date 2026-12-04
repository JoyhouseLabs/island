/**
 * The admin console's side of study: themes of questions, and publishing
 * them for the island. A theme is edited as a draft and published as a
 * numbered, unchanging version; the island reads published versions only.
 *
 * What may be saved as a draft is broad — a draft is the operator's
 * workspace, and a question with a fault in it is how one gets fixed. What
 * may be published is narrow: every question is checked by the shared rules
 * first, and a theme with one bad question in it does not publish.
 */
import {
  Body,
  Controller,
  Get,
  Inject,
  Injectable,
  Param,
  Post,
  Put,
  Req,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import {
  STUDY_MAX_QUESTIONS,
  studyDraftSchema,
  type StudyDraft,
  type StudyItem,
} from "@island/contracts";
import { AdminService } from "../../content/admin.js";
import { Database } from "../../core/database.js";
import { ApiError } from "../../core/errors.js";
import { requireFeature } from "../../core/features.js";
import { SlidingWindow } from "../../core/llm.js";
import { studyRefusal } from "./rules.js";

const itemIdPattern = /^[a-z0-9-]{2,40}$/;

type ThemeRow = {
  id: string;
  status: "draft" | "published" | "retired";
  latest_version: number;
  draft: unknown;
  updated_at: Date;
};

/** Why one question may not be published, in order; empty when it may. */
export function studyItemIssues(item: StudyItem): string[] {
  const refusal = studyRefusal(item);
  return refusal ? [refusal] : [];
}

/** The questions of a draft that would stop it publishing. */
export function draftFaults(draft: StudyDraft): Array<{ index: number; reasons: string[] }> {
  return draft.questions
    .map((item, index) => ({ index, reasons: studyItemIssues(item) }))
    .filter((f) => f.reasons.length > 0);
}

const themeId = (value: string) => {
  if (!itemIdPattern.test(value)) throw new ApiError(400, "INVALID_ITEM", "主题编号无效。");
  return value;
};

@Injectable()
export class StudyAdminService {
  private hits = new SlidingWindow();
  constructor(
    @Inject(Database) private db: Database,
    @Inject(AdminService) private admin: AdminService,
  ) {}

  /** Every theme with its draft, and how many versions it has. */
  async list(req: FastifyRequest) {
    await this.admin.requireEditor(req);
    const { rows } = await this.db.pool.query(
      `SELECT t.id, t.status, t.latest_version, t.updated_at, t.draft,
              (SELECT count(*)::int FROM study_versions v WHERE v.theme_id=t.id) AS versions
       FROM study_themes t ORDER BY t.updated_at DESC`,
    );
    return {
      themes: (rows as (ThemeRow & { versions: number })[]).map((r) => ({
        id: r.id,
        status: r.status,
        latestVersion: r.latest_version,
        versions: r.versions,
        updatedAt: r.updated_at.toISOString(),
        draft: r.draft,
        // What stands between this draft and publishing it, as it is now.
        faults: faultsOf(r.draft),
      })),
    };
  }

  /** Saves the draft. A draft may hold questions that are not ready. */
  async save(req: FastifyRequest, id: string, body: unknown) {
    await this.allow(req, true);
    themeId(id);
    const parsed = studyDraftSchema.safeParse(
      typeof body === "object" && body !== null && "draft" in body
        ? (body as { draft: unknown }).draft
        : null,
    );
    if (!parsed.success)
      throw new ApiError(
        400,
        "INVALID_DRAFT",
        `题库草稿校验未通过：${parsed.error.issues[0]?.message ?? "格式错误"}`,
      );
    if (parsed.data.id !== id)
      throw new ApiError(400, "ID_MISMATCH", "主题 id 与地址不一致。");
    const { rowCount } = await this.db.pool.query(
      `INSERT INTO study_themes(id,status,latest_version,draft,updated_at)
       VALUES($1,'draft',0,$2::jsonb,now())
       ON CONFLICT (id) DO UPDATE SET draft=EXCLUDED.draft, updated_at=now()`,
      [id, JSON.stringify(parsed.data)],
    );
    if (!rowCount) throw new ApiError(500, "STUDY_NOT_STORED", "草稿没有保存上。");
    return { ok: true, faults: draftFaults(parsed.data) };
  }

  /** Freezes the draft as a new version and makes it the one the island
   *  asks from. A theme with one bad question in it does not publish: the
   *  child would be asked it. */
  async publish(req: FastifyRequest, id: string) {
    await this.admin.requireAdmin(req);
    await this.allow(req);
    themeId(id);
    return this.db.transaction(async (c) => {
      const row = (
        await c.query("SELECT draft, latest_version FROM study_themes WHERE id=$1 FOR UPDATE", [
          id,
        ])
      ).rows[0] as Pick<ThemeRow, "draft" | "latest_version"> | undefined;
      if (!row) throw new ApiError(404, "NOT_FOUND", "主题不存在。");
      const parsed = studyDraftSchema.safeParse(row.draft);
      if (!parsed.success)
        throw new ApiError(400, "INVALID_DRAFT", "草稿校验未通过，先把它改好。");
      if (!parsed.data.questions.length)
        throw new ApiError(
          400,
          "EMPTY_THEME",
          "这个主题还没有题目，发布不了。先用 AI 写一批，或等题目加进来。",
        );
      const faults = draftFaults(parsed.data);
      if (faults.length)
        throw new ApiError(
          422,
          "QUESTIONS_NOT_READY",
          `有 ${faults.length} 道题还不能发布（第 ${faults[0]!.index + 1} 题：${faults[0]!.reasons[0]}）。`,
        );
      const version = row.latest_version + 1;
      await c.query(
        "UPDATE study_themes SET latest_version=$2, status='published', updated_at=now() WHERE id=$1",
        [id, version],
      );
      await c.query(
        "INSERT INTO study_versions(theme_id,version,definition) VALUES($1,$2,$3::jsonb)",
        [id, version, JSON.stringify(parsed.data)],
      );
      return { ok: true, version };
    });
  }

  /** Takes the theme off the island. Its questions are not asked again; its
   *  draft and its versions are kept, and publishing brings it back. */
  async retire(req: FastifyRequest, id: string) {
    await this.admin.requireAdmin(req);
    await this.allow(req);
    themeId(id);
    const { rowCount } = await this.db.pool.query(
      "UPDATE study_themes SET status='retired', updated_at=now() WHERE id=$1 AND status<>'retired'",
      [id],
    );
    if (!rowCount)
      throw new ApiError(404, "NOT_FOUND", "主题不存在，或已经停用。");
    return { ok: true };
  }

  /** One stored version of a theme, for looking back at what was asked. */
  async version(req: FastifyRequest, id: string, version: string) {
    await this.admin.requireEditor(req);
    const n = Number(version);
    if (!Number.isInteger(n) || n < 1)
      throw new ApiError(400, "INVALID_VERSION", "版本号无效。");
    const row = (
      await this.db.pool.query(
        "SELECT version, definition, published_at FROM study_versions WHERE theme_id=$1 AND version=$2",
        [themeId(id), n],
      )
    ).rows[0] as { version: number; definition: unknown; published_at: Date } | undefined;
    if (!row) throw new ApiError(404, "NOT_FOUND", "没有这个版本。");
    return {
      version: row.version,
      publishedAt: row.published_at.toISOString(),
      definition: row.definition,
    };
  }

  /** Console writes are few; a flood of them is not the console. */
  private async allow(req: FastifyRequest, editing = false) {
    const user = editing
      ? await this.admin.requireEditor(req)
      : await this.admin.requireAdmin(req);
    requireFeature("study");
    if (!this.hits.allow(`study-admin:${user.id}`, 60, 60_000))
      throw new ApiError(429, "TOO_MANY_ACTIONS", "改得太快了，歇一会儿再试。");
    return user;
  }
}

/** The faults of a stored draft, read as loosely as it is stored. */
function faultsOf(draft: unknown) {
  const parsed = studyDraftSchema.safeParse(draft);
  return parsed.success ? draftFaults(parsed.data) : [{ index: 0, reasons: ["invalid_draft"] }];
}

@Controller("admin/study")
export class StudyAdminController {
  constructor(@Inject(StudyAdminService) private study: StudyAdminService) {}
  @Get() list(@Req() req: FastifyRequest) {
    return this.study.list(req);
  }
  @Put(":id") save(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.study.save(req, id, body);
  }
  @Post(":id/publish") publish(@Req() req: FastifyRequest, @Param("id") id: string) {
    return this.study.publish(req, id);
  }
  @Post(":id/retire") retire(@Req() req: FastifyRequest, @Param("id") id: string) {
    return this.study.retire(req, id);
  }
  @Get(":id/versions/:version") version(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Param("version") version: string,
  ) {
    return this.study.version(req, id, version);
  }
}
