import { useEffect, useState } from "react";
import { BookSourcePdf } from "./BookSourcePdf";
import {
  readingDirectory,
  readingPageRange,
  type ReadingPassage,
} from "@island/contracts";

function matches(p: ReadingPassage, query: string) {
  const term = query.trim().toLowerCase();
  if (/^\d+$/.test(term))
    return p.page <= Number(term) && Number(term) <= (p.endPage ?? p.page);
  return [p.source, p.title, p.guide, p.question].some((value) =>
    value.toLowerCase().includes(term),
  );
}


export function ReadingPassages({
  savedBookId,
  passages,
  change,
}: {
  savedBookId?: string;
  passages: ReadingPassage[];
  change: (rows: ReadingPassage[]) => void;
}) {
  const [selected, select] = useState("");
  const [query, search] = useState("");
  const [preview, setPreview] = useState(false);
  const [removed, setRemoved] = useState<{
    row: ReadingPassage;
    index: number;
  }>();
  const [localPdf, setLocalPdf] = useState("");
  useEffect(
    () => () => {
      if (localPdf) URL.revokeObjectURL(localPdf);
    },
    [localPdf],
  );
  const visible = passages.filter((row) => matches(row, query));
  const p = passages.find((row) => row.id === selected) ?? visible[0];
  const index = p ? passages.findIndex((row) => row.id === p.id) : -1;
  function edit(patch: Partial<ReadingPassage>) {
    change(
      passages.map((row) => (row.id === p?.id ? { ...row, ...patch } : row)),
    );
  }
  function move(destination: number) {
    if (!p || destination === index) return;
    const next = passages.filter((row) => row.id !== p.id);
    next.splice(destination, 0, p);
    change(next);
    select(p.id);
  }
  function insert(at: number) {
    const newRow: ReadingPassage = {
      id: crypto.randomUUID(),
      title: "",
      source: p?.source ?? "",
      page: p?.page ?? 1,
      guide: "",
      question: "",
    };
    const next = [...passages];
    next.splice(at, 0, newRow);
    change(next);
    search("");
    select(newRow.id);
    setPreview(false);
  }
  function chooseSearch(value: string) {
    search(value);
    select(passages.find((row) => matches(row, value))?.id ?? "");
  }
  return (
    <details open={passages.length > 0 || undefined}>
      <summary>精读段落（{passages.length}）</summary>
      <p>
        每段填写章节、PDF
        文件页码、导读和一个问题。按书的顺序维护，发布后手机与眼镜读取同一版。
      </p>
      <label>
        查找精读段落
        <input
          type="search"
          value={query}
          placeholder="输入章名、关键词或 PDF 页码"
          onChange={(e) => chooseSearch(e.target.value)}
        />
      </label>
      {visible.length > 0 && (
        <label>
          选择编辑段落
          <select value={p?.id ?? ""} onChange={(e) => select(e.target.value)}>
            {readingDirectory(passages).map((g) => {
              const entries = g.entries.filter(
                ({ passage }) =>
                  matches(passage, query) || passage.id === p?.id,
              );
              return (
                entries.length > 0 && (
                  <optgroup label={g.name} key={g.entries[0]!.passage.id}>
                    {entries.map(({ passage, number }) => (
                      <option key={passage.id} value={passage.id}>
                        {number}. {passage.source} · {passage.title || "新段落"}{" "}
                        · 第 {readingPageRange(passage)} 页
                      </option>
                    ))}
                  </optgroup>
                )
              );
            })}
          </select>
        </label>
      )}
      {query && !visible.length && (
        <p role="status">
          没有符合条件的段落。{" "}
          <button type="button" onClick={() => chooseSearch("")}>
            显示全部
          </button>
        </p>
      )}
      {removed && (
        <p role="status">
          已移除「{removed.row.title || "新段落"}」。{" "}
          <button
            type="button"
            onClick={() => {
              if (!passages.some((row) => row.id === removed.row.id)) {
                const next = [...passages];
                next.splice(
                  Math.min(removed.index, next.length),
                  0,
                  removed.row,
                );
                change(next);
              }
              select(removed.row.id);
              search("");
              setRemoved(undefined);
            }}
          >
            撤销移除
          </button>
        </p>
      )}
      {savedBookId && (
        <BookSourcePdf bookId={savedBookId} page={p?.page ?? 1} />
      )}
      {p && (
        <fieldset>
          <legend>
            第 {index + 1} / {passages.length} 段 · {p.title || "新段落"}
          </legend>
          <label>
            <input
              type="checkbox"
              checked={preview}
              onChange={(e) => setPreview(e.target.checked)}
            />
            预览眼镜内容
          </label>
          {preview ? (
            <>
              <small>
                {p.source} · PDF 第 {readingPageRange(p)} 页
              </small>
              <h3>{p.title || "未填标题"}</h3>
              {p.text && <blockquote>{p.text}</blockquote>}
              <p>{p.guide}</p>
              <p>{p.question}</p>
            </>
          ) : (
            <div className="form-grid">
              <label>
                段落标题
                <input
                  value={p.title}
                  onChange={(e) => edit({ title: e.target.value })}
                />
              </label>
              <label>
                原文出处
                <input
                  value={p.source}
                  placeholder="第二章 · 小节名称"
                  onChange={(e) => edit({ source: e.target.value })}
                />
              </label>
              <label>
                PDF 起始页
                <input
                  type="number"
                  min={1}
                  max={20000}
                  value={p.page}
                  onChange={(e) => edit({ page: Number(e.target.value) })}
                />
              </label>
              <label>
                PDF 结束页（可留空）
                <input
                  type="number"
                  min={p.page}
                  max={20000}
                  value={p.endPage ?? ""}
                  onChange={(e) =>
                    edit({
                      endPage: e.target.value
                        ? Number(e.target.value)
                        : undefined,
                    })
                  }
                />
              </label>
              <label>
                可发布、朗读的授权原文（可留空）
                <textarea
                  maxLength={600}
                  value={p.text ?? ""}
                  onChange={(e) => edit({ text: e.target.value })}
                />
              </label>
              <label>
                原创导读
                <textarea
                  maxLength={360}
                  value={p.guide}
                  onChange={(e) => edit({ guide: e.target.value })}
                />
              </label>
              <label>
                思考问题
                <textarea
                  maxLength={200}
                  value={p.question}
                  onChange={(e) => edit({ question: e.target.value })}
                />
              </label>
            </div>
          )}
          {p.endPage != null && p.endPage < p.page && (
            <p role="alert">结束页不能早于起始页。</p>
          )}
          <details>
            <summary>用本机 PDF 核对页码</summary>
            <label>
              选择本机原书
              <input
                type="file"
                accept="application/pdf,.pdf"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) setLocalPdf(URL.createObjectURL(file));
                }}
              />
            </label>
            {localPdf && (
              <a
                href={localPdf + "#page=" + p.page}
                target="_blank"
                rel="noreferrer"
              >
                打开本机原书第 {p.page} 页
              </a>
            )}
          </details>
          <button
            type="button"
            disabled={index === 0}
            onClick={() => {
              search("");
              select(passages[index - 1]!.id);
            }}
          >
            编辑上一段
          </button>
          <button
            type="button"
            disabled={index === passages.length - 1}
            onClick={() => {
              search("");
              select(passages[index + 1]!.id);
            }}
          >
            编辑下一段
          </button>
          <label>
            将当前段移到
            <select
              value={index}
              onChange={(e) => move(Number(e.target.value))}
            >
              {passages.map((row, i) => (
                <option key={row.id} value={i}>
                  第 {i + 1} 段
                </option>
              ))}
            </select>
          </label>
          <button type="button" onClick={() => insert(index + 1)}>
            在本段后插入
          </button>
          <button
            type="button"
            onClick={() => {
              setRemoved({ row: p, index });
              const next = passages.filter((row) => row.id !== p.id);
              change(next);
              search("");
              select(next[Math.min(index, next.length - 1)]?.id ?? "");
            }}
          >
            移除段落
          </button>
        </fieldset>
      )}
      <button type="button" onClick={() => insert(passages.length)}>
        添加精读段落
      </button>
    </details>
  );
}
