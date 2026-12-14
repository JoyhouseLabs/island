import {requireLessonPlugins} from "./plugins.js";
import { finishMap } from "../content/packs/completions.js";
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
import { randomUUID } from "node:crypto";
import {
  lessonSchema,
  learningCheckpointSchema,
  startLearningSchema,
  learnerView as view,
  type LearningSession,
  type LearningReturn,
  type LearningResponse,
} from "@island/contracts";
import type { PoolClient } from "@island/database";
import { AuthService } from "../auth/auth.js";
import { Database } from "../core/database.js";
import { ApiError, uuid } from "../core/errors.js";
import { requireFeature } from "../core/features.js";
import { lockPackLesson } from "../content/packs/service.js";
import { judgeOf } from "./activities.js";

type Row = {
  id: string;
  lesson_id: string;
  lesson_version: number;
  status: "active" | "completed";
  revision: number;
  completed_steps: string[];
  responses: Record<string, LearningResponse>;
  return_context: LearningReturn;
  updated_at: Date;
  completed_at: Date | null;
  definition: unknown;
  badge: string | null;
  pack_place_id: string | null;
  place_name: string | null;
  anchor_id: string | null;
  release_id: string | null;
  guide_hint: string | null;
  kind: string;
};
const select = `SELECT s.*, v.definition, a.badge,i.kind,
  l.hint AS guide_hint,l.release_id,p.config->>'name' AS place_name,
  (SELECT a->>'id' FROM jsonb_array_elements(p.config->'space'->'anchors') a WHERE a->>'lesson'=s.lesson_id) AS anchor_id
  FROM learning_sessions s JOIN content_versions v ON v.item_id=s.lesson_id AND v.version=s.lesson_version LEFT JOIN learning_awards a ON a.session_id=s.id
  JOIN content_items i ON i.id=s.lesson_id
  LEFT JOIN pack_release_lessons l ON l.item_id=s.lesson_id AND l.item_version=s.lesson_version
  LEFT JOIN pack_release_places p ON p.release_id=l.release_id AND p.place_id=s.pack_place_id AND s.lesson_id=ANY(p.lessons)
  WHERE (i.kind='lesson' OR EXISTS (SELECT 1 FROM enabled_pack_lessons e
    WHERE e.user_id=s.user_id AND e.item_id=s.lesson_id AND e.item_version=s.lesson_version))`;
function present(r: Row): LearningSession {
  return {
    id: r.id,
    lessonId: r.lesson_id,
    version: r.lesson_version,
    lesson: view(lessonSchema.parse(r.definition)),
    status: r.status,
    revision: r.revision,
    completedSteps: r.completed_steps,
    responses: r.responses,
    returnContext: r.return_context,
    updatedAt: r.updated_at.toISOString(),
    completedAt: r.completed_at?.toISOString() ?? null,
    badge: r.badge,
    ...(r.kind === "pack-lesson" ? { fromPack: true } : {}),
    ...(r.place_name && r.release_id && r.pack_place_id
      ? {
          packReturn: {
            releaseId: r.release_id,
            placeId: r.pack_place_id,
            name: r.place_name,
            ...(r.anchor_id ? { anchorId: r.anchor_id } : {}),
          },
        }
      : {}),
    ...(r.guide_hint ? { guideHint: r.guide_hint } : {}),
  };
}
@Injectable()
export class LearningService {
  constructor(@Inject(Database) private db: Database) {}
  async catalog(userId: string) {
    const sessions = (
      await this.db.pool.query<Row>(
        `${select} AND s.user_id=$1 ORDER BY s.updated_at DESC`,
        [userId],
      )
    ).rows.map(present);
    const { rows } = await this.db.pool.query(
      `SELECT v.definition, v.version, i.kind FROM content_items i JOIN content_versions v ON v.item_id=i.id
       WHERE (i.kind='lesson' AND i.status='published' AND v.version=i.latest_version)
       OR EXISTS (SELECT 1 FROM enabled_pack_lessons e WHERE e.user_id=$1 AND e.item_id=i.id AND v.version=e.item_version)
       ORDER BY i.id`,
      [userId],
    );
    return {
      sessions,
      lessons: rows.map((r) => {
        const lesson = lessonSchema.parse(r.definition);
        return {
          lesson: view(lesson),
          ...(r.kind === "pack-lesson" ? { fromPack: true } : {}),
          version: r.version as number,
          locked:
            !!lesson.prerequisite &&
            !sessions.some(
              (s) =>
                s.lessonId === lesson.prerequisite && s.status === "completed",
            ),
        };
      }),
    };
  }
  async get(
    userId: string,
    id: string,
    c: Pick<PoolClient, "query"> = this.db.pool,
  ) {
    const r = (
      await c.query<Row>(`${select} AND s.user_id=$1 AND s.id=$2`, [
        userId,
        uuid(id),
      ])
    ).rows[0];
    if (!r) throw new ApiError(404, "NOT_FOUND", "找不到这次学习记录。");
    return present(r);
  }
  async start(userId: string, lessonId: string, body: unknown) {
    const input = startLearningSchema.safeParse(body);
    if (!input.success)
      throw new ApiError(400, "INVALID_INPUT", "任务入口格式不正确。");
    return this.db.transaction(async (c) => {
      // One durable attempt per learner/course in v1, including concurrent clicks.
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `learning:${userId}:${lessonId}`,
      ]);
      const context = input.data.returnContext;
      if (context.worldId) {
        const owned = await c.query(
          "SELECT 1 FROM worlds WHERE id=$1 AND owner_id=$2 AND NOT EXISTS (SELECT 1 FROM world_scenes WHERE world_id=$1)",
          [context.worldId, userId],
        );
        if (!owned.rowCount)
          throw new ApiError(
            404,
            "WORLD_NOT_FOUND",
            "返回的家园不存在或不属于你。",
          );
      } else if (context.position)
        throw new ApiError(400, "INVALID_CONTEXT", "位置需要关联自己的家园。");
      const pinned = await lockPackLesson(c, userId, lessonId);
      const origin = input.data.packOrigin;
      if (
        origin &&
        !(
          await c.query(
            `SELECT 1 FROM enabled_pack_lessons e JOIN pack_release_places p USING(release_id)
          WHERE e.user_id=$1 AND e.item_id=$2 AND e.release_id=$3 AND p.place_id=$4 AND e.item_id=ANY(p.lessons)
          AND ((NOT (p.config ? 'space') AND $5::text IS NULL) OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(p.config->'space'->'anchors') a
            WHERE a->>'lesson'=e.item_id AND a->>'id'=$5
          ))`,
            [
              userId,
              lessonId,
              origin.releaseId,
              origin.placeId,
              origin.anchorId,
            ],
          )
        ).rowCount
      )
        throw new ApiError(404, "PACK_UNAVAILABLE", "这个场景无法开启这门课。");
      const existing = (
        await c.query(
          "SELECT id FROM learning_sessions WHERE user_id=$1 AND lesson_id=$2",
          [userId, lessonId],
        )
      ).rows[0];
      if (existing) {
        await c.query(
          "UPDATE learning_sessions SET return_context=$2, pack_place_id=COALESCE($3,pack_place_id), updated_at=now(), revision=revision+1 WHERE id=$1",
          [existing.id, JSON.stringify(context), origin?.placeId],
        );
        return this.get(userId, existing.id, c);
      }
      if (
        pinned &&
        !origin &&
        (
          await c.query(
            `SELECT 1 FROM enabled_pack_lessons e JOIN pack_releases r ON e.release_id=r.id
          WHERE e.user_id=$1 AND e.item_id=$2 AND r.manifest->>'schemaVersion'='2'`,
            [userId, lessonId],
          )
        ).rowCount
      )
        throw new ApiError(
          409,
          "PACK_LOCATION_REQUIRED",
          "请从学习地图中的对应地点开始这门课。",
        );
      const row = (
        await c.query(
          "SELECT v.version, v.definition FROM content_items i JOIN content_versions v ON v.item_id=i.id AND v.version=COALESCE($2::int,i.latest_version) WHERE i.id=$1 AND ((i.kind='lesson' AND i.status='published') OR (i.kind='pack-lesson' AND $2 IS NOT NULL)) FOR SHARE OF i",
          [lessonId, pinned],
        )
      ).rows[0];
      if (!row)
        throw new ApiError(404, "LESSON_UNAVAILABLE", "这份课程还没有开放。");
      const lesson = lessonSchema.parse(row.definition);
      requireLessonPlugins(lesson);
      if (
        lesson.prerequisite &&
        !(
          await c.query(
            "SELECT 1 FROM learning_sessions WHERE user_id=$1 AND lesson_id=$2 AND status='completed'",
            [userId, lesson.prerequisite],
          )
        ).rowCount
      )
        throw new ApiError(
          409,
          "PREREQUISITE",
          "先完成前置活动，再来探索这一课。",
        );
      const id = randomUUID();
      await c.query(
        "INSERT INTO learning_sessions(id,user_id,lesson_id,lesson_version,return_context,pack_place_id) VALUES($1,$2,$3,$4,$5,$6)",
        [
          id,
          userId,
          lessonId,
          row.version,
          JSON.stringify(context),
          origin?.placeId,
        ],
      );
      return this.get(userId, id, c);
    });
  }
  async checkpoint(userId: string, id: string, stepId: string, body: unknown) {
    const parsed = learningCheckpointSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_INPUT", "学习记录格式不正确。");
    const input = parsed.data;
    return this.db.transaction(async (c) => {
      const r = (
        await c.query<Row>(
          `${select} AND s.user_id=$1 AND s.id=$2 FOR UPDATE OF s`,
          [userId, uuid(id)],
        )
      ).rows[0];
      if (!r) throw new ApiError(404, "NOT_FOUND", "找不到这次学习记录。");
      await lockPackLesson(c, userId, r.lesson_id, r.lesson_version);
      const lesson = lessonSchema.parse(r.definition),
        step = lesson.steps.find((s) => s.id === stepId);
      if (!step) throw new ApiError(404, "STEP_NOT_FOUND", "活动不存在。");
      // How this kind of activity is read and judged, by its kind.
      const judge = judgeOf(step);
      const work = judge.response?.safeParse(input.response);
      const value = work?.success ? work.data : input.response;
      const answer = work?.success ? work.data : null;
      // An answer kept earlier, read the way this kind is kept.
      const kept = judge.response?.safeParse(r.responses[stepId]);
      if (r.completed_steps.includes(stepId)) {
        if (
          input.complete &&
          JSON.stringify(kept?.success ? kept.data : r.responses[stepId]) ===
            JSON.stringify(value)
        )
          // Refresh the joined award after a concurrent completion commits.
          return this.get(userId, id, c);
        throw new ApiError(
          409,
          "STEP_COMPLETED",
          "这项活动已经完成，请重新读取进度。",
        );
      }
      if (input.revision !== r.revision)
        throw new ApiError(
          409,
          "LEARNING_CONFLICT",
          "另一个页面更新了进度，请重新读取后继续。",
        );
      if (lesson.steps[r.completed_steps.length]?.id !== stepId)
        throw new ApiError(409, "STEP_ORDER", "先完成当前活动，再继续下一项。");
      if (!judge.accepts(step, value, answer))
        throw new ApiError(400, "INVALID_RESPONSE", "这项活动的记录不正确。");
      if (input.complete) {
        const refusal = judge.refusal(step, value, answer);
        if (refusal) throw refusal;
      }
      const completed = input.complete
        ? [...r.completed_steps, stepId]
        : r.completed_steps;
      const done = completed.length === lesson.steps.length;
      await c.query(
        `UPDATE learning_sessions SET responses=$2, completed_steps=$3, status=$4, revision=revision+1, updated_at=now(), completed_at=CASE WHEN $4='completed' THEN now() ELSE NULL END WHERE id=$1`,
        [
          id,
          JSON.stringify({ ...r.responses, [stepId]: value }),
          JSON.stringify(completed),
          done ? "completed" : "active",
        ],
      );
      if (done)
        await c.query(
          "INSERT INTO learning_awards(session_id,badge) VALUES($1,$2) ON CONFLICT DO NOTHING",
          [id, `${lesson.title} · 探索纪念`],
        );
      if (done && r.release_id) await finishMap(c, userId, r.release_id);
      return this.get(userId, id, c);
    });
  }
}
@Controller("learning")
export class LearningController {
  constructor(
    @Inject(LearningService) private learning: LearningService,
    @Inject(AuthService) private auth: AuthService,
  ) {}
  private async user(req: FastifyRequest) {
    requireFeature("learning");
    return (await this.auth.current(req)).id;
  }
  @Get("catalog") async catalog(@Req() req: FastifyRequest) {
    return this.learning.catalog(await this.user(req));
  }
  @Post("lessons/:id/start") async start(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.learning.start(await this.user(req), id, body);
  }
  @Get("sessions/:id") async get(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.learning.get(await this.user(req), id);
  }
  @Put("sessions/:id/steps/:step") async checkpoint(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Param("step") step: string,
    @Body() body: unknown,
  ) {
    return this.learning.checkpoint(await this.user(req), id, step, body);
  }
}
