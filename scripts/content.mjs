// The lessons kept in this repository: one JSON file per lesson under
// content/lessons. `check` validates them with the same rules the server and
// the console use, plus what only a set of files can get wrong (a prerequisite
// or a series that is not there, a series named two ways). `diff` compares
// them with a database, read-only, and says which lessons there are missing
// or differ from the files.
// Usage: node scripts/content.mjs check
//        node scripts/content.mjs diff <DATABASE_URL>
// Run `pnpm build:shared` first: the rules come from the built shared package.
import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { lessonSchema } from "../apps/api/node_modules/@island/contracts/dist/index.js";

const folder = join(dirname(fileURLToPath(import.meta.url)), "..", "content", "lessons");

/** The lessons on disk, each with whatever is wrong with it. */
export async function readLessons(dir = folder) {
  const names = (await readdir(dir)).filter((n) => n.endsWith(".json")).sort();
  return Promise.all(
    names.map(async (name) => {
      const file = basename(name, ".json");
      const problems = [];
      let lesson = null;
      let text;
      try {
        text = await readFile(join(dir, name), "utf8");
      } catch (e) {
        return { file, lesson, problems: [`读不到文件：${e.message}`] };
      }
      let raw;
      try {
        raw = JSON.parse(text);
      } catch (e) {
        return { file, lesson, problems: [`不是合格的 JSON：${e.message}`] };
      }
      const parsed = lessonSchema.safeParse(raw);
      if (!parsed.success) {
        const where = (p) => (p.length ? p.join(".") + "：" : "");
        return {
          file,
          lesson,
          problems: parsed.error.issues.slice(0, 5).map((i) => `${where(i.path)}${i.message}`),
        };
      }
      lesson = parsed.data;
      if (lesson.id !== file)
        problems.push(`文件名是 ${file}.json，课程编号却是 ${lesson.id}；两处要一样。`);
      return { file, lesson, problems };
    }),
  );
}

/** What is wrong across the set: references to lessons that are not there,
 *  and a series whose lessons disagree about its name or its order. */
export function crossFileProblems(entries) {
  const problems = [];
  const byId = new Map(entries.flatMap((e) => (e.lesson ? [[e.lesson.id, e]] : [])));
  const series = new Map();
  for (const { file, lesson } of entries) {
    if (!lesson) continue;
    if (lesson.prerequisite && !byId.has(lesson.prerequisite))
      problems.push(`${file}.json：前置课程 ${lesson.prerequisite} 不在 content/lessons 里。`);
    if (lesson.prerequisite === lesson.id)
      problems.push(`${file}.json：课程不能以自己为前置课程。`);
    if (!lesson.series) continue;
    const seen = series.get(lesson.series.id);
    if (!seen) {
      series.set(lesson.series.id, { file, series: lesson.series, orders: new Map() });
      continue;
    }
    for (const field of ["title", "description"])
      if (seen.series[field] !== lesson.series[field])
        problems.push(
          `${file}.json 与 ${seen.file}.json 对系列 ${lesson.series.id} 的${field === "title" ? "名称" : "介绍"}写得不一样。`,
        );
  }
  for (const [id, { orders }] of series)
    for (const { file, lesson } of entries)
      if (lesson?.series?.id === id) {
        const other = orders.get(lesson.series.order);
        if (other)
          problems.push(`${file}.json 与 ${other}.json 在系列 ${id} 里都是第 ${lesson.series.order} 课。`);
        orders.set(lesson.series.order, file);
      }
  return problems;
}

/** The lesson as one string, so two copies can be compared; both sides are
 *  read through the schema first, which puts their fields in one order. */
const canonical = (definition) => JSON.stringify(lessonSchema.parse(definition));

async function diff(databaseUrl) {
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const entries = await readLessons();
    const lines = [];
    for (const { file, lesson, problems } of entries) {
      if (!lesson) {
        lines.push(`${file}.json：文件不合规，没有比较（${problems[0]}）。`);
        continue;
      }
      const { rows } = await client.query(
        `SELECT i.status, i.latest_version, i.definition AS draft,
                (SELECT v.definition FROM content_versions v
                  WHERE v.item_id=i.id AND v.version=i.latest_version) AS published
           FROM content_items i WHERE i.id=$1 AND i.kind='lesson'`,
        [lesson.id],
      );
      const row = rows[0];
      if (!row) lines.push(`${file}.json：数据库里没有这门课。`);
      else {
        const same = (d) => {
          try {
            return canonical(d) === canonical(lesson);
          } catch {
            return false;
          }
        };
        const state = [
          `状态 ${row.status}，第 ${row.latest_version} 版`,
          same(row.draft) ? "草稿与文件一致" : "草稿与文件不同",
          row.published === null ? "没有已发布的版本" : same(row.published) ? "已发布的版本与文件一致" : "已发布的版本与文件不同",
        ];
        lines.push(`${file}.json：${state.join("，")}。`);
      }
    }
    return lines;
  } finally {
    await client.end();
  }
}

async function main() {
  const [command, argument] = process.argv.slice(2);
  if (command === "check") {
    const entries = await readLessons();
    const problems = entries.flatMap((e) => e.problems.map((p) => `${e.file}.json：${p}`));
    problems.push(...crossFileProblems(entries));
    const good = entries.filter((e) => !e.problems.length).length;
    for (const line of problems) console.error(`✗ ${line}`);
    console.log(
      problems.length
        ? `${good} 个课程文件合规，${problems.length} 处问题。`
        : `${good} 个课程文件合规。`,
    );
    return problems.length ? 1 : 0;
  }
  if (command === "diff") {
    if (!argument) {
      console.error("用法：node scripts/content.mjs diff <DATABASE_URL>（只读，不会写库）。");
      return 2;
    }
    for (const line of await diff(argument)) console.log(line);
    return 0;
  }
  console.log("用法：node scripts/content.mjs check | diff <DATABASE_URL>");
  return command ? 2 : 0;
}

// Only act as a command when run as one; a test imports the functions above.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exit(await main());
