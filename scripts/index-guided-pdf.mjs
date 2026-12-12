// Run locally with the reader PDF and pipe the result to the production import.
// The import checks the digest against the released copy before storing any text.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import pg from "pg";
const [mode, book, filename] = process.argv.slice(2);
if (mode === "extract" && book && filename) {
  const bytes = readFileSync(resolve(filename));
  const sha = createHash("sha256").update(bytes).digest("hex");
  const raw = execFileSync("pdftotext", ["-enc", "UTF-8", "-", "-"], { input: bytes, encoding: "utf8", maxBuffer: 32 << 20 });
  const pages = raw.split("\f");
  if (pages.at(-1) === "") pages.pop();
  process.stdout.write(JSON.stringify({ book, sha, pages: pages.map(p => p.trim()) }));
} else if (mode === "import" && book) {
  const input = JSON.parse(readFileSync(0, "utf8"));
  if (input.book !== book || !Array.isArray(input.pages) || !input.pages.length || input.pages.length > 20000 ||
      !input.pages.every(p => typeof p === "string")) throw Error("Invalid reader page index");
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    const result = await db.query(`INSERT INTO guided_pdf_pages(pdf_sha,page,page_count,body)
      SELECT b.sha256,p.n,cardinality($3::text[]),p.body FROM book_reader_pdfs b
      CROSS JOIN unnest($3::text[]) WITH ORDINALITY p(body,n)
      WHERE b.book_id=$1 AND b.sha256=$2
      ON CONFLICT (pdf_sha,page) DO UPDATE SET body=excluded.body,page_count=excluded.page_count,
        explanation=CASE WHEN guided_pdf_pages.body=excluded.body THEN guided_pdf_pages.explanation END,
        question=CASE WHEN guided_pdf_pages.body=excluded.body THEN guided_pdf_pages.question END`,
      [book,input.sha,input.pages]);
    if (result.rowCount !== input.pages.length) throw Error("Reader PDF digest mismatch");
    console.log("Indexed",result.rowCount,"reader pages");
  } finally { await db.end(); }
} else throw Error("Usage: extract BOOK FILE or import BOOK (JSON from stdin)");
