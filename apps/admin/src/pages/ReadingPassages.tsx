import { useState } from "react";
import type { ReadingPassage } from "@island/contracts";

export function ReadingPassages({
  passages,
  change,
}: {
  passages: ReadingPassage[];
  change: (next: ReadingPassage[]) => void;
}) {
  const [preview, setPreview] = useState(false);
  function edit(id: string, patch: Partial<ReadingPassage>) {
    change(passages.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  }
  return (
    <details open={passages.length > 0 || undefined}>
      <summary>精读段落（{passages.length}）</summary>
      <label>
        <input
          type="checkbox"
          checked={preview}
          onChange={(e) => setPreview(e.target.checked)}
        />
        预览眼镜内容
      </label>
      {passages.map((p, index) => (
        <fieldset key={p.id}>
          <legend>
            {index + 1} · {p.title || "新段落"}
          </legend>
          {preview ? (
            <>
              <small>
                {p.source} · PDF 第 {p.page} 页
              </small>
              <p>{p.text}</p>
              <p>{p.guide}</p>
              <p>{p.question}</p>
            </>
          ) : (
            <div className="form-grid">
              <label>
                段落标题
                <input
                  value={p.title}
                  onChange={(e) => edit(p.id, { title: e.target.value })}
                />
              </label>
              <label>
                原文出处
                <input
                  value={p.source}
                  onChange={(e) => edit(p.id, { source: e.target.value })}
                />
              </label>
              <label>
                PDF 文件页码
                <input
                  type="number"
                  min="1"
                  value={p.page}
                  onChange={(e) => edit(p.id, { page: Number(e.target.value) })}
                />
              </label>
              <label>
                可发布、朗读的授权原文（可留空）
                <textarea
                  maxLength={600}
                  value={p.text ?? ""}
                  onChange={(e) => edit(p.id, { text: e.target.value })}
                />
              </label>
              <label>
                原创导读
                <textarea
                  maxLength={360}
                  value={p.guide}
                  onChange={(e) => edit(p.id, { guide: e.target.value })}
                />
              </label>
              <label>
                思考问题
                <textarea
                  maxLength={200}
                  value={p.question}
                  onChange={(e) => edit(p.id, { question: e.target.value })}
                />
              </label>
              {index > 0 && (
                <button
                  onClick={() => {
                    const next = [...passages];
                    next.splice(index - 1, 0, ...next.splice(index, 1));
                    change(next);
                  }}
                >
                  上移一段
                </button>
              )}
              <button
                onClick={() =>
                  change(passages.filter((row) => row.id !== p.id))
                }
              >
                移除段落
              </button>
            </div>
          )}
        </fieldset>
      ))}
      <button
        onClick={() =>
          change([
            ...passages,
            {
              id: crypto.randomUUID(),
              title: "",
              source: "",
              page: 1,
              guide: "",
              question: "",
            },
          ])
        }
      >
        添加精读段落
      </button>
    </details>
  );
}
