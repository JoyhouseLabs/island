import { balanceActivity, type BalanceWork } from "@island/contracts";
import {
  catWorkSchema,
  geometryWorkSchema,
  modelError,
  modelWorkSchema,
  solidKinds,
  type CatWork,
  type GeometryWork,
  type LessonStep,
  type LessonStepKind,
  type LessonStepOf,
  type LearningResponse,
  type ModelWork,
} from "@island/contracts";
import { ApiError } from "../core/errors.js";

// How the server reads and judges each kind of lesson activity. A lesson may
// hold any kind in `lessonStepKinds`; for each there is a judge here, and a
// kind the lesson schema knows and this table does not will not compile (at
// `activityJudges`, and at `judgeOf`). The right answer never leaves the
// server.

/** Reads a learner's work: the shared schema type, spelled out so the type
 *  of a judge does not need the schema library. */
type Reads<W> = {
  safeParse(value: unknown):
    | { success: true; data: W }
    | { success: false; data?: undefined };
};

export type ActivityJudge<S extends LessonStep, W> = {
  /** The schema of a learner's work; null when the answer is a plain `true`
   *  (reading) or an option number (choice). */
  response: Reads<W> | null;
  /** False when the answer is not even the right shape to keep. */
  accepts(step: S, value: LearningResponse, work: W | null): boolean;
  /** Why the activity may not be finished with this answer; undefined when
   *  it may. */
  refusal(
    step: S,
    value: LearningResponse,
    work: W | null,
  ): ApiError | undefined;
};
/** A judge as the service uses it, whatever the kind. */
export type AnyJudge = ActivityJudge<LessonStep, LearningResponse>;

/** A judge with its two types said once, so its functions' inputs are typed. */
const judge =
  <S extends LessonStep, W>(entry: ActivityJudge<S, W>): ActivityJudge<S, W> =>
    entry;

const invalid = () =>
  new ApiError(400, "INVALID_RESPONSE", "这项活动的记录不正确。");
const reflection = () =>
  new ApiError(
    422,
    "REFLECTION_REQUIRED",
    "说说你的发现吧，也可以请家长帮你记录一句话。",
  );

/** One judge per kind of activity. */
export const activityJudges = {
  reading: judge<LessonStepOf<"reading">, never>({
    response: null,
    accepts: (_step, value) => value === true,
    refusal: () => undefined,
  }),
  choice: judge<LessonStepOf<"choice">, never>({
    response: null,
    accepts: (step, value) =>
      typeof value === "number" && value < step.options.length,
    refusal: (step, value) =>
      value === step.correctIndex
        ? undefined
        : new ApiError(
            422,
            "TRY_AGAIN",
            "再看看活动里的提示，换一个答案试试看。",
          ),
  }),
  "cat-shapes": judge<LessonStepOf<"cat-shapes">, CatWork>({
    response: catWorkSchema,
    accepts: (_step, _value, work) => work !== null,
    refusal: (_step, _value, work) => (work?.note ? undefined : reflection()),
  }),
  "geometry-lab": judge<LessonStepOf<"geometry-lab">, GeometryWork>({
    response: geometryWorkSchema,
    accepts: (_step, _value, work) => work !== null,
    refusal: (step, _value, work) => {
      if (!work) return invalid();
      if (!work.note) return reflection();
      const target = step.geometry.target;
      if (
        step.geometry.mode !== "parameters" &&
        solidKinds.some((k) => !work.observed.includes(k))
      )
        return new ApiError(
          422,
          "OBSERVE_SOLIDS",
          "请逐一观察四种形体，并点击记入观察记录。",
        );
      if (
        target &&
        (work.solid !== target.solid ||
          Math.abs(work.height - target.height) > 0.051 ||
          Math.abs(work.size - target.size) > 0.051)
      )
        return new ApiError(
          422,
          "MODEL_TARGET",
          "再对照目标模型：检查形体、高度和底面大小。一次只改变一个参数。",
        );
      return undefined;
    },
  }),
  "balance-lab": judge<LessonStepOf<"balance-lab">,BalanceWork>({
    response:balanceActivity.work,
    accepts:(_step,_value,work)=>!!work,
    refusal:(step,_value,work)=>!work?invalid():work.mass*work.arm===step.balance.mass*step.balance.arm?undefined:new ApiError(422,"TRY_AGAIN","两边还没平衡。试着移动右边的砝码。"),
  }),
  "model-lab": judge<LessonStepOf<"model-lab">, ModelWork>({
    response: modelWorkSchema,
    accepts: (_step, _value, work) => work !== null,
    refusal: (step, _value, work) => {
      if (!work) return invalid();
      if (!work.note) return reflection();
      return modelError(work.weight, step.model.mode) > 0.01
        ? new ApiError(
            422,
            "MODEL_ERROR",
            "模型与样例还有差距，试着调节参数或继续训练，再比较预测。",
          )
        : undefined;
    },
  }),
} satisfies { [K in LessonStepKind]: unknown };

/** The judge of a step, by its kind. The last line keeps this whole: a kind
 *  with no case here does not compile. */
export function judgeOf(step: LessonStep): AnyJudge {
  switch (step.kind) {
    case "reading":
      return activityJudges.reading;
    case "choice":
      return activityJudges.choice;
    case "cat-shapes":
      return activityJudges["cat-shapes"];
    case "geometry-lab":
      return activityJudges["geometry-lab"];
    case "balance-lab": return activityJudges["balance-lab"];
    case "model-lab":
      return activityJudges["model-lab"];
    default: {
      const unhandled: never = step;
      return unhandled;
    }
  }
}
