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
import { randomUUID } from "node:crypto";
import type { FastifyRequest } from "fastify";
import {
  trainingPreferencesSchema,
  trainingStartSchema,
  trainingWriteSchema,
  trainingSubmitSchema,
  type TrainingActivity,
  type TrainingAnswer,
  type TrainingAssessment,
  type TrainingAttempt,
  type TrainingPlan,
  type TrainingPreferences,
} from "@island/contracts";
import type { PoolClient } from "@island/database";
import { AuthService } from "./auth.js";
import { Database } from "./database.js";
import { ApiError, uuid } from "./errors.js";
import { requireFeature } from "./features.js";
import { LlmService, SlidingWindow } from "./llm.js";
import {
  assess,
  programs,
  type ActivityDefinition,
  type ProgramDefinition,
} from "./training/programs.js";

type PlanRow = {
  id: string;
  definition: ProgramDefinition;
  preferences: TrainingPreferences;
  revision: number;
  paused: boolean;
  completed_tasks: string[];
  review_at: Date | null;
};
type AttemptRow = {
  id: string;
  plan_id: string;
  task_id: string;
  ordinal: number;
  mode: TrainingAttempt["mode"];
  definition: ActivityDefinition;
  revision: number;
  answer: TrainingAnswer;
  hint: TrainingAttempt["hint"];
  assessment: TrainingAssessment | null;
  submitted_at: Date | null;
  submission_id: string | null;
  submission_payload: unknown;
};
type Query = Pick<PoolClient, "query">;
function present(r: AttemptRow): TrainingAttempt {
  const { expected: _expected, hints: _hints, ...activity } = r.definition;
  return {
    id: r.id,
    planId: r.plan_id,
    revision: r.revision,
    ordinal: r.ordinal,
    mode: r.mode,
    status: r.submitted_at ? "submitted" : "active",
    activity: { ...activity, hints: [] } as TrainingActivity,
    answer: r.answer,
    hint: r.hint,
    assessment: r.assessment,
    submittedAt: r.submitted_at?.toISOString() ?? null,
  };
}
function invalid(message = "记录格式不正确。") {
  return new ApiError(400, "INVALID_INPUT", message);
}
const conflict = () =>
  new ApiError(
    409,
    "TRAINING_CONFLICT",
    "另一个页面更新了记录，请重新读取。当前输入仍保留在页面中。",
  );
@Injectable()
export class TrainingService {
  private limit = new SlidingWindow();
  constructor(
    @Inject(Database) private db: Database,
    @Inject(LlmService) private llm: LlmService,
  ) {}
  private async planRow(
    user: string,
    id: string,
    c: Query,
    lock = false,
  ): Promise<PlanRow> {
    const r = (
      await c.query<PlanRow>(
        `SELECT * FROM training_plans WHERE id=$1 AND user_id=$2${lock ? " FOR UPDATE" : ""}`,
        [uuid(id), user],
      )
    ).rows[0];
    if (!r) throw new ApiError(404, "NOT_FOUND", "找不到这份训练计划。");
    return r;
  }
  private async attemptRow(
    user: string,
    id: string,
    c: Query,
  ): Promise<AttemptRow> {
    const r = (
      await c.query<AttemptRow>(
        "SELECT a.* FROM training_attempts a JOIN training_plans p ON p.id=a.plan_id WHERE a.id=$1 AND p.user_id=$2",
        [uuid(id), user],
      )
    ).rows[0];
    if (!r) throw new ApiError(404, "NOT_FOUND", "找不到这次练习。");
    return r;
  }
  async catalog(user: string) {
    const rows = (
      await this.db.pool.query(
        "SELECT id,program_id,definition,paused,completed_tasks FROM training_plans WHERE user_id=$1 ORDER BY updated_at DESC",
        [user],
      )
    ).rows;
    return {
      programs: programs.map((p) => p.program),
      plans: rows.map((p) => ({
        id: p.id,
        programId: p.program_id,
        title: p.definition.program.title,
        paused: p.paused,
        completed: p.completed_tasks.length,
      })),
    };
  }
  async enroll(user: string, id: string, body: unknown) {
    const parsed = trainingPreferencesSchema.safeParse(body);
    if (!parsed.success) throw invalid();
    const definition = programs.find((p) => p.program.id === id);
    if (!definition) throw new ApiError(404, "NOT_FOUND", "训练包还没有开放。");
    return this.db.transaction(async (c) => {
      const r = (
        await c.query(
          "INSERT INTO training_plans(id,user_id,program_id,program_version,definition,preferences) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id,program_id,program_version) DO UPDATE SET user_id=EXCLUDED.user_id RETURNING id",
          [
            randomUUID(),
            user,
            id,
            definition.program.version,
            JSON.stringify(definition),
            JSON.stringify(parsed.data),
          ],
        )
      ).rows[0];
      return this.getPlan(user, r.id, c);
    });
  }
  async getPlan(
    user: string,
    id: string,
    c: Query = this.db.pool,
  ): Promise<TrainingPlan> {
    const r = await this.planRow(user, id, c);
    const attempts = (
      await c.query<AttemptRow>(
        "SELECT * FROM training_attempts WHERE plan_id=$1 ORDER BY created_at,id",
        [id],
      )
    ).rows.map(present);
    const active = attempts.find((a) => a.status === "active");
    const latest = attempts.at(-1);
    let recommendation: TrainingPlan["recommendation"] = null;
    const next = r.definition.program.tasks.find(
      (t) => !r.completed_tasks.includes(t.id),
    );
    if (!r.paused) {
      if (active)
        recommendation = {
          taskId: active.activity.task.id,
          reason: "先接着上次尚未提交的练习，输入会保留。",
          evidenceIds: [active.id],
        };
      else if (latest?.assessment?.status === "revisit")
        recommendation = {
          taskId: latest.activity.task.id,
          reason: "上次有一项需要再看看，换个变式练习；原记录会保留。",
          evidenceIds: [latest.id],
        };
      else if (next)
        recommendation = {
          taskId: next.id,
          reason: `继续计划中的“${next.title}”。每次约 ${Math.min(next.minutes, Number(r.preferences.minutes))} 分钟，时间到了可以先保存。`,
          evidenceIds: latest ? [latest.id] : [],
        };
      else
        recommendation = {
          taskId: r.definition.program.tasks.at(-1)!.id,
          reason:
            r.review_at && r.review_at.getTime() <= Date.now()
              ? "现在可以做一次延后回顾，看看这次还能独立完成什么。"
              : "阶段活动已完成，可以提前试一个变式，也可以等到回顾日期再来。",
          evidenceIds: latest ? [latest.id] : [],
        };
    }
    const skills = r.definition.program.skills.map((skill) => {
      const relevant = attempts.filter((a) =>
        a.assessment?.evidence.some((e) => e.skill === skill.id),
      );
      const independent = relevant.filter(
        (a) =>
          a.assessment?.assistance === "independent" &&
          a.assessment.evidence.some(
            (e) => e.skill === skill.id && e.outcome === "demonstrated",
          ),
      );
      const supported = relevant.some((a) =>
        a.assessment?.evidence.some(
          (e) => e.skill === skill.id && e.outcome === "demonstrated",
        ),
      );
      const last = relevant.at(-1);
      const needsReview = last?.assessment?.evidence.some(
        (e) => e.skill === skill.id && e.outcome === "revisit",
      );
      const state = needsReview
        ? "这次需要补练"
        : independent.some((a) => a.mode === "review")
          ? "有延后回顾证据"
          : independent.some((a) => a.mode === "transfer")
            ? "有迁移任务证据"
            : new Set(independent.map((a) => a.activity.variantId)).size >= 2
              ? "多个变式独立完成"
              : independent.length
                ? "一次独立完成"
                : supported
                  ? "有提示完成"
                  : relevant.length
                    ? "已有参与记录"
                    : "尚无证据";
      return { ...skill, state, evidenceIds: relevant.map((a) => a.id) };
    });
    return {
      id: r.id,
      program: r.definition.program,
      preferences: r.preferences,
      revision: r.revision,
      paused: r.paused,
      completedTaskIds: r.completed_tasks,
      attempts,
      reviewAt: r.review_at?.toISOString() ?? null,
      recommendation,
      skills,
    };
  }
  async updatePlan(user: string, id: string, body: unknown) {
    const b = body as {
      revision?: unknown;
      paused?: unknown;
      preferences?: unknown;
      reviewInDays?: unknown;
    } | null;
    const prefs = trainingPreferencesSchema.safeParse(b?.preferences);
    if (
      !b ||
      !Number.isInteger(b.revision) ||
      typeof b.paused !== "boolean" ||
      !prefs.success ||
      Object.keys(b).some(
        (k) =>
          !["revision", "paused", "preferences", "reviewInDays"].includes(k),
      )
    )
      throw invalid();
    if (
      b.reviewInDays !== undefined &&
      (typeof b.reviewInDays !== "number" || ![1, 3, 7].includes(b.reviewInDays))
    )
      throw invalid();
    return this.db.transaction(async (c) => {
      const row = await this.planRow(user, id, c, true);
      if (row.revision !== b.revision) throw conflict();
      await c.query(
        "UPDATE training_plans SET preferences=$2,paused=$3,revision=revision+1,updated_at=now() WHERE id=$1",
        [id, JSON.stringify(prefs.data), b.paused],
      );
      if (b.reviewInDays !== undefined) {
        if (row.completed_tasks.length !== row.definition.program.tasks.length)
          throw invalid("完成阶段活动后再安排回顾。");
        await c.query(
          "UPDATE training_plans SET review_at=now()+($2::integer * interval '1 day') WHERE id=$1",
          [id, Number(b.reviewInDays)],
        );
      }
      return this.getPlan(user, id, c);
    });
  }
  async start(user: string, id: string, body: unknown) {
    const p = trainingStartSchema.safeParse(body);
    if (!p.success) throw invalid();
    return this.db.transaction(async (c) => {
      const plan = await this.planRow(user, id, c, true);
      if (plan.paused)
        throw new ApiError(
          409,
          "PLAN_PAUSED",
          "计划已暂停，可以先恢复再练习。",
        );
      const tasks = plan.definition.program.tasks,
        task = tasks.find((t) => t.id === p.data.taskId);
      if (!task) throw invalid("活动不存在。");
      const index = tasks.indexOf(task);
      if (
        tasks.slice(0, index).some((t) => !plan.completed_tasks.includes(t.id))
      )
        throw new ApiError(409, "TASK_ORDER", "请先完成或跳过前面的活动。");
      const active = (
        await c.query<AttemptRow>(
          "SELECT * FROM training_attempts WHERE plan_id=$1 AND submitted_at IS NULL",
          [id],
        )
      ).rows[0];
      if (active) {
        if (active.task_id !== task.id)
          throw new ApiError(
            409,
            "ACTIVE_ATTEMPT",
            "先提交当前练习，再切换活动。",
          );
        return present(active);
      }
      const count = Number(
        (
          await c.query(
            "SELECT count(*) FROM training_attempts WHERE plan_id=$1 AND task_id=$2",
            [id, task.id],
          )
        ).rows[0].count,
      );
      if (count >= 100)
        throw new ApiError(
          409,
          "ATTEMPT_LIMIT",
          "这项示范活动已达到 100 次记录上限。",
        );
      const variants = plan.definition.variants[task.id]!;
      const activity =
        variants[
          (count + (task.stage === "independent" ? 2 : 0)) % variants.length
        ]!;
      const review =
        plan.completed_tasks.length === tasks.length &&
        plan.review_at !== null &&
        plan.review_at.getTime() <= Date.now();
      const mode = review
        ? "review"
        : count
          ? "practice"
          : task.stage === "reflection"
            ? "practice"
            : task.stage;
      const r = (
        await c.query<AttemptRow>(
          "INSERT INTO training_attempts(id,plan_id,task_id,ordinal,mode,definition) VALUES($1,$2,$3,$4,$5,$6) RETURNING *",
          [
            randomUUID(),
            id,
            task.id,
            count + 1,
            mode,
            JSON.stringify(activity),
          ],
        )
      ).rows[0]!;
      await c.query(
        "UPDATE training_plans SET revision=revision+1,updated_at=now() WHERE id=$1",
        [id],
      );
      return present(r);
    });
  }
  async getAttempt(user: string, id: string) {
    return present(await this.attemptRow(user, id, this.db.pool));
  }
  private validateAnswer(
    r: AttemptRow,
    answer: TrainingAnswer,
    submit: boolean,
    skip: boolean,
  ) {
    const activity = r.definition;
    if (
      Object.keys(answer.choices).some(
        (k) => !activity.questions.some((q) => q.id === k),
      )
    )
      throw invalid();
    for (const q of activity.questions) {
      const choice = answer.choices[q.id];
      if (
        (choice !== undefined && !q.options.some((o) => o.id === choice)) ||
        (submit && !skip && choice === undefined)
      )
        throw invalid("请完成本页选择，或使用允许的跳过入口。");
    }
    if (
      activity.task.kind === "scenario" &&
      (answer.explanation ||
        answer.solid !== undefined ||
        answer.height !== undefined ||
        answer.size !== undefined)
    )
      throw invalid("成人练习不接收私人文字记录。");
    if (
      submit &&
      !skip &&
      activity.target &&
      (answer.solid === undefined ||
        answer.height === undefined ||
        answer.size === undefined)
    )
      throw invalid("请填写模型参数。");
    if (submit && !skip && activity.explanationRequired && !answer.explanation)
      throw invalid("请记录一句依据，也可以由家长代写。文字暂不自动评分。");
    if (
      submit &&
      !skip &&
      activity.task.id === "options" &&
      answer.choices.first === answer.choices.second
    )
      throw invalid("请保留两个不同的回应选择，也可以跳过。");
    if (
      skip &&
      activity.task.stage !== "baseline" &&
      activity.task.kind !== "scenario"
    )
      throw invalid("这项活动请先保存，稍后再继续。");
  }
  async write(user: string, id: string, body: unknown, submit: boolean) {
    const parsed = submit
      ? trainingSubmitSchema.safeParse(body)
      : trainingWriteSchema.safeParse(body);
    if (!parsed.success) throw invalid();
    const input = parsed.data;
    const submitting = submit ? trainingSubmitSchema.parse(body) : null;
    return this.db.transaction(async (c) => {
      const initial = await this.attemptRow(user, id, c);
      const plan = await this.planRow(user, initial.plan_id, c, true);
      const r = await this.attemptRow(user, id, c);
      const payload = submitting
        ? { answer: input.answer, skip: submitting.skip }
        : null;
      if (r.submitted_at) {
        if (submitting && r.submission_id === submitting.submissionId) {
          // JSONB key ordering is not stable; normalize using the contract parser.
          const previous = r.submission_payload as {
            answer: TrainingAnswer;
            skip: boolean;
          };
          const normalize = (a: TrainingAnswer) =>
            JSON.stringify({
              solid: a.solid,
              height: a.height,
              size: a.size,
              explanation: a.explanation,
              choices: Object.fromEntries(
                Object.entries(a.choices).sort(([a], [b]) =>
                  a.localeCompare(b),
                ),
              ),
            });
          if (
            previous.skip === submitting.skip &&
            normalize(previous.answer) === normalize(input.answer)
          )
            return present(r);
        }
        throw new ApiError(
          409,
          "ATTEMPT_SUBMITTED",
          "这次尝试已提交，开始新尝试可保留两次记录。",
        );
      }
      if (plan.paused)
        throw new ApiError(409, "PLAN_PAUSED", "计划已暂停，请恢复后保存。");
      if (r.revision !== input.revision) throw conflict();
      this.validateAnswer(r, input.answer, submit, submitting?.skip ?? false);
      if (!submitting) {
        const saved = (
          await c.query<AttemptRow>(
            "UPDATE training_attempts SET answer=$2,revision=revision+1 WHERE id=$1 RETURNING *",
            [id, JSON.stringify(input.answer)],
          )
        ).rows[0]!;
        return present(saved);
      }
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        submitting.submissionId,
      ]);
      const duplicate = await c.query(
        "SELECT 1 FROM training_attempts WHERE submission_id=$1",
        [submitting.submissionId],
      );
      if (duplicate.rowCount)
        throw new ApiError(
          409,
          "SUBMISSION_REUSED",
          "提交编号已使用，请重新打开练习。",
        );
      const assessment = assess(
        r.definition,
        input.answer,
        !!r.hint,
        submitting.skip,
      );
      const saved = (
        await c.query<AttemptRow>(
          "UPDATE training_attempts SET answer=$2,assessment=$3,submission_id=$4,submission_payload=$5,submitted_at=now(),revision=revision+1 WHERE id=$1 RETURNING *",
          [
            id,
            JSON.stringify(input.answer),
            JSON.stringify(assessment),
            submitting.submissionId,
            JSON.stringify(payload),
          ],
        )
      ).rows[0]!;
      const completed =
        assessment.status === "revisit"
          ? plan.completed_tasks
          : [...new Set([...plan.completed_tasks, r.task_id])];
      const done = completed.length === plan.definition.program.tasks.length;
      const pause =
        r.definition.task.kind === "scenario" &&
        input.answer.choices.next === "pause";
      await c.query(
        "UPDATE training_plans SET completed_tasks=$2,paused=$3,revision=revision+1,updated_at=now(),review_at=CASE WHEN $4 AND (review_at IS NULL OR $5) THEN now()+interval '3 days' ELSE review_at END WHERE id=$1",
        [plan.id, JSON.stringify(completed), pause, done, r.mode === "review"],
      );
      return present(saved);
    });
  }
  async hint(user: string, id: string) {
    // Reserve one hint before calling the model. Replays cannot multiply costs;
    // a crash leaves a useful fixed guide, and assistance is recorded immediately.
    let reserved: ActivityDefinition | null = null;
    const result = await this.db.transaction(async (c) => {
      const initial = await this.attemptRow(user, id, c);
      const plan = await this.planRow(user, initial.plan_id, c, true);
      const r = await this.attemptRow(user, id, c);
      if (r.hint || r.submitted_at) return present(r);
      if (plan.paused) throw new ApiError(409, "PLAN_PAUSED", "计划已暂停。");
      if (!this.limit.allow(user, 10, 60_000))
        throw new ApiError(429, "RATE_LIMIT", "请稍后再请求提示。");
      reserved = r.definition;
      const hint = { text: r.definition.hints[0]!, source: "guide" };
      return present(
        (
          await c.query<AttemptRow>(
            "UPDATE training_attempts SET hint=$2,revision=revision+1 WHERE id=$1 RETURNING *",
            [id, JSON.stringify(hint)],
          )
        ).rows[0]!,
      );
    });
    const activity = reserved as ActivityDefinition | null;
    if (activity && this.llm.available) {
      try {
        // Model can select approved guidance only; no free generated text, user
        // reflection, diagnosis, answer key or authority to change progress.
        const raw = await this.llm.completion({
          temperature: 0,
          maxTokens: 30,
          messages: [
            {
              role: "system",
              content:
                '为练习选择最相关的一条教学提示。只输出 JSON {"index":整数}，不要输出其他内容。',
            },
            {
              role: "user",
              content: JSON.stringify({
                objective: activity.task.objective,
                questions: activity.questions,
                choices: result.answer.choices,
                hints: activity.hints.map((text, index) => ({ index, text })),
              }),
            },
          ],
        });
        const value = JSON.parse(raw) as { index?: unknown };
        if (
          Number.isInteger(value.index) &&
          Number(value.index) >= 0 &&
          Number(value.index) < activity.hints.length
        ) {
          // Submitted evidence must not be changed by a late provider response.
          await this.db.pool.query(
            "UPDATE training_attempts SET hint=$2 WHERE id=$1 AND submitted_at IS NULL",
            [
              id,
              JSON.stringify({
                text: activity.hints[Number(value.index)]!,
                source: "ai-selected",
              }),
            ],
          );
        }
      } catch {
        /* Fixed hint is already durable, with no model text reflected. */
      }
    }
    return this.getAttempt(user, id);
  }
}
@Controller("learning")
export class TrainingController {
  constructor(
    @Inject(TrainingService) private training: TrainingService,
    @Inject(AuthService) private auth: AuthService,
  ) {}
  private async user(req: FastifyRequest) {
    requireFeature("learning");
    requireFeature("adaptiveLearning");
    return (await this.auth.current(req)).id;
  }
  @Get("programs") async catalog(@Req() req: FastifyRequest) {
    return this.training.catalog(await this.user(req));
  }
  @Post("programs/:id/enroll") async enroll(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.training.enroll(await this.user(req), id, body);
  }
  @Get("plans/:id") async plan(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.training.getPlan(await this.user(req), id);
  }
  @Put("plans/:id") async update(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.training.updatePlan(await this.user(req), id, body);
  }
  @Post("plans/:id/attempts") async start(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.training.start(await this.user(req), id, body);
  }
  @Get("attempts/:id") async attempt(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.training.getAttempt(await this.user(req), id);
  }
  @Put("attempts/:id/draft") async draft(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.training.write(await this.user(req), id, body, false);
  }
  @Post("attempts/:id/submissions") async submit(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.training.write(await this.user(req), id, body, true);
  }
  @Post("attempts/:id/hint") async hint(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.training.hint(await this.user(req), id);
  }
}
