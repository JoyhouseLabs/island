import pg from "pg";
import { studyDraftSchema } from "../apps/api/node_modules/@island/contracts/dist/index.js";
import { draftFaults } from "../apps/api/dist/learning/study/admin.js";
import { studyItemKey } from "../apps/api/dist/learning/study/rules.js";

const passage = (text) => ({ source: "qianziwen", text });
const distractors = ["尺璧非宝，寸阴是竞。", "川流不息，渊澄取映。", "外受傅训，入奉母仪。"];
const polygon = (...points) => ({ type: "polygon", points: points.map(([x, y]) => ({ x, y })) });
const circle = { type: "circle", points: [], center: { x: 50, y: 50 }, radius: 31 };
const themes = [
  {
    id: "island-primer",
    title: "千字文 · 接一接",
    kind: "recite",
    level: "medium",
    questions: [
      ["天地玄黄，宇宙洪荒。", "日月盈昃，辰宿列张。"],
      ["寒来暑往，秋收冬藏。", "闰余成岁，律吕调阳。"],
      ["云腾致雨，露结为霜。", "金生丽水，玉出昆冈。"],
      ["金生丽水，玉出昆冈。", "剑号巨阙，珠称夜光。"],
      ["海咸河淡，鳞潜羽翔。", "龙师火帝，鸟官人皇。"],
      ["鸣凤在竹，白驹食场。", "化被草木，赖及万方。"],
    ].map(([given, answer]) => ({
      kind: "recite", mode: "next", source: "qianziwen",
      given: passage(given), answer: passage(answer), wrong: distractors.map(passage),
    })),
  },
  {
    id: "island-arithmetic",
    title: "算一算 · 岛上的收获",
    kind: "arithmetic",
    level: "easy",
    questions: [
      ["add", 4, 3, 7, "我捡了 4 片黄叶和 3 片红叶。", [6, 8, 9]],
      ["add", 8, 5, 13, "先飞来 8 只蝴蝶，又飞来 5 只。", [12, 14, 15]],
      ["add", 9, 6, 15, "花圃里开了 9 朵粉花和 6 朵白花。", [13, 14, 16]],
      ["sub", 9, 4, 5, "松鼠捡到 9 颗松果，吃掉了 4 颗。", [4, 6, 7]],
      ["sub", 14, 6, 8, "篮里有 14 颗浆果，拿出 6 颗。", [6, 7, 9]],
      ["mul", 3, 4, 12, "种了 3 行小苗，每行有 4 棵。", [7, 10, 16]],
      ["mul", 5, 6, 30, "有 5 个花盆，每个种了 6 颗种子。", [25, 32, 36]],
    ].map(([op, a, b, answer, story, wrong]) => ({ kind: "arithmetic", op, a, b, answer, story, wrong })),
  },
  {
    id: "island-shapes",
    title: "认图形 · 数边和角",
    kind: "shape",
    level: "easy",
    questions: [
      {
        figure: polygon([50, 18], [84, 76], [16, 76]),
        ask: "corners", prompt: "点一点，这个图形有几个角？", answer: 3, wrong: [2, 4, 5],
      },
      {
        figure: polygon([20, 20], [80, 20], [80, 80], [20, 80]),
        ask: "sides", prompt: "数一数，这个图形有几条直边？", answer: 4, wrong: [3, 5, 6],
      },
      {
        figure: polygon([18, 32], [84, 32], [84, 72], [18, 72]),
        ask: "name", prompt: "这个图形叫什么？", name: "rectangle", answer: 4, wrong: [],
      },
      {
        figure: polygon([50, 15], [85, 42], [72, 82], [28, 82], [15, 42]),
        ask: "sides", prompt: "沿着外边转一圈，数到了几条直边？", answer: 5, wrong: [3, 4, 6],
      },
      {
        figure: circle, ask: "name", prompt: "你认识这个图形吗？", name: "circle", answer: 0, wrong: [],
      },
    ].map((question) => ({ kind: "shape", ...question })),
  },
].map((theme) => studyDraftSchema.parse(theme));

const questionKeys = new Set();
for (const theme of themes) {
  const faults = draftFaults(theme);
  if (faults.length) throw new Error(`${theme.id}: ${JSON.stringify(faults)}`);
  for (const question of theme.questions) {
    const key = studyItemKey(question);
    if (questionKeys.has(key)) throw new Error(`Duplicate question in ${theme.id}`);
    questionKeys.add(key);
  }
}
console.log(`Validated ${themes.length} starter themes and ${questionKeys.size} questions.`);
if (process.argv.includes("--check")) process.exit(0);
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const client = await pool.connect();
try {
  await client.query("BEGIN");
  for (const theme of themes) {
    // Re-running the release must preserve the operator's edits and status.
    await client.query(
      `WITH created AS (
         INSERT INTO study_themes(id, status, latest_version, draft)
         VALUES ($1, 'published', 1, $2::jsonb) ON CONFLICT (id) DO NOTHING
         RETURNING id, latest_version, draft
       )
       INSERT INTO study_versions(theme_id, version, definition)
       SELECT id, latest_version, draft FROM created`,
      [theme.id, JSON.stringify(theme)],
    );
  }
  await client.query("COMMIT");
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  client.release();
  await pool.end();
}
