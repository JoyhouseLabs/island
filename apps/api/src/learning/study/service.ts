/**
 * Study: the learning questions an island animal asks the child who pats
 * it. The rules are in `study-rules.ts`; this file keeps the record.
 *
 * Who may be asked: the owner of the island, signed in. Visitors and guests
 * watch the same island but are never asked, and nobody is asked anything
 * while the feature is switched off.
 *
 * What the browser may decide: nothing that matters. It says which animal
 * was patted; the server chooses the question, keeps the answer, judges the
 * reply, enforces the cooldown, and writes the star itself.
 */
import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import {
  studyItemSchema,
  studyOfferRequestSchema,
  studyPresent,
  studyOfferSchema,
  studyResultSchema,
  studySubmitSchema,
  studyCourseIds,
  courseProgress,
  STUDY_RULES,
  arithmeticResult,
  type StudyAnswer,
  type StudyCourseId,
  type StudyCourseProgress,
  type StudyItem,
  type StudyOffer,
  type StudyResult,
  type StudyUnavailable,
} from "@island/contracts";
import {
  goalEvent,
  paidDeed,
  starterTasks,
  taskGoalCount,
  taskStars,
  type Completion,
} from "@island/world-core";
import { AuthService } from "../../auth/auth.js";
import { Database } from "../../core/database.js";
import { ApiError, uuid } from "../../core/errors.js";
import { requireFeature } from "../../core/features.js";
import { InventoryService } from "../../content/inventory.js";
import { SlidingWindow } from "../../core/llm.js";
import {
  chooseQuestion,
  courseQuestion,
  studyGreeting,
  studyItemKey,
  studyIsCorrect,
  studyRemark,
  studyRefusal,
  studySideCount,
  type StudyPack,
} from "./rules.js";

/** Pats that bring a question, per person per minute. */
const OFFER_LIMIT = { count: 20, windowMs: 60_000 };
/** Answers taken per person per minute. */
const ANSWER_LIMIT = { count: 20, windowMs: 60_000 };
/** How far back the cooldown and the no-repeat rule look. */
const LOOKBACK_MS = Math.max(STUDY_RULES.cooldownMs, STUDY_RULES.repeatMs);
/** The journal's events for a right answer. `study.correct` counts every one;
 *  `study.course` counts the phrases of one course read in order, and the
 *  course tasks are made of it. */
const CORRECT_EVENT = "study.correct";
const COURSE_EVENT = "study.course";
const studyTasks = starterTasks.filter((t) => goalEvent(t.goal).event === CORRECT_EVENT);

type PackRow = { id: string; definition: unknown };

/** The published packs, each checked as it is read. A theme whose stored
 *  definition does not parse asks nothing, rather than failing everybody. */
export function packsFrom(rows: PackRow[]): StudyPack[] {
  const packs: StudyPack[] = [];
  for (const row of rows) {
    const d = row.definition as Record<string, unknown> | null;
    if (!d || typeof d.title !== "string" || !Array.isArray(d.questions)) continue;
    const questions: StudyItem[] = [];
    // Every question has to parse: a definition with one bad entry in it is
    // not a definition to trust.
    for (const raw of d.questions) {
      const parsed = studyItemSchema.safeParse(raw);
      if (!parsed.success) {
        questions.length = 0;
        break;
      }
      questions.push(parsed.data);
    }
    if (!questions.length) continue;
    packs.push({
      id: row.id,
      title: d.title,
      kind: questions[0]!.kind,
      level: (d.level ?? "easy") as StudyPack["level"],
      ...(typeof d.blurb === "string" && d.blurb ? { blurb: d.blurb } : {}),
      species: Array.isArray(d.species) ? d.species.filter((s): s is string => typeof s === "string") : [],
      questions,
    });
  }
  return packs;
}

type RecentRow = { item: unknown; in_cooldown: boolean };

@Injectable()
export class StudyService {
  private offerHits = new SlidingWindow();
  private answerHits = new SlidingWindow();
  constructor(
    @Inject(Database) private db: Database,
    @Inject(AuthService) private auth: AuthService,
    @Inject(InventoryService) private inventory: InventoryService,
  ) {}

  /** Who is asking: signed in, not a guest. */
  private async asker(req: FastifyRequest) {
    const user = await this.auth.current(req);
    requireFeature("study");
    if (user.provider === "guest")
      throw new ApiError(403, "STUDY_OWNER_ONLY", "登录后回到自己的岛上，伙伴才会出题。");
    return user;
  }

  /** How far this person has read one course, counting from none. */
  private async courseStepOf(
    user: string,
    course: StudyCourseId,
    c: { query: (text: string, values: unknown[]) => Promise<{ rows: { step?: number }[] }> } = this.db.pool,
  ): Promise<number> {
    const { rows } = await c.query(
      "SELECT step FROM study_courses WHERE user_id=$1 AND course=$2",
      [user, course],
    );
    return rows[0]?.step ?? 0;
  }

  /** A question for the child who just patted an animal, or null when none
   *  comes of the pat. Asked for (`intent: "practice"`), it is a question
   *  at once — the cooldown is for pats — or why none came. */
  async offer(
    req: FastifyRequest,
    world: string | undefined,
    body: unknown,
  ): Promise<StudyOffer | StudyUnavailable | null> {
    const user = await this.asker(req);
    if (!this.offerHits.allow(`study:${user.id}`, OFFER_LIMIT.count, OFFER_LIMIT.windowMs))
      throw new ApiError(429, "STUDY_BUSY", "伙伴们还在想下一道题，稍等一下。");
    const parsed = studyOfferRequestSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "STUDY_REQUEST", "出题请求的格式不正确。");
    const { animalId, species, intent } = parsed.data;
    if (world) {
      const { rows } = await this.db.pool.query(
        "SELECT 1 FROM worlds WHERE id=$1 AND owner_id=$2",
        [uuid(world), user.id],
      );
      // Not this person's island: visitors are never asked. Said the same
      // way as "no question this time", so the reply does not tell whether
      // somebody else's world id exists.
      if (!rows.length) return null;
    }
    return this.db.transaction(async (c) => {
      // Another request from this account must see this offer before choosing.
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", [`study:${user.id}`]);
      const recent = (
        await c.query(
          `SELECT item,
                  animal_id=$2
                    AND created_at > statement_timestamp() - $3 * interval '1 millisecond' AS in_cooldown
           FROM study_offers
           WHERE user_id=$1 AND created_at > statement_timestamp() - $4 * interval '1 millisecond'
           ORDER BY created_at DESC`,
          [user.id, animalId, STUDY_RULES.cooldownMs, LOOKBACK_MS],
        )
      ).rows as RecentRow[];
      // The cooldown is for pats: an animal is not to keep asking a child who
      // only came to pat it. A child who asks for a question — from the
      // details card, or with "继续学习" under the last answer — is asked at
      // once, whatever this animal asked a moment ago.
      if (!intent && recent.some((offer) => offer.in_cooldown)) return null;
      const { rows } = await c.query(
        `SELECT t.id, v.definition FROM study_themes t
         JOIN study_versions v ON v.theme_id=t.id AND v.version=t.latest_version
         WHERE t.status='published'`,
      );
      const courseId: StudyCourseId = "qianziwen";
      const step = intent === "course" ? await this.courseStepOf(user.id, courseId, c) : null;
      const fromCourse = step === null ? null : courseQuestion(courseId, step);
      // Read to the end: there is no next step to ask, and a question from
      // the themes would not be what was asked for.
      if (intent === "course" && !fromCourse) return { reason: "finished" };
      const chosen = fromCourse
        ? { pack: { id: `course-${courseId}` }, item: fromCourse }
        : chooseQuestion(packsFrom(rows as PackRow[]), species, recent.map((offer) => offer.item));
      if (!chosen) return intent === "practice" ? { reason: "empty" } : null;
      const presented = studyPresent(chosen.item);
      const offerId = randomUUID();
      const { rows: inserted } = await c.query<{ created_at: Date }>(
        `INSERT INTO study_offers(id,user_id,theme_id,animal_id,species,item,options,created_at)
         VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,statement_timestamp()) RETURNING created_at`,
        [
          offerId,
          user.id,
          chosen.pack.id,
          animalId,
          species,
          JSON.stringify(chosen.item),
          JSON.stringify(presented.shown.options),
        ],
      );
      return studyOfferSchema.parse({
        offerId,
        greeting: fromCourse ? (step ? "我们接着往下读。" : "我们从头读起。") : studyGreeting(),
        question: presented.shown,
        expiresAt: inserted[0]!.created_at.getTime() + STUDY_RULES.expiresS * 1000,
        ...(step !== null ? { course: courseProgress(courseId, step) } : {}),
      });
    });
  }

  /** How far the signed-in reader has got through every course. */
  async courses(req: FastifyRequest): Promise<{ courses: StudyCourseProgress[] }> {
    const user = await this.asker(req);
    const courses: StudyCourseProgress[] = [];
    for (const course of studyCourseIds) courses.push(courseProgress(course, await this.courseStepOf(user.id, course)));
    return { courses };
  }

  /** Judges one answer and records it. A right answer is written to the
   *  journal in the same transaction as the record of the answer, here and
   *  only here: the answer and its star stand or fall together. */
  async answer(req: FastifyRequest, body: unknown): Promise<StudyResult> {
    const user = await this.asker(req);
    if (!this.answerHits.allow(`study:${user.id}`, ANSWER_LIMIT.count, ANSWER_LIMIT.windowMs))
      throw new ApiError(429, "STUDY_BUSY", "答得太快啦，歇一下再来。");
    const parsed = studySubmitSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "STUDY_ANSWER", "回答的格式不正确。");
    const judged = await this.judge(user.id, parsed.data.offerId, parsed.data.answer);
    return studyResultSchema.parse({
      correct: judged.correct,
      answer: judged.key,
      remark: studyRemark(judged.item, judged.correct),
      completed: judged.completed.map(paidDeed),
      tally: {
        ...(await this.progress(user.id)),
        // Read under the journal's lock a moment ago, in `judge`.
        nextStar: judged.nextStar,
      },
      ...(judged.course ? { course: judged.course } : {}),
    });
  }

  /** Locks the question, compares the choice with the answer worked out from
   *  the stored question, and marks the question answered — a right answer
   *  together with its entry in the journal. Each question is judged once: a
   *  second reply to it, and a reply to a question that was never asked (or
   *  was asked of somebody else), is refused.
   *
   *  The locks are always taken in this order — the journal, then the
   *  question — so two replies racing, or a reply beside a save from the
   *  same browser, cannot wait on each other. */
  private async judge(user: string, offerId: string, answer: StudyAnswer) {
    return this.db.transaction(async (c) => {
      await this.inventory.lockJournal(c, user);
      const row = (
        await c.query(
          `SELECT id, item, options, answered_at, theme_id,
                  created_at + $3 * interval '1 second' < statement_timestamp() AS expired
           FROM study_offers WHERE id=$1 AND user_id=$2 FOR UPDATE`,
          [uuid(offerId), user, STUDY_RULES.expiresS],
        )
      ).rows[0] as
        | { id: string; item: StudyItem; options: StudyAnswer[]; expired: boolean; answered_at: Date | null; theme_id: string }
        | undefined;
      if (!row) throw new ApiError(404, "STUDY_NO_QUESTION", "这道题已经不在了。");
      if (row.answered_at)
        throw new ApiError(409, "STUDY_ANSWERED", "这道题已经答过啦。");
      // Recheck the stored question against the source text or figure before accepting its key.
      if (studyRefusal(row.item))
        throw new ApiError(409, "STUDY_NO_QUESTION", "这道题暂时不能作答。");
      const item = row.item;
      const key =
        item.kind === "arithmetic" ? arithmeticResult(item.op, item.a, item.b) :
        item.kind === "shape" && item.ask !== "name" ? studySideCount(item.figure) :
        studyPresent(item, () => 0).key;
      // Right only if the choice was one of the options it was given, and is
      // the right one, and arrived before the question went away. The
      // question was written with the database's clock, so it is the
      // database's clock that says whether it has gone.
      const offered = row.options.some((o) => studyIsCorrect(o, answer));
      const correct = !row.expired && offered && studyIsCorrect(key, answer);
      const completed: Completion[] = [];
      // A step of a course moves the course on, once: a second question for a
      // step the course has already passed (two asked before either was
      // answered) is still right, but earns nothing more.
      const courseId = studyCourseIds.find((id) => row.theme_id === `course-${id}`);
      const course = correct && courseId ? await this.advanceCourse(c, user, courseId, item) : null;
      if (correct && (!courseId || course))
        completed.push(...(await this.inventory.recordEventIn(c, user, { type: CORRECT_EVENT })));
      if (course) completed.push(...course.completed);
      await c.query(
        `UPDATE study_offers
         SET answered_at=now(), chosen=$2::jsonb, correct=$3, completed=$4::jsonb
         WHERE id=$1`,
        [
          row.id,
          // The choice as it was shown, or JSON null for a choice that was
          // not among the options: that is a wrong answer, and is recorded
          // as such rather than left looking like no answer at all. (JSON
          // null cast to jsonb is a value, not SQL NULL, so the row's
          // "answered" constraint holds.)
          JSON.stringify(offered ? answer : null),
          correct,
          JSON.stringify(completed.map(paidDeed)),
        ],
      );
      const journal = (
        await c.query("SELECT counts, done FROM growth_journals WHERE user_id=$1", [user])
      ).rows[0] as
        | { counts: Record<string, number>; done: Record<string, boolean> }
        | undefined;
      // The first study task not yet earned, and how far the journal is
      // towards it. None, once they all are.
      const next = studyTasks.find((t) => !journal?.done[t.id]);
      const nextStar = next
        ? {
            needs: taskGoalCount(next),
            towards: Math.min(
              journal?.counts[CORRECT_EVENT] ?? 0,
              taskGoalCount(next),
            ),
            title: next.title,
            stars: taskStars(next),
          }
        : null;
      return { offerId: row.id, item: row.item, key, correct, completed, nextStar, course: course?.progress ?? null };
    });
  }

  /** Moves a course on by one when this question was its current step, and
   *  records the step. The course only ever goes forward, and only one step
   *  at a time: a question for a step it has already passed changes nothing. */
  private async advanceCourse(
    c: import("@island/database").PoolClient,
    user: string,
    course: StudyCourseId,
    item: StudyItem,
  ): Promise<{ progress: StudyCourseProgress; completed: Completion[] } | null> {
    const reached = await this.courseStepOf(user, course, c);
    const current = courseQuestion(course, reached);
    // By what is asked and answered, not by the stored text: the database
    // keeps a question's fields in its own order.
    if (!current || studyItemKey(current) !== studyItemKey(item)) return null;
    const step = reached + 1;
    await c.query(
      `INSERT INTO study_courses(user_id, course, step) VALUES($1,$2,$3)
       ON CONFLICT (user_id, course) DO UPDATE SET step=$3`,
      [user, course, step],
    );
    const completed = await this.inventory.recordEventIn(c, user, { type: COURSE_EVENT, detail: course });
    return { progress: courseProgress(course, step), completed };
  }

  /** The account's answers so far: counted from the record of questions. */
  private async progress(user: string): Promise<Pick<StudyResult["tally"], "answered" | "right">> {
    const { rows } = await this.db.pool.query(
      `SELECT count(*)::int AS answered, count(*) FILTER (WHERE correct)::int AS right
       FROM study_offers WHERE user_id=$1 AND answered_at IS NOT NULL`,
      [user],
    );
    return { answered: rows[0].answered, right: rows[0].right };
  }
}
