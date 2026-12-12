import { useEffect, useState } from "react";
import {
  readingDirectory,
  readingPageRange,
  type ReadingPassage,
  type ReadingDesign,
} from "@island/contracts";

import { BookSourcePdf } from "./BookSourcePdf";
import { PassageRehearsal } from "./PassageRehearsal";

function matches(p: ReadingPassage, query: string) {
  const term = query.trim().toLowerCase();
  if (/^\d+$/.test(term))
    return p.page <= Number(term) && Number(term) <= (p.endPage ?? p.page);
  return [p.source, p.title, p.guide, p.question, p.text ?? ""].some((value) =>
    value.toLowerCase().includes(term),
  );
}

export function ReadingPassages({
  bookId,
  design,
  changeDesign,
  passages,
  change,
}: {
  bookId?: string;
  design: Record<string, ReadingDesign>;
  changeDesign: (id: string, value: ReadingDesign) => void;
  passages: ReadingPassage[];
  change: (rows: ReadingPassage[]) => void;
}) {
  const [selected, select] = useState("");
  const [query, search] = useState("");
  const [voiceConfigured, setVoiceConfigured] = useState<boolean>();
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
  }
  function chooseSearch(value: string) {
    search(value);
    select(passages.find((row) => matches(row, value))?.id ?? "");
  }
  return (
    <div className="reading-workbench">
      <nav aria-label="精读目录" className="passage-nav">
        <h2>
          精读目录 <small>{passages.length} 段</small>
        </h2>
        <label>
          查找精读段落
          <input
            type="search"
            value={query}
            placeholder="章名、关键词或 PDF 页码"
            onChange={(e) => chooseSearch(e.target.value)}
          />
        </label>
        <div className="passage-tree">
          {readingDirectory(passages).map((group) => {
            const sections: { name: string; entries: typeof group.entries }[] =
              [];
            for (const entry of group.entries) {
              if (!matches(entry.passage, query)) continue;
              const section =
                entry.passage.source.split(" · ").slice(1).join(" · ") ||
                group.name;
              const last = sections.at(-1);
              if (last?.name === section) last.entries.push(entry);
              else sections.push({ name: section, entries: [entry] });
            }
            if (!sections.length) return null;
            const active = group.entries.some((e) => e.passage.id === p?.id);
            return (
              <details
                key={group.entries[0]!.passage.id}
                open={!!query || active}
              >
                <summary>
                  {group.name} <small>{group.entries.length} 段</small>
                </summary>
                {sections.map(({ name: section, entries }) => (
                  <div key={entries[0]!.passage.id}>
                    <strong>{section}</strong>
                    {entries.map(({ passage, number }) => (
                      <button
                        type="button"
                        key={passage.id}
                        aria-current={p?.id === passage.id ? "true" : undefined}
                        onClick={() => select(passage.id)}
                      >
                        {number}. {passage.title || "新段落"}
                        <small>第 {readingPageRange(passage)} 页</small>
                      </button>
                    ))}
                  </div>
                ))}
              </details>
            );
          })}
        </div>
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
        <button type="button" onClick={() => insert(passages.length)}>
          添加精读段落
        </button>
      </nav>
      <div className="passage-content">
        {p && (
          <header className="reading-focus">
            <small>
              {p.source} · 第 {readingPageRange(p)} 页
            </small>
            <h2>{p.title || "新段落"}</h2>
            {design[p.id]?.purpose && <p>{design[p.id]?.purpose}</p>}
            <a href="#reading-design">查看编排与练习</a>
          </header>
        )}
        {bookId && (
          <BookSourcePdf
            bookId={bookId}
            page={p?.page ?? 1}
            onVoiceConfig={setVoiceConfigured}
          />
        )}
        {p && (
          <fieldset>
            <legend>
              第 {index + 1} / {passages.length} 段 · {p.title || "新段落"}
            </legend>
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
            <h3 id="reading-design">
              编排说明 <small>仅编辑可见</small>
            </h3>
            <div className="form-grid">
              {(
                [
                  ["purpose", "本段阅读意图"],
                  ["bridge", "与前后段的衔接"],
                  ["practice", "读后练习"],
                ] as const
              ).map(([key, label]) => (
                <label key={key}>
                  {label}
                  <textarea
                    maxLength={360}
                    value={design[p.id]?.[key] ?? ""}
                    onChange={(e) =>
                      changeDesign(p.id, {
                        ...design[p.id],
                        [key]: e.target.value,
                      })
                    }
                  />
                </label>
              ))}
            </div>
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
      </div>
      {p && (
        <PassageRehearsal
          passage={p}
          index={index}
          count={passages.length}
          voiceConfigured={voiceConfigured}
          choose={(delta) => {
            const row = passages[index + delta];
            if (row) {
              search("");
              select(row.id);
            }
          }}
        />
      )}
    </div>
  );
}
