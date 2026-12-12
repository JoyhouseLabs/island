/**
 * Study on the server: which question an animal asks, and whether the
 * answer was right. Both are decided here and nowhere else — the browser is
 * told the question, and later whether it was right, and that is all.
 *
 * This file holds the rules; `study.service.ts` talks to the database.
 */
import { createHash } from "node:crypto";
import {
  arithmeticResult,
  classicHasEvenLines,
  classicTexts,
  courseItem,
  courseStep,
  recitePhrases,
  shapeNameIds,
  shapeNames,
  studyFingerprint,
  studyItemSchema,
  studyIssues,
  STUDY_RULES,
  type CourseStep,
  type ShapeFigure,
  type StudyAnswer,
  type StudyCourseId,
  type StudyItem,
  type StudyKind,
  type StudyLevel,
} from "@island/contracts";

/** Terms no question may contain: scary or adult subjects, contact
 *  details, links, and promises the island cannot keep. */
const BLOCKED =
  /血|死|杀|毒|色情|枪|爆炸|自残|自杀|姓名|住址|地址|学校|电话|手机|微信|密码|红包|转账|付款|支付|链接|http|www\.|扫码|奖励|送给你|任务/;

/** Whether some text says something no question may say. */
export function studyBlocked(text: string): boolean {
  return BLOCKED.test(text);
}

/** A short name for one question by what it asks and what it answers (see
 *  studyFingerprint). The same question has the same name in every theme,
 *  however it is stored. */
export function studyItemKey(item: unknown): string {
  return studyFingerprint(item as StudyItem, (text) =>
    createHash("sha256").update(text).digest("base64url").slice(0, 16),
  );
}

/** A theme as the console keeps it and as it is published: its own fields
 *  and its questions, answers included. */
export type StudyPack = {
  id: string;
  title: string;
  kind: StudyKind;
  level: StudyLevel;
  blurb?: string;
  /** Species that ask from this pack; empty means every animal may. */
  species: string[];
  questions: StudyItem[];
};

/** Everything a player could see of one question, as a plain string: this is
 *  what the block list is checked against. */
export function studyVisibleText(item: StudyItem): string {
  if (item.kind === "arithmetic") return item.story;
  if (item.kind === "recite")
    return [
      item.mode === "next" ? item.given.text : item.anchor.text,
      item.answer.text,
      ...item.wrong.map((w) => w.text),
    ].join("\n");
  return item.prompt;
}

/** How many options a question has as it stands. A named shape draws its
 *  options from the fixed list, so it needs none stored. */
export function studyOptionCount(item: StudyItem): number {
  if (item.kind === "shape" && item.ask === "name") return STUDY_RULES.options;
  const wrong = item.kind === "arithmetic" ? item.wrong ?? [] : item.wrong;
  return 1 + wrong.length;
}

/** Whether a question may be asked as it is: well formed by the shared
 *  rules, with enough options, and saying nothing it may not. Returns the
 *  first reason why not, or null.
 *
 *  Takes anything and never throws. It guards every route that reads a
 *  question — the island's above all — so a value that is not a well-formed
 *  question is refused ("invalid"), never crashed on. */
export function studyRefusal(raw: unknown): string | null {
  const parsed = studyItemSchema.safeParse(raw);
  if (!parsed.success) return "invalid";
  const item: StudyItem = parsed.data;
  const issue = studyIssues(item)[0];
  if (issue) return issue;
  // "What comes next?" steps through the book four characters at a time;
  // a book of uneven lines could not be stepped through that way.
  if (item.kind === "recite" && item.mode === "next" && !classicHasEvenLines(item.source))
    return "uneven_lines";
  if (studyBlocked(studyVisibleText(item))) return "blocked_term";
  if (studyOptionCount(item) < STUDY_RULES.options) return "too_few_options";
  return null;
}

/** Whether a pack may be asked of a given animal. */
export function packAsksTo(pack: StudyPack, species: string): boolean {
  return pack.species.length === 0 || pack.species.includes(species);
}

/** A course step as the recite question the island already knows how to ask. */
export function courseQuestion(source: StudyCourseId, index: number): StudyItem | null {
  const step: CourseStep | null = courseStep(source, index);
  return step ? courseItem(step) : null;
}

/** A question the animal may ask now. `asked` is every question this
 *  person was asked lately, and one of them is not asked again whatever
 *  theme it is filed under — to the child it is the same question. Among the
 *  rest the choice is uniform over questions, so each is equally likely
 *  however big its theme is. */
export function chooseQuestion(
  packs: StudyPack[],
  species: string,
  asked: readonly unknown[],
  random: () => number = Math.random,
): { pack: StudyPack; index: number; item: StudyItem } | null {
  const lately = new Set(asked.map(studyItemKey));
  const eligible: { pack: StudyPack; index: number; item: StudyItem }[] = [];
  for (const pack of packs)
    if (packAsksTo(pack, species))
      pack.questions.forEach((item, index) => {
        if (!lately.has(studyItemKey(item)) && studyRefusal(item) === null)
          eligible.push({ pack, index, item });
      });
  if (!eligible.length) return null;
  return eligible[Math.floor(random() * eligible.length)]!;
}

/** Whether what the player chose is the right option. Compared as the plain
 *  values they are: the option shown is the option kept. */
export function studyIsCorrect(key: StudyAnswer, chosen: StudyAnswer): boolean {
  return typeof key === typeof chosen && key === chosen;
}

/* ------------------------------ what the animal says ------------------------------ */

const praise = [
  "答对啦！",
  "没错，正是这个！",
  "真厉害，一下就想到了！",
  "对啦对啦，你真棒！",
];
const comfort = [
  "差一点点，没关系。",
  "再想想看，你可以的。",
  "这次没答对，下次一定行。",
  "不要紧，我们记住它就好。",
];

const classicTitle = (source: string) => (source === "qianziwen" ? "《千字文》" : "这本书");

/** How many straight sides the drawing has, counted from its corners: a
 *  circle has none. */
export function studySideCount(figure: ShapeFigure): number {
  return figure.type === "circle" ? 0 : figure.points.length;
}

/** How one kind of question states its right answer, in one short line
 *  without a full stop: the caller ends the sentence.
 *
 *  Worked out from the question itself — the sum is added up again, the
 *  sides are counted again, the line is looked up in the book again — and
 *  not read from the stored answer. So even a question that slipped past
 *  the checks with a wrong answer is not repeated to the child as fact. */
export function studyExplanation(item: StudyItem): string {
  if (item.kind === "arithmetic") {
    const sign = item.op === "add" ? "+" : item.op === "sub" ? "−" : "×";
    return `${item.a} ${sign} ${item.b} = ${arithmeticResult(item.op, item.a, item.b)}`;
  }
  if (item.kind === "recite") {
    // The line that really follows in the book, wherever the given line is.
    if (item.mode === "next") {
      const book = classicTexts[item.source] ?? [];
      const given = recitePhrases(item.given.text);
      const joined = book.join("");
      const at = joined.indexOf(given.join(""));
      // The same number of phrases again, straight after the given ones.
      const after =
        at < 0 ? [] : book.slice(at / 4 + given.length, at / 4 + given.length * 2);
      return after.length
        ? `「${item.given.text}」的下一句是「${after.join("，")}」`
        : `「${item.given.text}」是最后一句`;
    }
    return `「${item.answer.text}」写在${classicTitle(item.source)}里`;
  }
  const sides = studySideCount(item.figure);
  if (item.ask === "name") {
    const name = shapeNameIds.find((n) => shapeNames[n].sides === sides && n === item.name);
    return name ? `这是${shapeNames[name].label}` : `它有 ${sides} 条边`;
  }
  return sides === 0
    ? "圆是一条弯弯的线围成的，没有直直的边，也没有尖尖的角"
    : `顺着边数一圈，一共 ${sides} 个`;
}

/** What the animal says after an answer: a fixed word of praise or comfort,
 *  then the right answer so the child learns it either way. Nothing here is
 *  generated, so the child is not kept waiting and no invented sentence can
 *  reach them. */
export function studyRemark(
  item: StudyItem,
  correct: boolean,
  random: () => number = Math.random,
): string {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
  return correct
    ? `${pick(praise)}${studyExplanation(item)}。`
    : `${pick(comfort)}${studyExplanation(item)}。`;
}

/** Why the animal has a question for the child just now. */
export function studyGreeting(random: () => number = Math.random): string {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
  return pick([
    "我最近在读一本书，考考你！",
    "等等，我想到一道题。",
    "你来得正好，我有一样东西想问你。",
    "玩累了的话，猜个谜语怎么样？",
  ]);
}
