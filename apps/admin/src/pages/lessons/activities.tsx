import { balanceActivity } from "@island/contracts";
import type { ComponentType, ReactNode } from "react";
import {
  lessonStepKinds,
  readingDemos,
  solidFacts,
  solidKinds,
  type GeometryTask,
  type LessonStep,
  type LessonStepKind,
  type LessonStepOf,
  type ModelTask,
  type ReadingDemo,
  type SolidKind,
} from "@island/contracts";

// How the console edits and describes each kind of lesson step. A lesson may
// hold any kind in `lessonStepKinds`; for each there is an entry here, and
// a kind the lesson schema knows and this table does not will not compile
// (at `stepEditors`, and at the two switches below).

/** What every step has, whoever edits it: the words the other fields hang on. */
export type StepBase = Pick<LessonStep, "id" | "title" | "text">;

export type StepEditor<K extends LessonStepKind> = {
  /** The option in the menu of types. */
  label: string;
  /** A first step of this kind that keeps the words a step of another kind had. */
  create(base: StepBase): LessonStepOf<K>;
  /** The inputs only this kind has; draws nothing when the words are all
   *  there is. */
  Fields: ComponentType<{
    step: LessonStepOf<K>;
    onChange: (step: LessonStepOf<K>) => void;
  }>;
  /** What the step will ask of the learner, for the preview. */
  summary(step: LessonStepOf<K>): ReactNode;
};

/** The built-in pictures a reading step can show, as the console names them. */
const pictureNames: Record<ReadingDemo, string> = {
  "cat-parts": "小猫部件（可以拆开再组合）",
};
const none = "-";

const reading: StepEditor<"reading"> = {
  label: "阅读与观察",
  create: (base) => ({ ...base, kind: "reading" }),
  Fields: ({ step, onChange }) => (
    <label>
      图示（可选）
      <select
        value={step.demo ?? none}
        onChange={(e) => {
          const { demo: _before, ...rest } = step;
          onChange(
            e.target.value === none
              ? rest
              : { ...rest, demo: e.target.value as ReadingDemo },
          );
        }}
      >
        <option value={none}>只有文字</option>
        {readingDemos.map((demo) => (
          <option key={demo} value={demo}>
            {pictureNames[demo]}
          </option>
        ))}
      </select>
    </label>
  ),
  summary: (step) =>
    step.demo ? `阅读文字，配「${pictureNames[step.demo]}」图示。` : "阅读文字。",
};

const choice: StepEditor<"choice"> = {
  label: "单选活动",
  create: (base) => ({
    ...base,
    kind: "choice",
    options: ["选项一", "选项二"],
    correctIndex: 0,
  }),
  Fields: ({ step, onChange }) => (
    <>
      <label>
        选项（每行一个，2–6 个）
        <textarea
          rows={4}
          value={step.options.join("\n")}
          onChange={(e) => onChange({ ...step, options: e.target.value.split("\n") })}
        />
      </label>
      <label>
        正确选项
        <select
          value={step.correctIndex}
          onChange={(e) => onChange({ ...step, correctIndex: Number(e.target.value) })}
        >
          {step.options.map((o, j) => (
            <option key={j} value={j}>
              {j + 1}. {o}
            </option>
          ))}
        </select>
      </label>
    </>
  ),
  summary: (step) => (
    <ul>
      {step.options.map((o, j) => (
        <li key={j}>{o}</li>
      ))}
    </ul>
  ),
};

const catShapes: StepEditor<"cat-shapes"> = {
  label: "小猫形状创作",
  create: (base) => ({ ...base, kind: "cat-shapes" }),
  Fields: () => null,
  summary: () => (
    <p>互动：调节小猫头宽、选择配色、记录一句发现。完成时需要填写发现。</p>
  ),
};

const geometryLab: StepEditor<"geometry-lab"> = {
  label: "三维几何实验",
  create: (base) => ({ ...base, kind: "geometry-lab", geometry: { mode: "observe" } }),
  Fields: ({ step, onChange }) => (
    <>
      <label>
        实验重点
        <select
          value={step.geometry.mode}
          onChange={(e) => {
            const mode = e.target.value as GeometryTask["mode"];
            onChange({
              ...step,
              geometry: {
                mode,
                ...(mode === "parameters"
                  ? {
                      target: step.geometry.target ?? {
                        solid: "cone",
                        height: 2.6,
                        size: 0.9,
                      },
                    }
                  : {}),
              },
            });
          }}
        >
          <option value="observe">观察形体</option>
          <option value="formation">形成动画</option>
          <option value="features">特征识别</option>
          <option value="parameters">匹配目标参数</option>
        </select>
      </label>
      {step.geometry.target && (
        <>
          <label>
            目标形体
            <select
              value={step.geometry.target.solid}
              onChange={(e) =>
                onChange({
                  ...step,
                  geometry: {
                    ...step.geometry,
                    target: {
                      ...step.geometry.target!,
                      solid: e.target.value as SolidKind,
                    },
                  },
                })
              }
            >
              {solidKinds.map((k) => (
                <option key={k} value={k}>
                  {solidFacts[k].name}
                </option>
              ))}
            </select>
          </label>
          <label>
            目标高
            <input
              type="number"
              min={0.8}
              max={3.2}
              step={0.1}
              value={step.geometry.target.height}
              onChange={(e) =>
                onChange({
                  ...step,
                  geometry: {
                    ...step.geometry,
                    target: { ...step.geometry.target!, height: Number(e.target.value) },
                  },
                })
              }
            />
          </label>
          <label>
            目标底面大小（圆为半径，多边形为边长）
            <input
              type="number"
              min={0.6}
              max={2}
              step={0.1}
              value={step.geometry.target.size}
              onChange={(e) =>
                onChange({
                  ...step,
                  geometry: {
                    ...step.geometry,
                    target: { ...step.geometry.target!, size: Number(e.target.value) },
                  },
                })
              }
            />
          </label>
        </>
      )}
    </>
  ),
  summary: (step) => (
    <p>
      三维几何实验 · {step.geometry.mode}{" "}
      {step.geometry.target &&
        `· 目标：${solidFacts[step.geometry.target.solid].name}，高 ${step.geometry.target.height}，底面大小 ${step.geometry.target.size}`}
    </p>
  ),
};

const balanceLab:StepEditor<"balance-lab">={
 label:balanceActivity.label,
 create:base=>({...base,kind:balanceActivity.kind,balance:{...balanceActivity.initial}}),
 Fields:({step,onChange})=><>{(["mass","arm"] as const).map(k=><label key={k}>{k==="mass"?"左边重量":"离支点距离"}<select value={step.balance[k]} onChange={e=>onChange({...step,balance:{...step.balance,[k]:Number(e.target.value)}})}>{[1,2,3,4,5,6].map(n=><option key={n}>{n}</option>)}</select></label>)}</>,
 summary:step=><p>左边 {step.balance.mass} 份，距离 {step.balance.arm} 格。试着调平右边。</p>
};
const modelLab: StepEditor<"model-lab"> = {
  label: "模型训练实验",
  create: (base) => ({ ...base, kind: "model-lab", model: { mode: "train" } }),
  Fields: ({ step, onChange }) => (
    <label>
      实验类型
      <select
        value={step.model.mode}
        onChange={(e) =>
          onChange({ ...step, model: { mode: e.target.value as ModelTask["mode"] } })
        }
      >
        <option value="train">从样例训练</option>
        <option value="adapt">继续训练适应新样例</option>
      </select>
    </label>
  ),
  summary: (step) => (
    <p>
      小模型实验 ·{" "}
      {step.model.mode === "train" ? "从样例训练" : "继续训练适应新样例"} ·
      训练误差需小于等于 0.01，并记录发现。
    </p>
  ),
};

/** One editor per kind of step. The type makes a kind without an editor a
 *  compile error: add a kind to the lesson schema, and this table will not
 *  build until it has an entry. */
export const stepEditors = {
  reading,
  choice,
  "cat-shapes": catShapes,
  "geometry-lab": geometryLab,
  "model-lab": modelLab,
  "balance-lab":balanceLab,
} satisfies { [K in LessonStepKind]: StepEditor<K> };

/** The menu of types, in the order the lesson schema lists them. */
export const stepTypeOptions = lessonStepKinds.map((kind) => ({
  kind,
  label: stepEditors[kind].label,
}));

/** A step of another kind that keeps the words this one had. */
export function stepOfKind(kind: LessonStepKind, step: LessonStep): LessonStep {
  const { id, title, text } = step;
  const base = { id, title, text };
  switch (kind) {
    case "reading":
      return reading.create(base);
    case "choice":
      return choice.create(base);
    case "cat-shapes":
      return catShapes.create(base);
    case "geometry-lab":
      return geometryLab.create(base);
    case "balance-lab":
      return balanceLab.create(base);
    case "model-lab":
      return modelLab.create(base);
    default: {
      const unhandled: never = kind;
      return unhandled;
    }
  }
}

/** The inputs of whichever kind a step is. */
export function StepFields({
  step,
  onChange,
}: {
  step: LessonStep;
  onChange: (step: LessonStep) => void;
}) {
  switch (step.kind) {
    case "reading":
      return <reading.Fields step={step} onChange={onChange} />;
    case "choice":
      return <choice.Fields step={step} onChange={onChange} />;
    case "cat-shapes":
      return null;
    case "geometry-lab":
      return <geometryLab.Fields step={step} onChange={onChange} />;
    case "balance-lab":
      return <balanceLab.Fields step={step} onChange={onChange} />;
    case "model-lab":
      return <modelLab.Fields step={step} onChange={onChange} />;
    default: {
      const unhandled: never = step;
      return unhandled;
    }
  }
}

/** What a step will ask of the learner. */
export function StepSummary({ step }: { step: LessonStep }) {
  switch (step.kind) {
    case "reading":
      return reading.summary(step);
    case "choice":
      return choice.summary(step);
    case "cat-shapes":
      return catShapes.summary(step);
    case "geometry-lab":
      return geometryLab.summary(step);
    case "balance-lab":
      return balanceLab.summary(step);
    case "model-lab":
      return modelLab.summary(step);
    default: {
      const unhandled: never = step;
      return unhandled;
    }
  }
}
