import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { crossFileProblems, readLessons } from "./content.mjs";

// A lesson that passes the schema; each test changes what it is about.
const lesson = (patch: Record<string, unknown> = {}) => ({
  id: "abc",
  title: "测试课",
  description: "用来测试的一门课。",
  minutes: 5,
  trigger: "anywhere",
  prerequisite: null,
  steps: [{ id: "look", kind: "reading", title: "看一看", text: "读一读。" }],
  ...patch,
});
// A series id follows the same rule as a lesson id: at least two characters.
const series = (title: string, order: number) => ({ id: "set", title, order });
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "island-content-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});
const put = (name: string, body: unknown) =>
  writeFile(join(dir, name), typeof body === "string" ? body : JSON.stringify(body));
const names = (entries: { file: string }[]) => entries.map((e) => e.file);
const problemsOf = async () => (await readLessons(dir)).flatMap((e) => e.problems);

describe("the lesson files of the repository", () => {
  it("pass the check", async () => {
    const entries = await readLessons();
    expect(names(entries)).toContain("cat-shape-lab");
    expect(entries.flatMap((e) => e.problems)).toEqual([]);
    expect(crossFileProblems(entries)).toEqual([]);
  });
});

describe("reading lesson files", () => {
  it("reads the sound ones, sorted by name, with their lesson", async () => {
    await put("zz.json", lesson({ id: "zz" }));
    await put("aa.json", lesson({ id: "aa" }));
    const entries = await readLessons(dir);
    expect(names(entries)).toEqual(["aa", "zz"]);
    expect(entries.map((e) => e.lesson?.id)).toEqual(["aa", "zz"]);
    expect(await problemsOf()).toEqual([]);
  });
  it("wants the file named after the lesson", async () => {
    await put("one.json", lesson({ id: "two" }));
    expect(await problemsOf()).toEqual(["文件名是 one.json，课程编号却是 two；两处要一样。"]);
  });
  it("reports JSON that does not parse", async () => {
    await put("one.json", "{not json");
    const [entry] = await readLessons(dir);
    expect(entry.lesson).toBeNull();
    expect(entry.problems[0]).toMatch(/^不是合格的 JSON/);
  });
  it("reports what the schema rejects, and where", async () => {
    await put("one.json", { ...lesson(), minutes: 0 });
    const [entry] = await readLessons(dir);
    expect(entry.lesson).toBeNull();
    expect(entry.problems[0]).toMatch(/^minutes：/);
  });
  it("goes by the schema for what a lesson may say about itself", async () => {
    await put("one.json", lesson({ id: "one", prerequisite: "one" }));
    expect(await problemsOf()).toEqual([expect.stringMatching(/不能以前置任务引用自己/)]);
  });
});

describe("lessons that refer to each other", () => {
  it("want the prerequisite to be in the folder", async () => {
    await put("one.json", lesson({ id: "one", prerequisite: "missing" }));
    expect(crossFileProblems(await readLessons(dir))).toEqual([
      "one.json：前置课程 missing 不在 content/lessons 里。",
    ]);
  });
  it("want one name for a series", async () => {
    await put("one.json", { ...lesson({ id: "one" }), series: series("系列甲", 1) });
    await put("two.json", { ...lesson({ id: "two" }), series: series("系列乙", 2) });
    expect(crossFileProblems(await readLessons(dir))).toEqual([
      "two.json 与 one.json 对系列 set 的名称写得不一样。",
    ]);
  });
  it("do not put two lessons on the same place in a series", async () => {
    await put("one.json", { ...lesson({ id: "one" }), series: series("系列", 1) });
    await put("two.json", { ...lesson({ id: "two" }), series: series("系列", 1) });
    expect(crossFileProblems(await readLessons(dir))).toEqual([
      "two.json 与 one.json 在系列 set 里都是第 1 课。",
    ]);
  });
  it("accept a series whose lessons agree", async () => {
    await put("one.json", { ...lesson({ id: "one" }), series: series("系列", 1) });
    await put("two.json", {
      ...lesson({ id: "two", prerequisite: "one" }),
      series: series("系列", 2),
    });
    expect(crossFileProblems(await readLessons(dir))).toEqual([]);
  });
});
