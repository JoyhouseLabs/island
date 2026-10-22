import type {
  TrainingActivity,
  TrainingAnswer,
  TrainingAssessment,
  TrainingProgram,
  TrainingTask,
  SolidKind,
} from "@island/contracts";

export interface ActivityDefinition extends Omit<TrainingActivity, "hints"> {
  hints: string[];
  expected: Record<string, string>;
}
export interface ProgramDefinition {
  program: TrainingProgram;
  variants: Record<string, ActivityDefinition[]>;
}
const task = (
  id: string,
  title: string,
  objective: string,
  kind: TrainingTask["kind"],
  stage: TrainingTask["stage"],
  minutes = 10,
): TrainingTask => ({ id, title, objective, kind, stage, minutes });
const studentTasks = [
  task(
    "observe",
    "起点：形体侦探",
    "根据底面与顶点辨认形体",
    "geometry",
    "baseline",
  ),
  task("height", "从底面到顶点", "区分垂直高度与斜棱", "geometry", "practice"),
  task(
    "invariance",
    "改变一个参数",
    "预测并验证不变的结构",
    "geometry",
    "practice",
  ),
  task(
    "reconstruct",
    "复现目标模型",
    "用形体、高度和大小复现目标",
    "geometry",
    "practice",
  ),
  task(
    "transfer",
    "小岛观景塔",
    "为塔顶与支撑选择合适部件",
    "geometry",
    "transfer",
  ),
  task(
    "independent",
    "独立展示",
    "在新模型上识别特征并完成约束",
    "geometry",
    "independent",
  ),
];
const adultTasks = [
  task(
    "goal",
    "选一个小目标",
    "选择愿意练习的回应动作",
    "scenario",
    "baseline",
    5,
  ),
  task("facts", "事实还是解释", "区分观察与推测", "scenario", "practice", 5),
  task(
    "options",
    "留出选择空间",
    "比较两种回应方式",
    "scenario",
    "practice",
    5,
  ),
  task(
    "expression",
    "把需求说清楚",
    "尝试事实、需求和具体请求",
    "scenario",
    "practice",
    5,
  ),
  task(
    "action",
    "一次微小尝试",
    "自主选择现实行动或虚构练习",
    "scenario",
    "transfer",
    5,
  ),
  task(
    "reflection",
    "回顾与下一步",
    "决定保留、调整或暂停练习",
    "scenario",
    "reflection",
    5,
  ),
];
const q = (
  id: string,
  skill: string,
  prompt: string,
  options: [string, string][],
) => ({
  id,
  skill,
  prompt,
  options: options.map(([id, text]) => ({ id, text })),
});
const names: Record<SolidKind, string> = {
  cone: "圆锥",
  cylinder: "圆柱",
  "square-pyramid": "四棱锥",
  "triangular-pyramid": "三棱锥",
};
function geometry(t: TrainingTask, n: number): ActivityDefinition {
  const solid: SolidKind = (
    ["cone", "square-pyramid", "triangular-pyramid", "cylinder"] as const
  )[n % 4]!;
  const model = {
    solid,
    height: [1.8, 2.4, 2.8, 1.4][n % 4]!,
    size: [1.2, 0.8, 1.6, 1][n % 4]!,
  };
  const base: ActivityDefinition = {
    task: t,
    variantId: `${t.id}-v1-${n}`,
    model,
    introduction:
      "可以切换平面图与三维观察。模型颜色不影响判断，学习记录只评价这次任务。",
    questions: [],
    expected: {},
    formation: false,
    adjustable: false,
    explanationRequired: true,
    hints: [
      "先看看底面是什么形状，再看看有没有顶点。",
      "高是与底面垂直的线段，斜边通常不垂直底面。",
      "每次只改一个参数，比较改变前后的结构。",
    ],
  };
  if (t.id === "observe" || t.id === "independent") {
    base.questions.push(
      q(
        "shape",
        "solid-features",
        "图中的形体是哪一种？",
        Object.entries(names),
      ),
    );
    base.expected.shape = solid;
    base.questions.push(
      q("feature", "solid-features", "哪条特征与它相符？", [
        ["cone", "一个圆形底面、一个顶点"],
        ["cylinder", "两个一样大的平行圆形底面，没有顶点"],
        ["square-pyramid", "一个四边形底面、四个三角形侧面"],
        ["triangular-pyramid", "一个三角形底面、三个三角形侧面"],
      ]),
    );
    base.expected.feature = solid;
  }
  if (t.id === "height" || t.id === "independent") {
    base.formation = t.id === "height";
    base.questions.push(
      q("height", "height-vs-slant", "图中的 A、B 两条线，哪一条表示高？", [
        ["a", "A：底面到顶部的垂直线"],
        ["b", "B：沿侧面倾斜的线"],
      ]),
    );
    base.expected.height = "a";
    base.hints = [
      "试着寻找与底面成直角的线段。",
      "沿侧面倾斜的线与垂直底面的高不同。",
    ];
  }
  if (t.id === "invariance") {
    base.adjustable = true;
    base.introduction =
      "先预测：只改变高度，底面形状和顶点数会变吗？再调整滑块验证。可以先写下预测，验证后补充你的观察。";
    base.questions.push(
      q("invariant", "parameter-invariance", "只改变高度时，哪项保持不变？", [
        ["structure", "底面形状与顶点数"],
        ["height", "高度数值"],
        ["appearance", "所有外观尺寸"],
      ]),
    );
    base.expected.invariant = "structure";
  }
  if (t.id === "reconstruct" || t.id === "independent") {
    base.target = { ...model };
    base.model = { solid: "cylinder", height: 1, size: 0.6 };
    base.adjustable = true;
    // Independent feature questions refer to the target, not the learner's editable model.
    if (t.id === "independent")
      base.introduction =
        "先辨认目标图的形体与特征，再把你的模型调成目标。最后记录依据。目标数值是任务约束，不算提示。";
    else
      base.introduction =
        "把模型调整为目标形体与参数。高度与底面大小允许误差 0.051；圆形的大小表示半径，多边形表示底边长。";
    base.hints = [
      "先核对形体，再比较高度，最后比较底面大小。",
      "数值目标可以直接用输入框填写，不必精细拖动。",
    ];
  }
  if (t.id === "transfer") {
    base.model = { solid: "cone", height: model.height, size: model.size };
    base.introduction =
      n % 2 === 0
        ? "为观景塔选一个收尖的塔顶和两端一样宽的圆形支撑。选择部件后，说明它们为什么合适。"
        : "为小岛气象站选一个收尖的屋顶和两端一样宽的圆形支柱。材质和颜色由你想象。";
    base.questions.push(
      q("roof", "model-reconstruction", "哪种部件适合收尖的塔顶？", [
        ["cone", "圆锥"],
        ["square-pyramid", "四棱锥"],
        ["cylinder", "圆柱"],
      ]),
      q("support", "model-reconstruction", "哪种部件满足圆形且两端一样宽？", [
        ["cylinder", "圆柱"],
        ["cone", "圆锥"],
      ]),
    );
    base.expected = { roof: "cone|square-pyramid", support: "cylinder" };
    base.hints = ["收尖的屋顶可以有不止一种形状，支柱则需要两端同样宽。"];
  }
  // Rotate choice order across variants; the same finite variant retains its identity in reports.
  for (const question of base.questions)
    question.options = [
      ...question.options.slice(n % question.options.length),
      ...question.options.slice(0, n % question.options.length),
    ];
  return base;
}
function scenario(t: TrainingTask, n: number): ActivityDefinition {
  const message = n % 2 === 0;
  const context = message
    ? "虚构情境：你发出一条消息，两小时后还没有收到回复。"
    : "虚构情境：你在会议中讲了一句话，同事在你说完前开始说话。";
  const a: ActivityDefinition = {
    task: t,
    variantId: `${t.id}-v1-${n}`,
    introduction: `${context} 这是一项成年人的日常练习，你可以选择暂停，不需要分享私人经历。`,
    questions: [],
    expected: {},
    formation: false,
    adjustable: false,
    explanationRequired: false,
    hints: [
      "先描述能观察到的事情，再区分自己对它的解释。",
      "你可以澄清、表达需求、晚些回应或离开；不必强迫自己立刻平静。",
      "选择一个你愿意尝试的小动作，也可以继续用虚构情境练习。",
    ],
  };
  if (t.id === "goal")
    a.questions = [
      q("goal", "awareness", "这一次想练什么？", [
        ["clarify", "先核对事实"],
        ["pause", "回应前给自己一点空间"],
        ["boundary", "把自己的需求说清楚"],
        ["observe", "先看看例子，不分享经历"],
      ]),
    ];
  if (t.id === "facts") {
    a.questions = [
      q("fact", "fact-interpretation", "哪一句只描述可观察事实？", [
        [
          "observable",
          message ? "两小时还没有收到回复" : "我说完前，同事开始说话",
        ],
        ["motive", message ? "对方故意忽视我" : "同事故意不尊重我"],
      ]),
      q("alternative", "response-options", "还有什么可能？", [
        ["unknown", "原因还不确定，可以先澄清"],
        ["certain", "已经可以确定对方的动机"],
      ]),
    ];
    a.expected = { fact: "observable", alternative: "unknown" };
  }
  if (t.id === "options")
    a.questions = [
      q("first", "response-options", "你想先尝试哪个动作？", [
        ["pause", "稍后再回应"],
        ["ask", "询问情况"],
        ["need", "说明自己的需求"],
        ["leave", "结束这次交流"],
      ]),
      q("second", "response-options", "再保留一个不同的选择", [
        ["pause", "稍后再回应"],
        ["ask", "询问情况"],
        ["need", "说明自己的需求"],
        ["leave", "结束这次交流"],
      ]),
    ];
  if (t.id === "expression") {
    a.introduction += message
      ? " 示例：我还没收到回复；我需要确认安排；方便时请告诉我是否参加。"
      : " 示例：刚才我还没有说完；我希望把想法讲完整；请让我说完，再听你的意见。";
    a.questions = [
      q(
        "expression",
        "expression",
        "选择一种想练习的表达方式，可以在心里或纸上改写",
        [
          ["clear", "保留明确的请求"],
          ["gentle", "尝试更温和的说法"],
          ["firm", "尝试更坚定的界限"],
          ["example", "这次只阅读例子"],
        ],
      ),
    ];
  }
  if (t.id === "action")
    a.questions = [
      q("action", "response-options", "下一次的小行动由你决定", [
        ["clarify", "低风险场景中先澄清，再回应"],
        ["boundary", "准备一句需求表达"],
        ["fiction", "继续虚构情境，不安排现实任务"],
        ["pause", "暂时不安排"],
      ]),
    ];
  if (t.id === "reflection")
    a.questions = [
      q("useful", "reflection", "对这次练习的看法（可跳过）", [
        ["helpful", "有一部分想保留"],
        ["different", "想换一种方式"],
        ["unsure", "暂时说不清"],
        ["private", "不记录感受"],
      ]),
      q("next", "reflection", "下一步由你选择", [
        ["continue", "换一个情境再练"],
        ["change", "回到前面选策略"],
        ["pause", "先暂停"],
      ]),
    ];
  return a;
}
function definition(program: TrainingProgram): ProgramDefinition {
  return {
    program,
    variants: Object.fromEntries(
      program.tasks.map((t) => [
        t.id,
        Array.from({ length: 4 }, (_, n) =>
          program.audience === "student" ? geometry(t, n) : scenario(t, n),
        ),
      ]),
    ),
  };
}
export const programs: ProgramDefinition[] = [
  definition({
    id: "spatial-models-starter",
    version: 1,
    title: "空间几何与模型小工坊",
    audience: "student",
    description: "从形体特征到参数复现，用六次小实验练习观察、建模和解释。",
    boundary:
      "建议有基础阅读能力的学生与家长一起探索；尚未完成正式年级、课标对齐。每次约 10 分钟，可分段完成。",
    skills: [
      { id: "solid-features", title: "辨认形体特征" },
      { id: "height-vs-slant", title: "区分高与斜边" },
      { id: "parameter-invariance", title: "识别参数与不变量" },
      { id: "model-reconstruction", title: "按约束构造模型" },
    ],
    tasks: studentTasks,
  }),
  definition({
    id: "emotion-awareness-response",
    version: 1,
    title: "情绪觉察与回应练习",
    audience: "adult",
    description:
      "用六次低强度虚构练习，区分事实与解释，增加回应选择，练习表达需求。",
    boundary:
      "面向成年人，属于日常技能练习，不用于诊断或治疗。没有情绪分数，无需记录私人经历，可随时暂停。",
    skills: [
      { id: "awareness", title: "选择练习目标" },
      { id: "fact-interpretation", title: "区分事实与解释" },
      { id: "response-options", title: "保留回应选择" },
      { id: "expression", title: "练习表达需求" },
      { id: "reflection", title: "自主回顾" },
    ],
    tasks: adultTasks,
  }),
];

export function assess(
  activity: ActivityDefinition,
  answer: TrainingAnswer,
  supported: boolean,
  skip: boolean,
): TrainingAssessment {
  const evidence: TrainingAssessment["evidence"] = [];
  if (!skip) {
    for (const skill of new Set(activity.questions.map((q) => q.skill))) {
      const questions = activity.questions.filter((q) => q.skill === skill);
      const objective = questions.filter(
        (q) => activity.expected[q.id] !== undefined,
      );
      const ok = objective.every((q) =>
        activity.expected[q.id]!.split("|").includes(answer.choices[q.id]!),
      );
      const missed = objective.filter(
        (q) =>
          !activity.expected[q.id]!.split("|").includes(answer.choices[q.id]!),
      );
      const labels: Record<string, string> = {
        shape: "形体辨认",
        feature: "底面与顶点特征",
        height: "垂直底面的高度线",
        invariant: "改变参数后的不变量",
        roof: "收尖的塔顶",
        support: "两端同样宽的支撑",
        fact: "可观察的事实",
        alternative: "尚未确定的动机",
      };
      const reminder: Record<string, string> = {
        "solid-features": "先数底面与顶点，再比较形体。",
        "height-vs-slant": "高需要垂直底面，沿侧面的斜线不一定是高。",
        "parameter-invariance": "只改变尺寸时，底面形状和顶点数保持不变。",
        "model-reconstruction":
          "塔顶可以有多种收尖形状；圆形支撑需要两端一样宽。",
        "fact-interpretation": "原文能确认发生了什么，不能直接确认对方的动机。",
        "response-options": "可以先澄清，保留不止一种解释。",
      };
      evidence.push({
        skill,
        outcome: !objective.length
          ? "participated"
          : ok
            ? "demonstrated"
            : "revisit",
        detail: !objective.length
          ? "记录了你选择的练习方式，不作为能力或情绪评分。"
          : ok
            ? `这次已辨认：${objective.map((q) => labels[q.id] ?? q.prompt).join("、")}。`
            : `需要再看：${missed.map((q) => labels[q.id] ?? q.prompt).join("、")}。${reminder[skill] ?? "请对照本次任务约束。"}`,
      });
    }
    if (activity.target) {
      const ok =
        answer.solid === activity.target.solid &&
        Math.abs((answer.height ?? 0) - activity.target.height) <= 0.051 &&
        Math.abs((answer.size ?? 0) - activity.target.size) <= 0.051;
      const differences = [
        answer.solid !== activity.target.solid ? "形体种类还不匹配" : "",
        Math.abs((answer.height ?? 0) - activity.target.height) > 0.051
          ? `高度偏${(answer.height ?? 0) < activity.target.height ? "低" : "高"}`
          : "",
        Math.abs((answer.size ?? 0) - activity.target.size) > 0.051
          ? `底面大小偏${(answer.size ?? 0) < activity.target.size ? "小" : "大"}`
          : "",
      ].filter(Boolean);
      evidence.push({
        skill: "model-reconstruction",
        outcome: ok ? "demonstrated" : "revisit",
        detail: ok
          ? "形体与两个参数满足目标容差。"
          : `${differences.join("；")}。先调整其中一项，再核对目标。`,
      });
    }
  }
  const status = skip
    ? "skipped"
    : evidence.some((e) => e.outcome === "revisit")
      ? "revisit"
      : evidence.some((e) => e.outcome === "demonstrated")
        ? "demonstrated"
        : "participated";
  return {
    rubricVersion: "pilot-rules-2",
    status,
    evidence,
    assistance: supported ? "supported" : "independent",
    explanation: "not-assessed",
    summary:
      status === "skipped"
        ? "已跳过；不计作掌握证据。"
        : status === "revisit"
          ? "已保存这次尝试。先看引导，再换一个变式试试。"
          : status === "participated"
            ? "已记录你的选择。你可以继续、调整或暂停，没有情绪分数。"
            : `${supported ? "有提示" : "独立"}完成了这次结构化任务。文字解释仅保存供回顾，尚未评判解释质量。`,
  };
}
