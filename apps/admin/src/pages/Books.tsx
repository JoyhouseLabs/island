import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import type { BookDraft, BookChapter } from "@island/contracts";
import {
  listAssets,
  listBooks,
  publishBook,
  retireBook,
  saveBook,
} from "../api";
import "./reading-workbench.css";
import { ReadingPassages } from "./ReadingPassages";
import { formatTime } from "../lib/format";
import { useContentEditor } from "../lib/useContentEditor";
import { useContentList } from "../lib/useContentList";
import { ContentEditorActions } from "../ui/ContentEditorActions";
import { EmptyState, ErrorNotice, Loading, OkNotice } from "../ui/Notices";
import { PageHead } from "../ui/PageHead";
import { StatusBadge } from "../ui/StatusBadge";
import { TableFrame } from "../ui/TableFrame";

const newChapter = (title: string): BookChapter => ({
  id: crypto.randomUUID(),
  title,
  lines: [""],
});

const blank = (): BookDraft => ({
  id: "",
  title: "",
  author: "",
  note: "",
  sharedOnShelf: true,
  chapters: [newChapter("第一章")],
});

/** A book that reads by PDF may be stored without `chapters`; its schema
 *  fills in an empty list, and so does the console. */
const withChapters = (book: BookDraft): BookDraft => ({
  ...book,
  chapters: book.chapters ?? [],
});

export default function Books() {
  const { id } = useParams();
  return id === undefined ? <BookList /> : <BookEditor key={id} id={id} />;
}

function BookList() {
  const { items, error } = useContentList(listBooks);
  return (
    <>
      <PageHead
        title="书籍"
        description="维护林间书屋和共读书架的书目。发布后，标记为「全岛共读」的书对所有玩家可见。"
        actions={
          <Link className="button" to="/books/new">
            新书
          </Link>
        }
      />
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {!items ? (
        <Loading />
      ) : items.length === 0 ? (
        <EmptyState>还没有书籍。可以先添加一本书。</EmptyState>
      ) : (
        <TableFrame>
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
                    <Link to={`/books/${item.id}`}>
                      {item.definition.title || item.id}
                    </Link>
                  </td>
                  <td className="mono">{item.id}</td>
                  <td>{withChapters(item.definition).chapters.length}</td>
                  <td>
                    <StatusBadge
                      status={item.status}
                      version={item.published_version}
                    />
                  </td>
                  <td>{formatTime(item.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableFrame>
      )}
    </>
  );
}

function BookEditor({ id }: { id: string }) {
  const [emptyBook] = useState(blank);
  const [panel, setPanel] = useState<"reading" | "book">();
  const [pdfAssets, setPdfAssets] = useState<
    Awaited<ReturnType<typeof listAssets>>
  >([]);
  useEffect(() => {
    void listAssets()
      .then((all) => setPdfAssets(all.filter((a) => a.mime.includes("pdf"))))
      .catch(() => {});
  }, []);
  const editor = useContentEditor<BookDraft>({
    id,
    blank: emptyBook,
    api: {
      list: listBooks,
      save: saveBook,
      publish: publishBook,
      retire: retireBook,
    },
    listPath: "/books",
    notFound: "找不到这本书，可能已被删除。",
    fromStored: withChapters,
  });
  const {
    definition: book,
    setDefinition: setBook,
    item,
    isNew,
    message,
    error,
  } = editor;
  const currentPanel =
    panel ?? (item?.definition.passages?.length ? "reading" : "book");
  const set = (patch: Partial<BookDraft>) =>
    setBook((b) => ({ ...b, ...patch }));
  const setChapter = (index: number, patch: Partial<BookChapter>) =>
    setBook((b) => ({
      ...b,
      chapters: b.chapters.map((c, i) =>
        i === index ? { ...c, ...patch } : c,
      ),
    }));
  return (
    <>
      <PageHead
        sticky
        title={isNew ? "新书" : `编辑：${book.title || id}`}
        meta={
          item && (
            <>
              <StatusBadge
                status={item.status}
                version={item.published_version}
              />{" "}
              · 草稿版本 v{item.latest_version} · {formatTime(item.updated_at)}
            </>
          )
        }
        actions={
          <ContentEditorActions
            backTo="/books"
            editor={editor}
            canSave={!!book.id}
          />
        }
      />

      {error && <ErrorNotice>{error}</ErrorNotice>}
      {message && <OkNotice>{message}</OkNotice>}
      <nav className="book-panels" aria-label="书籍编辑视图">
        <button
          aria-pressed={currentPanel === "reading"}
          onClick={() => setPanel("reading")}
        >
          精读工作台
        </button>
        <button
          aria-pressed={currentPanel === "book"}
          onClick={() => setPanel("book")}
        >
          书籍与章节
        </button>
      </nav>
      {currentPanel === "reading" && (
        <section>
          <ReadingPassages
            bookId={item?.id}
            passages={book.passages ?? []}
            design={book.readingDesign ?? {}}
            changeDesign={(key, value) =>
              setBook((b) => ({
                ...b,
                readingDesign: { ...b.readingDesign, [key]: value },
              }))
            }
            change={(passages) => set({ passages })}
          />
        </section>
      )}
      <section hidden={currentPanel !== "book"}>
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
            <input
              value={book.title ?? ""}
              onChange={(e) => set({ title: e.target.value })}
            />
          </label>
          <label>
            作者
            <input
              value={book.author ?? ""}
              onChange={(e) => set({ author: e.target.value })}
            />
          </label>
          <label>
            一句话简介
            <input
              value={book.note ?? ""}
              onChange={(e) => set({ note: e.target.value })}
            />
          </label>
          <label
            className="wide"
            style={{ flexDirection: "row", alignItems: "center" }}
          >
            <input
              type="checkbox"
              checked={book.sharedOnShelf ?? false}
              onChange={(e) => set({ sharedOnShelf: e.target.checked })}
            />
            发布后放上全岛共读书架
          </label>
          <label className="wide">
            提供给读者的 PDF（仅选择可发布的素材）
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

        <h3>读者书架的文字章节</h3>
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
                            k === j
                              ? {
                                  ...x,
                                  type: e.target.value as "image" | "video",
                                }
                              : x,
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
                    media: [
                      ...(chapter.media ?? []),
                      { type: "image", url: "" },
                    ],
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
                newChapter(`第 ${book.chapters.length + 1} 章`),
              ],
            })
          }
        >
          添加章节
        </button>
      </section>
    </>
  );
}
