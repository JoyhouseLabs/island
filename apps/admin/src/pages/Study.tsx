import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import {
  shapeNames,
  studyKinds,
  studyLevels,
  type StudyDraft,
  type StudyItem,
  type StudyKind,
  type StudyLevel,
} from "@island/contracts";
import {
  generateStudy,
  listStudy,
  listStudyAttempts,
  publishStudy,
  retireStudy,
  saveStudy,
  type StudyAttempt,
  type StudyThemeItem,
} from "../api";

const kindNames: Record<StudyKind, string> = {
  arithmetic: "算一算（加减乘）",
  recite: "读一读（经典接句）",
  shape: "认图形（数边数角）",
};
const levelNames: Record<StudyLevel, string> = {
  easy: "容易",
  medium: "中等",
  hard: "较难",
};
/** Why a question may not be published, in words. */
const reasons: Record<string, string> = {
  invalid: "不是一道完整的题",
  answer_mismatch: "答案不对（重新算过，和填的答案不一样）",
  negative_difference: "减法算出了负数",
  duplicate_option: "有重复的选项",
  given_not_in_text: "题面这句不在原文里",
  answer_not_in_text: "答案这句不在原文里",
  not_next: "答案不是原文的下一句",
  wrong_in_text: "「错误」选项其实写在书里",
  unknown_source: "没有这本书的原文",
  uneven_lines: "这本书不是四字一句，不能出接句题",
  figure_incomplete: "图形没画完整",
  figure_bent: "图形的边交叉了，或有三个角连成一线",
  name_mismatch: "图形的名字和画出来的边数对不上",
  not_convex: "认形状的题，图形不能是凹的",
  not_a_square: "说它是正方形，但四条边不一样长",
  not_a_rectangle: "说它是长方形，但四个角不是直角",
  far_option: "有选项离答案太远",
  blocked_term: "含有不允许出现的词",
  too_few_options: "选项不够四个",
  duplicate: "和主题里已有的题重复",
  theme_full: "主题的题目已经满了",
};
const reason = (code: string) => reasons[code] ?? code;

/** A question as a person reads it: what is asked, then its answer. */
function questionText(item: StudyItem): string {
  if (item.kind === "arithmetic") {
    const sign = item.op === "add" ? "+" : item.op === "sub" ? "−" : "×";
    return `${item.story}　${item.a} ${sign} ${item.b} = ${item.answer}`;
  }
  if (item.kind === "recite")
    return item.mode === "next"
      ? `接下一句：「${item.given.text}」→「${item.answer.text}」`
      : `找一找（在「${item.anchor.text}」附近）：答案是「${item.answer.text}」`;
  const figure =
    item.figure.type === "circle"
      ? "圆"
      : `${item.figure.points.length} 条边的图形`;
  const asked =
    item.ask === "sides"
      ? `数边数，答案 ${item.answer}`
      : item.ask === "corners"
        ? `数角数，答案 ${item.answer}`
        : `认形状，答案是${item.name ? shapeNames[item.name].label : "（未填）"}`;
  return `${figure}　${item.prompt}　${asked}`;
}

/** A theme's draft as the console saves it; what is stored may be older. */
const blank = (id: string): StudyDraft => ({
  id,
  title: "",
  kind: "arithmetic",
  level: "easy",
  species: [],
  questions: [],
});

export default function Study() {
  const { id } = useParams();
  return id === undefined ? <StudyList /> : <StudyEditor id={id} />;
}

function StudyList() {
  const [items, setItems] = useState<StudyThemeItem[] | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    listStudy()
      .then((r) => setItems(r.themes))
      .catch((e) => setError(e instanceof Error ? e.message : "读取失败"));
  }, []);
  /** How many questions a theme's draft holds; a draft that is not shaped
   *  like one (an older save, say) is shown as empty rather than failing. */
  const questions = (item: StudyThemeItem) => {
    const list = (item.draft as { questions?: unknown } | null)?.questions;
    return Array.isArray(list) ? list.length : 0;
  };
  const field = <T,>(item: StudyThemeItem, name: string, fallback: T): T => {
    const value = (item.draft as Record<string, unknown> | null)?.[name];
    return value === undefined ? fallback : (value as T);
  };
  return (
    <>
      <header className="page-head">
        <h2>学习题库</h2>
        <Link className="button primary" to="/study/new">
          新主题
        </Link>
      </header>
      <p className="muted">
        岛上的动物会在被摸摸时，偶尔从这些主题里出一道小题。题目先放在草稿里，
        检查过了再发布；发布之后全岛的动物都会用。一道题的答案会被重新核对
        （算式重算、原文查书、边数按角点数），核对不过的不能发布。
      </p>
      {error && <p className="error">{error}</p>}
      {!items ? (
        <p className="muted">正在读取…</p>
      ) : items.length === 0 ? (
        <p className="muted">还没有主题。建一个主题，写几句说明，让 AI 生成一批题目试试。</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>主题</th>
              <th>题型</th>
              <th>难度</th>
              <th>题目</th>
              <th>待修</th>
              <th>状态</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id}>
                <td>
                  <Link to={`/study/${item.id}`}>
                    {field(item, "title", "") || item.id}
                  </Link>
                  <div className="meta-line mono">{item.id}</div>
                </td>
                <td>{kindNames[field(item, "kind", "arithmetic") ]}</td>
                <td>{levelNames[field(item, "level", "easy")]}</td>
                <td>{questions(item)}</td>
                <td>{item.faults.length ? item.faults.length : "—"}</td>
                <td>
                  <span className={`badge ${item.status}`}>
                    {item.status === "published"
                      ? `已发布 v${item.latestVersion}`
                      : item.status === "retired"
                        ? "已停用"
                        : "草稿"}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function StudyEditor({ id }: { id: string }) {
  const navigate = useNavigate();
  const [draft, setDraft] = useState<StudyDraft>(() => blank(id === "new" ? "" : id)),
    [isNew, setIsNew] = useState(id === "new"),
    [status, setStatus] = useState<StudyThemeItem["status"]>("draft"),
    [latest, setLatest] = useState(0),
    [faults, setFaults] = useState<{ index: number; reasons: string[] }[]>([]),
    [message, setMessage] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [brief, setBrief] = useState(""),
    [count, setCount] = useState(4),
    [last, setLast] = useState<Awaited<ReturnType<typeof generateStudy>> | null>(null),
    [attempts, setAttempts] = useState<StudyAttempt[] | null>(null);

  useEffect(() => {
    if (id === "new") return;
    void listStudy()
      .then((r) => {
        const found = r.themes.find((t) => t.id === id);
        if (!found) {
          setError("找不到这个主题。");
          return;
        }
        const next = { ...blank(id), ...(found.draft as Partial<StudyDraft>) };
        setDraft({ ...blank(id), ...next, questions: next.questions ?? [] });
        setStatus(found.status);
        setLatest(found.latestVersion);
        setFaults(found.faults);
        void listStudyAttempts(id)
          .then((a) => setAttempts(a.attempts))
          .catch(() => {});
      })
      .catch((e) => setError(e instanceof Error ? e.message : "读取失败"));
  }, [id]);

  const set = (patch: Partial<StudyDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const run = async (what: string, action: () => Promise<void>) => {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : `${what}失败`);
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run("保存", async () => {
      if (!draft.id) {
        setError("先给主题起一个编号（小写字母、数字和连字符）。");
        return;
      }
      const r = await saveStudy(draft);
      setFaults(r.faults);
      setMessage("草稿已保存。");
      if (isNew) navigate(`/study/${draft.id}`, { replace: true });
      setIsNew(false);
    });
  const publish = () =>
    run("发布", async () => {
      await saveStudy(draft);
      const r = await publishStudy(draft.id);
      setStatus("published");
      setLatest(r.version);
      setMessage(`已发布第 ${r.version} 版。全岛的动物现在会从「${draft.title}」里出题。`);
    });
  const retire = () =>
    run("停用", async () => {
      await retireStudy(draft.id);
      setStatus("retired");
      setMessage("已停用。这个主题的题目不再出现，题目和版本都还留着。");
    });
  const generate = () =>
    run("生成", async () => {
      const r = await generateStudy(draft.id, brief, count);
      setLast(r);
      // The server's draft has grown, and its faults with it: read it again.
      const again = await listStudy();
      const found = again.themes.find((t) => t.id === draft.id);
      if (found) {
        setDraft((d) => ({
          ...d,
          questions: (found.draft as StudyDraft).questions ?? [],
        }));
        setFaults(found.faults);
      }
      void listStudyAttempts(draft.id)
        .then((a) => setAttempts(a.attempts))
        .catch(() => {});
      const taken = r.added.length,
        turned = r.refusals.filter((f) => f.index >= 0).length;
      setMessage(
        r.failure
          ? "模型这次没有写出能用的题目。可以换个说法再试一次。"
          : `采纳了 ${taken} 道${turned ? `，退回 ${turned} 道（原因在下面）` : ""}。它们已经在草稿里，看过之后可以保存、发布。`,
      );
    });

  const faultOf = (index: number) => faults.find((f) => f.index === index);
  const shownFaults = faults.filter((f) => f.index >= 0 && f.index < draft.questions.length);

  return (
    <>
      <header className="page-head">
        <h2>{isNew ? "新主题" : draft.title || id}</h2>
        <Link className="button" to="/study">
          回到题库
        </Link>
      </header>
      <p className="meta-line">
        {isNew ? "还没有保存" : `状态：${status === "published" ? `已发布 v${latest}` : status === "retired" ? "已停用" : "草稿"}　·　草稿里 ${draft.questions.length} 道题`}
      </p>
      {message && <p className="ok">{message}</p>}
      {error && <p className="error">{error}</p>}

      <div className="cards">
        <section className="card">
          <h3>主题</h3>
          <label className="form-grid">
            编号
            <input
              value={draft.id}
              disabled={!isNew}
              placeholder="qianziwen-easy"
              onChange={(e) => set({ id: e.target.value.trim() })}
            />
          </label>
          <label className="form-grid">
            名字
            <input
              value={draft.title}
              placeholder="千字文 · 接一接"
              onChange={(e) => set({ title: e.target.value })}
            />
          </label>
          <label className="form-grid">
            题型
            <select
              value={draft.kind}
              onChange={(e) => set({ kind: e.target.value as StudyKind })}
            >
              {studyKinds.map((k) => (
                <option key={k} value={k}>
                  {kindNames[k]}
                </option>
              ))}
            </select>
          </label>
          <label className="form-grid">
            难度
            <select
              value={draft.level}
              onChange={(e) => set({ level: e.target.value as StudyLevel })}
            >
              {studyLevels.map((l) => (
                <option key={l} value={l}>
                  {levelNames[l]}
                </option>
              ))}
            </select>
          </label>
          <label className="form-grid">
            哪些动物出这个主题的题
            <input
              value={draft.species.join(", ")}
              placeholder="留空 = 所有动物"
              onChange={(e) =>
                set({
                  species: e.target.value
                    .split(/[,，、\s]+/)
                    .map((s) => s.trim())
                    .filter(Boolean),
                })
              }
            />
          </label>
          <p className="muted">动物的物种编号，用逗号分开，例如 fox, cat。</p>
          <div className="row-actions">
            <button className="button primary" disabled={busy || !draft.id} onClick={save}>
              保存草稿
            </button>
            <button disabled={busy || isNew || status === "retired"} onClick={publish}>
              发布
            </button>
            <button disabled={busy || isNew || status === "retired"} onClick={retire}>
              停用
            </button>
          </div>
        </section>

        <section className="card">
          <h3>用 AI 写一批</h3>
          <p className="muted">
            写清楚要什么样的题，模型会写出若干道。每一道的答案都会被重新核对，
            核对不过的会退回并写明原因；通过的放进草稿，等你看过了再发布。
          </p>
          <label className="form-grid">
            要求
            <textarea
              rows={3}
              value={brief}
              placeholder="20 以内的加法，讲小动物采果子的小故事"
              onChange={(e) => setBrief(e.target.value)}
            />
          </label>
          <label className="form-grid">
            写几道
            <input
              type="number"
              min={1}
              max={10}
              value={count}
              onChange={(e) => setCount(Math.max(1, Math.min(10, Number(e.target.value) || 1)))}
            />
          </label>
          <div className="row-actions">
            <button
              className="button primary"
              disabled={busy || isNew || !draft.id || brief.trim().length < 2}
              onClick={generate}
            >
              {busy ? "生成中…" : "AI 生成"}
            </button>
            {isNew && <span className="muted">先把主题保存成草稿，才能让 AI 往里写。</span>}
          </div>
          {last && (
            <div className="study-generated">
              <p>
                采纳 {last.added.length} 道，退回 {last.refusals.filter((f) => f.index >= 0).length} 道
                ，草稿里现在共 {last.questionsInDraft} 道。
              </p>
              {last.refusals.length > 0 && (
                <ul>
                  {last.refusals.map((f, i) => (
                    <li key={i}>
                      {f.index >= 0 ? `第 ${f.index + 1} 道：` : ""}
                      {reason(f.reason)}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>
      </div>

      <section className="card">
        <h3>题目（草稿）</h3>
        {draft.questions.length === 0 ? (
          <p className="muted">
            还没有题目。先保存主题，再在上面写一句要求，让 AI 写一批。
          </p>
        ) : (
          <ol className="study-questions">
            {draft.questions.map((item, i) => {
              const fault = faultOf(i);
              return (
                <li key={i} className={fault ? "has-fault" : ""}>
                  <span>{questionText(item)}</span>
                  {fault && <small>{fault.reasons.map(reason).join("；")}</small>}
                  <button
                    type="button"
                    className="inline-remove"
                    disabled={busy}
                    aria-label={`去掉第 ${i + 1} 道`}
                    onClick={() => set({ questions: draft.questions.filter((_, j) => j !== i) })}
                  >
                    去掉
                  </button>
                </li>
              );
            })}
          </ol>
        )}
        {shownFaults.length > 0 && (
          <p className="error">
            有 {shownFaults.length} 道题还不能发布，带着题号的都标了原因。把它们去掉之后就能发布。
          </p>
        )}
      </section>

      <section className="card">
        <h3>生成记录</h3>
        {!attempts ? (
          <p className="muted">{isNew ? "保存主题之后才会有记录。" : "正在读取…"}</p>
        ) : attempts.length === 0 ? (
          <p className="muted">还没有用 AI 生成过。</p>
        ) : (
          <ul className="study-attempts">
            {attempts.map((a) => (
              <li key={a.id}>
                <strong>{a.accepted} 道采纳</strong>
                {a.refused > 0 && `，${a.refused} 道退回`}
                {" · "}
                {new Date(a.createdAt).toLocaleString("zh-CN", { hour12: false })}
                <div className="muted">{a.brief}</div>
                {a.refusals.length > 0 && (
                  <ul>
                    {a.refusals.map((f, i) => (
                      <li key={i}>
                        {f.index >= 0 ? `第 ${f.index + 1} 道：` : ""}
                        {reason(f.reason)}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
