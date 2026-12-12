import type { CompanionObservation, RegisteredCard } from "@island/contracts";
import { ApiError } from "../core/errors.js";

const leafCard: RegisteredCard = {
  code: "XM-001",
  title: "观察叶序",
  source: "观察卡 XM-001 · 第 1 版",
  evidence:
    "沿同一根枝条找叶子长出的节。一个节上长着相对的两片叶，叫对生；每个节只长一片叶，叫互生。",
  guide:
    "先找到叶片连着枝条的位置，再比较连续几个节。只看一对挨得很近的叶片，很容易把不同节上的叶子看成一对。",
  question: "你看到的两片叶，是从同一个节长出来的吗？",
};

const cards = new Map([[leafCard.code, leafCard]]);
export function registeredCard(code: unknown): RegisteredCard | null {
  return typeof code === "string" ? cards.get(code) ?? null : null;
}

export function observation(
  card: RegisteredCard | null,
  book: CompanionObservation,
): CompanionObservation {
  if (!card) return book;
  return {
    kind: "card",
    objectId: card.code,
    source: card.source,
    title: card.title,
    guide: card.guide,
    question: card.question,
  };
}

export type DisplayScreen = { kind: "guide" | "question"; text: string };
export function resolveScreen(
  input: unknown,
  guide: string,
  question: string,
): DisplayScreen | undefined {
  if (input === undefined) return;
  const { kind, text } = (input ?? {}) as Partial<DisplayScreen>;
  const full = kind === "guide" ? guide : kind === "question" ? question : "";
  if (
    !kind ||
    typeof text !== "string" ||
    !text.trim() ||
    text.length > 256 ||
    !full.trim().replace(/\s+/g, " ").includes(text)
  ) {
    throw new ApiError(
      409,
      "SCREEN_CHANGED",
      "眼镜内容已更新，请重新打开对话。",
    );
  }
  return { kind, text };
}
