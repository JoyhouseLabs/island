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
  type Lesson,
  type LessonView,
  type LearningSession,
  type LearningReturn,
  type LearningResponse,
} from "@island/contracts";
import type { PoolClient } from "@island/database";
import { AuthService } from "../auth/auth.js";
import { Database } from "../core/database.js";
import { ApiError, uuid } from "../core/errors.js";
import { requireFeature } from "../core/features.js";
import { judgeOf } from "./activities.js";

function view(lesson: Lesson): LessonView {
  return {
    ...lesson,
    steps: lesson.steps.map((s) =>
      s.kind === "choice"
        ? {
            id: s.id,
            kind: s.kind,
            title: s.title,
            text: s.text,
            options: s.options,
          }
        : s,
    ),
  };
}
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
};
const select = `SELECT s.*, v.definition, a.badge FROM learning_sessions s JOIN content_versions v ON v.item_id=s.lesson_id AND v.version=s.lesson_version LEFT JOIN learning_awards a ON a.session_id=s.id`;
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
  };
}
@Injectable()
export class LearningService {
  constructor(@Inject(Database) private db: Database) {}
  async catalog(userId: string) {
    const sessions = (
      await this.db.pool.query<Row>(
        `${select} WHERE s.user_id=$1 ORDER BY s.updated_at DESC`,
        [userId],
      )
    ).rows.map(present);
    const { rows } = await this.db.pool.query(
      `SELECT v.definition, v.version FROM content_items i JOIN content_versions v ON v.item_id=i.id AND v.version=i.latest_version WHERE i.kind='lesson' AND i.status='published' ORDER BY i.id`,
    );
    return {
      sessions,
      lessons: rows.map((r) => {
        const lesson = lessonSchema.parse(r.definition);
        return {
          lesson: view(lesson),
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
      await c.query<Row>(`${select} WHERE s.user_id=$1 AND s.id=$2`, [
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
      const existing = (
        await c.query(
          "SELECT id FROM learning_sessions WHERE user_id=$1 AND lesson_id=$2",
          [userId, lessonId],
        )
      ).rows[0];
      if (existing) {
        await c.query(
          "UPDATE learning_sessions SET return_context=$2, updated_at=now(), revision=revision+1 WHERE id=$1",
          [existing.id, JSON.stringify(context)],
        );
        return this.get(userId, existing.id, c);
      }
      const row = (
        await c.query(
          "SELECT v.version, v.definition FROM content_items i JOIN content_versions v ON v.item_id=i.id AND v.version=i.latest_version WHERE i.id=$1 AND i.kind='lesson' AND i.status='published' FOR SHARE OF i",
          [lessonId],
        )
      ).rows[0];
      if (!row)
        throw new ApiError(404, "LESSON_UNAVAILABLE", "这份课程还没有开放。");
      const lesson = lessonSchema.parse(row.definition);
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
        "INSERT INTO learning_sessions(id,user_id,lesson_id,lesson_version,return_context) VALUES($1,$2,$3,$4,$5)",
        [id, userId, lessonId, row.version, JSON.stringify(context)],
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
          `${select} WHERE s.user_id=$1 AND s.id=$2 FOR UPDATE OF s`,
          [userId, uuid(id)],
        )
      ).rows[0];
      if (!r) throw new ApiError(404, "NOT_FOUND", "找不到这次学习记录。");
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
