import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { Book, BookChapter } from "@island/contracts";
import { listAssets } from "../api";
import {
  listBooks,
  publishBook,
  retireBook,
  saveBook,
  type ContentItem,
} from "../api";

const blank = (): Book => ({
  id: "",
  title: "",
  author: "",
  note: "",
  chapters: [{ id: "c1", title: "第一章", lines: [""] }],
});

/** A book that reads by PDF may be stored without `chapters`; its schema
 *  fills in an empty list, and so does the console. */
const withChapters = (book: Book): Book => ({
  ...book,
  chapters: book.chapters ?? [],
});

export default function Books() {
  const { id } = useParams();
  return id === undefined ? <BookList /> : <BookEditor id={id} />;
}

function StatusBadge({ item }: { item: ContentItem<unknown> }) {
  return (
    <span className={`badge ${item.status}`}>
      {item.status === "published"
        ? `已发布 v${item.published_version ?? "?"}`
        : item.status === "retired"
          ? "已下架"
          : "草稿"}
    </span>
  );
}

function BookList() {
  const [items, setItems] = useState<ContentItem<Book>[] | null>(null),
    [error, setError] = useState("");
  const load = () =>
    listBooks()
      .then(setItems)
      .catch((e) => setError(e instanceof Error ? e.message : "读取失败"));
  useEffect(() => {
    void load();
  }, []);
  return (
    <>
      <header className="page-head">
        <h2>书籍</h2>
        <Link className="button" to="/books/new">
          新书
        </Link>
      </header>
      {error && <p className="error">{error}</p>}
      {!items ? (
        <p className="muted">正在读取…</p>
      ) : items.length === 0 ? (
        <p className="muted">还没有配置过书。内置书目始终可用。</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>书名</th>
              <th>id</th>
              <th>章节</th>
              <th>状态</th>
              <th>最近更新</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id}>
                <td>
                  <Link to={`/books/${item.id}`}>{item.definition.title}</Link>
                </td>
                <td className="mono">{item.id}</td>
                <td>{withChapters(item.definition).chapters.length}</td>
                <td>
                  <StatusBadge item={item} />
                </td>
                <td>{new Date(item.updated_at).toLocaleString("zh-CN")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function BookEditor({ id }: { id: string }) {
  const navigate = useNavigate();
  const [pdfAssets, setPdfAssets] = useState<
    Awaited<ReturnType<typeof listAssets>>
  >([]),
    [book, setBook] = useState<Book>(blank),
    [isNew, setIsNew] = useState(id === "new"),
    [item, setItem] = useState<ContentItem<Book> | null>(null),
    [message, setMessage] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    void listAssets()
      .then((all) => setPdfAssets(all.filter((a) => a.mime.includes("pdf"))))
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (id === "new") return;
    void listBooks()
      .then((items) => {
        const found = items.find((i) => i.id === id);
        if (!found) {
          setError("找不到这本书，可能已被删除。");
          return;
        }
        setItem(found);
        setBook(withChapters(found.definition));
        setIsNew(false);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "读取失败"));
  }, [id]);
  const set = (patch: Partial<Book>) => setBook((b) => ({ ...b, ...patch }));
  const setChapter = (index: number, patch: Partial<BookChapter>) =>
    setBook((b) => ({
      ...b,
      chapters: b.chapters.map((c, i) => (i === index ? { ...c, ...patch } : c)),
    }));
  const save = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await saveBook(book);
      setMessage("草稿已保存。");
      if (isNew) {
        setIsNew(false);
        navigate(`/books/${book.id}`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy(false);
    }
  };
  const act = async (fn: () => Promise<unknown>, note: string) => {
    setBusy(true);
    setError("");
    try {
      await saveBook(book);
      await fn();
      setMessage(note);
      const items = await listBooks();
      setItem(items.find((i) => i.id === book.id) ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <header className="page-head">
        <h2>{isNew ? "新书" : `编辑：${book.title || id}`}</h2>
        <div className="row-actions">
          <Link className="button" to="/books">
            返回列表
          </Link>
          {item && item.status === "published" && (
            <button
              disabled={busy}
              onClick={() => void act(() => retireBook(book.id), "已下架。")}
            >
              下架
            </button>
          )}
          {item && (
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                void act(() => publishBook(book.id), "已发布新版本。")
              }
            >
              发布
            </button>
          )}
          <button className="primary" disabled={busy || !book.id} onClick={() => void save()}>
            保存草稿
          </button>
        </div>
      </header>
      {item && (
        <p className="meta-line">
          <StatusBadge item={item} /> · 草稿版本 v{item.latest_version} ·{" "}
          {new Date(item.updated_at).toLocaleString("zh-CN")}
        </p>
      )}
      {error && <p className="error">{error}</p>}
      {message && <p className="ok">{message}</p>}
      <div className="form-grid">
        <label>
          id（小写字母、数字、连字符）
          <input
            value={book.id}
            disabled={!isNew}
            onChange={(e) => set({ id: e.target.value })}
            placeholder="如 tangshi-sanbai"
          />
        </label>
        <label>
          书名
          <input value={book.title} onChange={(e) => set({ title: e.target.value })} />
        </label>
        <label>
          作者
          <input value={book.author} onChange={(e) => set({ author: e.target.value })} />
        </label>
        <label>
          一句话简介
          <input value={book.note} onChange={(e) => set({ note: e.target.value })} />
        </label>
        <label className="wide">
          PDF 整本书（选了以后按页阅读，可以不写章节）
          <select
            value={book.pdf ?? ""}
            onChange={(e) => set({ pdf: e.target.value || undefined })}
          >
            <option value="">不用 PDF（文字章节）</option>
            {pdfAssets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.filename}（{Math.round(a.bytes / 1024)}KB）
              </option>
            ))}
          </select>
        </label>
      </div>
      <h3>章节</h3>
      {book.chapters.map((chapter, i) => (
        <fieldset key={i}>
          <legend>{chapter.title || `第 ${i + 1} 章`}</legend>
          <div className="form-grid">
            <label>
              章节标题
              <input
                value={chapter.title}
                onChange={(e) => setChapter(i, { title: e.target.value })}
              />
            </label>
            <label className="wide">
              内容（每行一句）
              <textarea
                rows={4}
                value={chapter.lines.join("\n")}
                onChange={(e) =>
                  setChapter(i, {
                    lines: e.target.value.split("\n").map((l) => l || " "),
                  })
                }
              />
            </label>
          </div>
          <details>
            <summary>配图 / 视频</summary>
            {(chapter.media ?? []).map((m, j) => (
              <div className="form-grid" key={j}>
                <label>
                  类型
                  <select
                    value={m.type}
                    onChange={(e) =>
                      setChapter(i, {
                        media: chapter.media?.map((x, k) =>
                          k === j ? { ...x, type: e.target.value as "image" | "video" } : x,
                        ),
                      })
                    }
                  >
                    <option value="image">图片</option>
                    <option value="video">视频</option>
                  </select>
                </label>
                <label>
                  地址
                  <input
                    value={m.url}
                    onChange={(e) =>
                      setChapter(i, {
                        media: chapter.media?.map((x, k) =>
                          k === j ? { ...x, url: e.target.value } : x,
                        ),
                      })
                    }
                  />
                </label>
                <label>
                  说明
                  <input
                    value={m.caption ?? ""}
                    onChange={(e) =>
                      setChapter(i, {
                        media: chapter.media?.map((x, k) =>
                          k === j ? { ...x, caption: e.target.value } : x,
                        ),
                      })
                    }
                  />
                </label>
                <button
                  className="inline-remove"
                  onClick={() =>
                    setChapter(i, {
                      media: chapter.media?.filter((_, k) => k !== j),
                    })
                  }
                >
                  移除
                </button>
              </div>
            ))}
            <button
              onClick={() =>
                setChapter(i, {
                  media: [...(chapter.media ?? []), { type: "image", url: "" }],
                })
              }
            >
              添加配图 / 视频
            </button>
          </details>
          {book.chapters.length > 1 && (
            <button
              className="inline-remove"
              onClick={() =>
                set({ chapters: book.chapters.filter((_, k) => k !== i) })
              }
            >
              删除本章
            </button>
          )}
        </fieldset>
      ))}
      <button
        onClick={() =>
          set({
            chapters: [
              ...book.chapters,
              {
                id: `c${book.chapters.length + 1}`,
                title: `第 ${book.chapters.length + 1} 章`,
                lines: [""],
              },
            ],
          })
        }
      >
        添加章节
      </button>
    </>
  );
}
