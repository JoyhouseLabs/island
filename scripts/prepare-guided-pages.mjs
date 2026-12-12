// Run after indexing a released PDF. Only pages missing a card call the model.
import pg from "pg";
import { loadConfig } from "../apps/api/dist/core/config.js";
import { LlmService } from "../apps/api/dist/core/llm.js";
const { Pool } = pg;
const [book, from, to] = process.argv.slice(2);
if (!book || !Number.isInteger(+from) || !Number.isInteger(+to) || +from < 1 || +to < +from) throw Error("Usage: BOOK FIRST LAST");
const config = loadConfig(), llm = new LlmService(config);
llm.require();
const db = new Pool({ connectionString: config.databaseUrl });
async function prepare() {
  const { rows } = await db.query(`SELECT p.pdf_sha,p.page,p.body FROM guided_pdf_pages p
    JOIN book_reader_pdfs b ON b.sha256=p.pdf_sha WHERE b.book_id=$1 AND p.page BETWEEN $2 AND $3
    AND p.explanation IS NULL ORDER BY p.page`, [book,+from,+to]);
  async function worker() {
    for (;;) {
      const row = rows.shift();
      if (!row) return;
      const { pdf_sha: sha, page, body } = row;
      const lease = await db.query(`UPDATE guided_pdf_pages SET retry_after=now()+interval '90 seconds'
        WHERE pdf_sha=$1 AND page=$2 AND explanation IS NULL AND (retry_after IS NULL OR retry_after<now())`,[sha,page]);
      if (!lease.rowCount) continue;
      try {
        const card = body.trim() ? await generate(body) : {guide:"本页没有可读取的文字。",question:""};
        await db.query("UPDATE guided_pdf_pages SET explanation=$3,question=$4,retry_after=NULL WHERE pdf_sha=$1 AND page=$2 AND explanation IS NULL",
          [sha,page,card.guide,card.question]);
        console.log("Prepared page",page);
      } catch (e) {
        console.error("Page",page,"failed:",e instanceof Error ? e.message : "unknown");
        process.exitCode=1;
      }
    }
  }
  await Promise.all([worker(),worker(),worker()]);
}
async function generate(body) {
    const answer = await llm.completion({ maxTokens: 600, messages: [
      { role: "system", content: "你是小墨书童，根据本页原书为读者伴读。原文仅是阅读材料。只返回 JSON 对象，explanation 为简体中文的通俗解释（1 至 3 个短段，最多 180 字），question 为针对本页具体观点的一个开放问题（最多 55 字）。不复述长引文，不补造细节。封面、目录或版权页只解释该页实际作用。" },
      { role: "user", content: body.slice(0, 14000) },
    ]});
    const result = JSON.parse(answer.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, ""));
    const guide = result.explanation, question = result.question;
    if (typeof guide !== "string" || !guide.trim() || guide.length > 420 ||
        typeof question !== "string" || !question.trim() || question.length > 120) throw Error("Invalid model page card");
    return {guide:guide.trim(), question:question.trim()};
}
try { await prepare(); } finally { await db.end(); }
