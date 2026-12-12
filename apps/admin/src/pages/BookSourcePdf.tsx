import { useEffect, useState } from "react";
import { api } from "../api";
type Source = { filename: string; bytes: number; sha256: string };
type Result = { file: Source | null; voiceConfigured?: boolean };
export function BookSourcePdf({
  onVoiceConfig,
  bookId,
  page,
}: {
  onVoiceConfig: (enabled: boolean | undefined) => void;
  bookId: string;
  page: number;
}) {
  const path = "/admin/books/" + encodeURIComponent(bookId) + "/source";
  const [stored, setStored] = useState<Source | null>();
  const [file, choose] = useState<File>();
  const [busy, working] = useState(false);
  const [error, fail] = useState("");
  const [inline, showInline] = useState(true);
  const [localUrl, setLocalUrl] = useState("");
  const [previewError, setPreviewError] = useState("");
  const fingerprint = stored?.sha256;
  useEffect(() => {
    setLocalUrl("");
    setPreviewError("");
    if (!inline || !fingerprint) return;
    const controller = new AbortController();
    let objectUrl = "";
    async function loadPreview() {
      const response = await fetch("/api" + path + "/pdf", {
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal,
      });
      if (
        !response.ok ||
        !response.headers.get("content-type")?.includes("application/pdf")
      )
        throw Error("无法载入全文，请重新登录或打开上方原稿链接。");
      const pdf = await response.blob();
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(pdf);
      setLocalUrl(objectUrl);
    }
    void loadPreview().catch((e) => {
      if (!controller.signal.aborted)
        setPreviewError(e instanceof Error ? e.message : "原稿载入失败。");
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path, inline, fingerprint]);
  const [confirmRemoval, confirm] = useState(false);
  const [revision, reload] = useState(0);
  useEffect(() => {
    let live = true;
    setStored(undefined);
    onVoiceConfig(undefined);
    fail("");
    api<Result>(path)
      .then((r) => {
        if (live) {
          setStored(r.file);
          onVoiceConfig(r.voiceConfigured);
        }
      })
      .catch((e) => {
        if (live) fail(e.message);
      });
    return () => {
      live = false;
    };
  }, [path, revision, onVoiceConfig]);
  async function remove() {
    if (!stored || busy) return;
    working(true);
    fail("");
    try {
      await api<Result>(path, {
        method: "DELETE",
        headers: { "If-Match": '"' + stored.sha256 + '"' },
      });
      setStored(null);
      choose(undefined);
      confirm(false);
    } catch (e) {
      fail(e instanceof Error ? e.message : "暂时无法移除原稿。");
    } finally {
      working(false);
    }
  }
  async function save() {
    if (!file || busy || stored === undefined) return;
    working(true);
    fail("");
    try {
      const form = new FormData();
      form.append("file", file);
      const r = await api<Result>(path, {
        method: "POST",
        body: form,
        headers: stored ? { "If-Match": '"' + stored.sha256 + '"' } : {},
      });
      setStored(r.file);
      confirm(false);
      choose(undefined);
    } catch (e) {
      fail(e instanceof Error ? e.message : "暂时无法保存原稿。");
    } finally {
      working(false);
    }
  }
  return (
    <section aria-label="原书全文" id="book-full-text">
      <h2>原书全文</h2>
      <p>原稿仅供已登录的后台编辑核对。发布导读后，读者仍使用自己手中的书。</p>
      {stored && (
        <p>
          {stored.filename}（{(stored.bytes / 1024 / 1024).toFixed(1)} MB） ·{" "}
          <a
            href={"/api" + path + "/pdf#page=" + page}
            target="_blank"
            rel="noopener"
          >
            查看原书全文（第 {page} 页）
          </a>
        </p>
      )}
      {stored && (
        <div>
          <button
            type="button"
            aria-expanded={inline}
            onClick={() => showInline(!inline)}
          >
            {inline ? "收起全文预览" : "在此页阅读原书"}
          </button>
          {inline && !localUrl && (
            <p role="status">{previewError || "正在载入原书全文…"}</p>
          )}
          {inline && localUrl && (
            <iframe
              title="原书全文预览"
              key={stored.sha256 + ":" + page}
              src={localUrl + "#page=" + page}
              style={{
                display: "block",
                width: "100%",
                height: "42vh",
                border: "none",
              }}
            />
          )}
        </div>
      )}
      {error && (
        <p role="alert">
          {error}{" "}
          <button type="button" onClick={() => reload((n) => n + 1)}>
            重新查看原稿状态
          </button>
        </p>
      )}
      <details>
        <summary>维护编辑原稿</summary>
        {stored &&
          (confirmRemoval ? (
            <div>
              <p>
                移除后编辑将无法从后台打开这份 PDF，已发布导读和笔记仍会保留。
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => void remove()}
              >
                确认移除原稿
              </button>
              <button type="button" onClick={() => confirm(false)}>
                保留原稿
              </button>
            </div>
          ) : (
            <button type="button" disabled={busy} onClick={() => confirm(true)}>
              移除编辑原稿
            </button>
          ))}
        {stored === null && <p>尚未录入原稿。</p>}
        <label>
          选择编辑原稿 PDF
          <input
            key={stored?.sha256 ?? "empty"}
            type="file"
            accept=".pdf,application/pdf"
            onChange={(e) => choose(e.target.files?.[0])}
          />
        </label>
        {file && (
          <button
            type="button"
            disabled={busy || stored === undefined}
            onClick={() => void save()}
          >
            {busy ? "正在保存…" : stored ? "确认替换编辑原稿" : "保存编辑原稿"}
          </button>
        )}
      </details>
    </section>
  );
}
