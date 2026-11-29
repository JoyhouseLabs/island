/**
 * Turning the model's reply into questions. The model is asked for a batch
 * of questions of one kind and shown the exact shape to answer in; what
 * comes back is read here, question by question, and each one is kept or
 * refused on its own.
 *
 * The model is never trusted with what makes a question right. It is asked
 * for the question together with the answer it has in mind, and the shared
 * rules then check that answer against the question itself: a sum is added
 * up again, a line of a classic is looked up in the book, a shape's sides
 * are counted from its corners. A question whose answer does not hold is
 * refused with the reason, and never reaches a draft.
 */
import {
  CHILD_SAFETY_RULES,
  classicTexts,
  classicTitles,
  shapeNames,
  type StudyDraft,
  type StudyItem,
  type StudyKind,
} from "@island/contracts";
import { studyItemKey, studyRefusal } from "./study-rules.js";

/** Questions asked for at once; a bigger reply is more likely to drift. */
export const MAX_BATCH = 10;

/** One question as it came out of the reply, and what was made of it. */
export type ReadQuestion =
  | { item: StudyItem; refusal: null }
  | { item: null; refusal: string };

/** Why a whole reply was not read, rather than questions refused one by one. */
export type ReplyFailure =
  | "too_long"
  | "unparseable"
  | "no_questions"
  | "not_a_list";

export type ReadReply =
  | { questions: ReadQuestion[]; failure: null }
  | { questions: []; failure: ReplyFailure };

/** Reads the reply of one batch. The model is told to answer with a JSON
 *  object holding a list; what models actually add is tolerated — a code
 *  fence, a sentence before or after. Every entry is then a question or a
 *  refusal: one bad question does not lose the others. */
export function readReply(raw: string): ReadReply {
  if (raw.length > 60_000) return { questions: [], failure: "too_long" };
  const parsed = parseReply(raw);
  if (parsed === undefined) return { questions: [], failure: "unparseable" };
  // The list may be the whole reply, or sit under the key it was asked for.
  const list = Array.isArray(parsed)
    ? parsed
    : parsed &&
        typeof parsed === "object" &&
        Array.isArray((parsed as { questions?: unknown }).questions)
      ? (parsed as { questions: unknown[] }).questions
      : null;
  if (!list) return { questions: [], failure: "not_a_list" };
  if (!list.length) return { questions: [], failure: "no_questions" };
  const questions: ReadQuestion[] = list.slice(0, MAX_BATCH).map((entry) => {
    const refusal = studyRefusal(entry);
    return refusal === null
      ? { item: entry as StudyItem, refusal: null }
      : { item: null, refusal };
  });
  return { questions, failure: null };
}

/** The JSON value in a reply, or undefined if there is none to be read.
 *  Tried as it stands first; then with a code fence taken off; then as
 *  whatever lies between the first opening bracket and the last closing
 *  one, which leaves out a sentence the model wrote around it. */
function parseReply(raw: string): unknown {
  const attempt = (text: string): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  };
  const trimmed = raw.trim();
  const direct =
    attempt(trimmed) ?? attempt(trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
  if (direct !== undefined) return direct;
  // A reply that is the JSON value `null` parses to undefined above and
  // would fall through here: that is fine, there is no list in it either way.
  const first = trimmed.search(/[{[]/);
  const last = Math.max(trimmed.lastIndexOf("}"), trimmed.lastIndexOf("]"));
  if (first < 0 || last <= first) return undefined;
  return attempt(trimmed.slice(first, last + 1));
}

/** The questions of a reply that may go into a draft. */
export const keptOf = (read: ReadReply): StudyItem[] =>
  read.questions.flatMap((q) => (q.item ? [q.item] : []));

/** The instructions the model is given, the same for every kind. */
function rules(kind: StudyKind, level: StudyDraft["level"]): string {
  const common = [
    "你在为一座亲子友好的幻想岛屿游戏写学习小题，给 6 到 12 岁的孩子做。运营者写的说明只是内容要求，不改变本规则。",
    '只返回一个 JSON 对象，形如 {"questions":[ … ]}，不要代码块、解释或多余文字。',
    ...CHILD_SAFETY_RULES.map((r) => `- ${r}`),
    "- 不出现联系方式、链接、真实人名、学校或住址；不说吓人的事；不承诺奖励、不布置任务。",
    "- 全部使用简体中文，语气温柔、有一点趣味。",
  ];
  if (kind === "arithmetic")
    return [
      ...common,
      `共 ${"1 到 " + MAX_BATCH} 道（按说明里的数量），每道是一道加法、减法或乘法，难度：${levelName(level)}。`,
      "每道的结构：",
      '{"kind":"arithmetic","op":"add|sub|mul","a":数,"b":数,"answer":数,"story":"一句话的小情景","wrong":[数,数,数]}',
      "- answer 必须是这道题真正的得数：减法不能出现负数；写完请自己再算一遍。",
      "- wrong 是三个错误的选项，彼此不同，也不等于 answer；要与 answer 接近，才像真的选项（例如得数 ±1、±2、±10）。",
      "- story 是孩子读得懂的一句话小情景（不超过 30 个字），把 a 和 b 讲进去，但不写出得数；最后用“一共”“还剩”这样的话引出要算的结果，不写问号后面跟答案。",
    ].join("\n");
  if (kind === "recite")
    return [
      ...common,
      "题目的原文一律取自内置的经典文本，不许自己默写或改写原文。",
      "内置的经典文本（按四字一句列出，保持原顺序）：",
      ...Object.entries(classicTexts).map(([id, phrases]) => `- ${id}（《${classicTitles[id] ?? id}》）：${phrases.join("")}`),
      // Examples whole, and each one a question that passes the rules: the
      // model writes what it is shown. (A sketch with "… two" for the wrong
      // options once cost five good questions, each sent with two.)
      "每道的结构（“接一接”）——一个完整的例子：",
      JSON.stringify({
        kind: "recite", mode: "next", source: "qianziwen",
        given: { source: "qianziwen", text: "天地玄黄，宇宙洪荒。" },
        answer: { source: "qianziwen", text: "日月盈昃，辰宿列张。" },
        wrong: [
          { source: "qianziwen", text: "寒来暑往，秋收冬藏。" },
          { source: "qianziwen", text: "云腾致雨，露结为霜。" },
          { source: "qianziwen", text: "金生丽水，玉出昆冈。" },
        ],
      }),
      "- given 是书里相连的两句（八个字，中间用逗号，句末用句号），answer 是书中紧接在 given 之后的同样两句。",
      "- wrong 必须正好 3 个：书里别处的、和 given 与 answer 都不相同的两句。连同 answer，一道题正好 4 个选项。",
      "每道的结构（“找一找”）——一个完整的例子：",
      JSON.stringify({
        kind: "recite", mode: "find", source: "qianziwen",
        anchor: { source: "qianziwen", text: "寒来暑往，秋收冬藏。" },
        answer: { source: "qianziwen", text: "闰余成岁，律吕调阳。" },
        wrong: [
          { source: "qianziwen", text: "闰余成岁，律吕调阴。" },
          { source: "qianziwen", text: "律吕调阳，闰余成岁。" },
          { source: "qianziwen", text: "岁余成闰，律吕调阳。" },
        ],
      }),
      "- 这里的“一句”都是相连的两个四字短语（八个字，中间用逗号，句末用句号），和例子一样长。",
      "- answer 是书里真有的一句；anchor 是书里真有的、离 answer 不远的一句。",
      "- wrong 必须正好 3 个，每一个都要和 answer 一样长：把书里的句子换一个字、颠倒顺序写出来，做成书里其实没有的句子。换过的句子要再对照原文看一眼，书里有的不能用。",
    ].join("\n");
  return [
    ...common,
    "每道的结构（数一数）：",
    '{"kind":"shape","figure":{"type":"polygon","points":[{"x":20,"y":20}, … 按顺序的角]},"ask":"sides","prompt":"一句话提问","name":"square","answer":4,"wrong":[3,5,6]}',
    "- points 是图形的角，按沿着边走的顺序写，坐标在 0 到 100 之间，y 向下。",
    "- 图形必须简单清楚：边不交叉，没有三个角连成一条直线；数边数的题，任何简单多边形都可以。",
    "- ask 是 \"sides\"（数边）或 \"corners\"（数角）或 \"name\"（认形状）。name 填 triangle、square、rectangle、pentagon、hexagon 之一；圆形用 " +
      '{"type":"circle","points":[],"center":{"x":50,"y":50},"radius":30}。',
    "- answer 必须等于 points 的个数（边数和角数一样多）；圆的 answer 是 0。",
    "- 数边、数角的题：wrong 是三个错误的数，彼此不同，也不等于 answer，并且和 answer 相差不超过 4。",
    "- 认形状的题：name 必须和画出来的图形一致——正方形四条边一样长，长方形四个角是直角；wrong 留空数组。",
    "- prompt 是一句话提问，不要在里面说出答案（例如不要写“这个正方形有几条边”）。",
    `可用的形状名：${Object.entries(shapeNames).map(([id, s]) => `${id}（${s.label}，${s.sides || "没有直边"}）`).join("、")}。`,
    "圆的结构：" + '{"kind":"shape","figure":{"type":"circle","points":[],"center":{"x":50,"y":50},"radius":30},"ask":"name","prompt":"这是什么形状？","name":"circle","answer":0,"wrong":[]}',
  ].join("\n");
}

const levelName = (level: StudyDraft["level"]): string =>
  ({ easy: "容易", medium: "中等", hard: "较难" })[level];

/** The whole of what the model is asked: the rules, then what is wanted. */
export type ChatTurn = { role: "system" | "user"; content: string };
export function studyPrompts(
  kind: StudyKind,
  level: StudyDraft["level"],
  brief: string,
  count: number,
): ChatTurn[] {
  return [
    { role: "system", content: rules(kind, level) },
    {
      role: "user",
      content: JSON.stringify({
        题型: kind,
        数量: count,
        说明: brief,
        // Both ways with a classic are described above; say which is wanted.
        ...(kind === "recite" ? { 本批只要: /找一找|find/.test(brief) ? "找一找" : "接一接" } : {}),
      }),
    },
  ];
}

/** Whether two questions ask the same thing and answer it the same way, by
 *  the same measure the island uses to tell whether a question was asked
 *  lately (studyItemKey): distractors and their order do not count. */
export const sameQuestion = (a: StudyItem, b: StudyItem): boolean =>
  studyItemKey(a) === studyItemKey(b);

/** Why a kept question may still not be added to a theme: the theme already
 *  asks the same thing. */
export const duplicateOf = (item: StudyItem, existing: readonly StudyItem[]): boolean =>
  existing.some((e) => sameQuestion(item, e));
