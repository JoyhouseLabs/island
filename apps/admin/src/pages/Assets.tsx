import { useEffect, useRef, useState } from "react";
import { deleteAsset, listAssets, uploadAsset } from "../api";
import { errorText, formatTime } from "../lib/format";
import { EmptyState, ErrorNotice, Loading, OkNotice } from "../ui/Notices";
import { PageHead } from "../ui/PageHead";
import { TableFrame } from "../ui/TableFrame";

const kindName: Record<string, string> = {
  model: "模型 GLB",
  audio: "音频",
  image: "图片",
};

export default function Assets() {
  const [assets, setAssets] = useState<Awaited<ReturnType<typeof listAssets>> | null>(
      null,
    ),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    file = useRef<HTMLInputElement>(null);
  const load = () =>
    listAssets()
      .then(setAssets)
      .catch((e) => setError(errorText(e, "读取失败")));
  useEffect(() => {
    void load();
  }, []);
  const upload = async (f: File) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const asset = await uploadAsset(f);
      setMessage(`已上传：${asset.filename}（${kindName[asset.kind]}）`);
      await load();
    } catch (e) {
      setError(errorText(e, "上传失败"));
    } finally {
      setBusy(false);
      if (file.current) file.current.value = "";
    }
  };
  return (
    <>
      <PageHead
        title="素材库"
        description="支持 GLB 模型、常见音频与 PNG/JPG/WebP 图片，单个不超过 50MB。相同内容的文件会自动去重；素材地址不可变，可长期引用。"
        actions={
          <label className={`button file-button ${busy ? "disabled" : ""}`}>
            {busy ? "上传中…" : "上传素材"}
            <input
              ref={file}
              type="file"
              hidden
              accept=".glb,.wav,.mp3,.ogg,.m4a,.png,.jpg,.jpeg,.webp"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void upload(f);
              }}
            />
          </label>
        }
      />
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {message && <OkNotice>{message}</OkNotice>}
      {!assets ? (
        <Loading />
      ) : assets.length === 0 ? (
        <EmptyState>
          素材库还是空的。用右上角的「上传素材」放进第一个文件。
        </EmptyState>
      ) : (
        <TableFrame>
          <table>
            <thead>
              <tr>
                <th>文件名</th>
                <th>类型</th>
                <th>大小</th>
                <th>sha256（前 12 位）</th>
                <th>引用 id</th>
                <th>上传时间</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {assets.map((a) => (
                <tr key={a.id}>
                  <td>{a.filename}</td>
                  <td>{kindName[a.kind] ?? a.kind}</td>
                  <td>{(a.bytes / 1024).toFixed(0)} KB</td>
                  <td className="mono">{a.sha256.slice(0, 12)}</td>
                  <td className="mono">{a.id.slice(0, 8)}…</td>
                  <td>{formatTime(a.uploaded_at)}</td>
                  <td>
                    <div className="row-actions">
                      <button
                        onClick={() => {
                          void navigator.clipboard?.writeText(a.id);
                          setMessage(`已复制引用 id：${a.id}`);
                        }}
                      >
                        复制 id
                      </button>
                      <button
                        onClick={() => {
                          if (
                            !confirm(
                              `删除 ${a.filename}？引用它的自定义模型会回落显示。`,
                            )
                          )
                            return;
                          void deleteAsset(a.id)
                            .then(load)
                            .catch((e) =>
                              setError(errorText(e, "删除失败")),
                            );
                        }}
                      >
                        删除
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableFrame>
      )}
    </>
  );
}
