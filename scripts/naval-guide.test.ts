import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  bookSchema,
  readingDirectory,
  readingPageRange,
} from "../open/packages/contracts/src/index";
const migration = readFileSync(
  new URL(
    "../packages/database/migrations/0041_naval_full_guide.sql",
    import.meta.url,
  ),
  "utf8",
);
function field(key: string) {
  return JSON.parse(migration.split("$" + key + "$")[1]!);
}
const original = field("sample");
const book = bookSchema.parse({
  id: "naval-reading",
  title: "纳瓦尔宝典",
  author: "编者",
  note: "",
  chapters: field("chapters"),
  passages: field("passages"),
});
const rows = book.passages!;
describe("纳瓦尔全书导读", () => {
  it("covers the source pages once in order, with stable legacy IDs and original questions", () => {
    expect(rows).toHaveLength(59);
    expect(rows[0]!.page).toBe(1);
    expect(rows.at(-1)!.endPage).toBe(240);
    rows.forEach((p, i) => {
      expect(p.page).toBe(i === 0 ? 1 : rows[i - 1]!.endPage! + 1);
      expect(p.text).toBeUndefined();
    });
    for (const p of original)
      expect(rows.find((row) => row.id === p.id)).toMatchObject(p);
    expect(new Set(rows.map((row) => row.question)).size).toBe(59);
  });
  it("supports groups, legacy single-page books and validation of page ranges", () => {
    expect(readingDirectory(rows).map((group) => group.name)).toEqual([
      "卷首",
      "第一章",
      "第二章",
      "第三章",
      "第四章",
      "第五章",
      "延伸阅读",
      "书后",
    ]);
    expect(readingPageRange(rows.at(-1)!)).toBe("231–240");
    expect(readingPageRange(original[0])).toBe("40");
    expect(
      bookSchema.safeParse({ ...book, passages: [{ ...rows[1], endPage: 1 }] })
        .success,
    ).toBe(false);
  });
});
