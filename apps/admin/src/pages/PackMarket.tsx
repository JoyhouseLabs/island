import { useState, useEffect } from "react";
import type { PackRelease, SiteCatalog } from "@island/contracts";
import { api } from "../api";
import { ErrorNotice, OkNotice } from "../ui/Notices";
import { errorText } from "../lib/format";
export default function PackMarket({
  items,
  reload,
}: {
  items: PackRelease[];
  reload: () => Promise<void>;
}) {
  const [sources, set] = useState<SiteCatalog[]>([]),
    [query, filter] = useState(""),
    [busy, working] = useState(false),
    [notice, say] = useState(""),
    [error, warn] = useState("");
  const path = "/admin/packs/market";
  async function run(fn: () => Promise<void>) {
    working(true);
    warn("");
    say("");
    try {
      await fn();
    } catch (e) {
      warn(errorText(e, "目录不可用，现有内容保留。"));
    } finally {
      working(false);
    }
  }
  const read = async () => set(await api<SiteCatalog[]>(path));
  useEffect(() => {
    void run(read);
  }, []);
  const alerted = sources.flatMap((s) =>
    s.entries
      .filter(
        (e) =>
          e.state === "revoked" &&
          items.some(
            (r) =>
              r.source === "hub:" + s.source &&
              r.sha256 === e.hash &&
              r.state !== "disabled",
          ),
      )
      .map(
        (e) => s.source + " · " + e.title + " " + e.version + " · " + e.reason,
      ),
  );
  return (
    <>
      {alerted.length > 0 && (
        <ErrorNotice>
          内容源已撤销以下版本，请复核并按需紧急停用。{alerted.join("，")}
        </ErrorNotice>
      )}
      {error && <ErrorNotice>{error}</ErrorNotice>}
      <details className="pack-market">
        <summary>在线扩展市场 · {sources.length} 个内容源</summary>
        <p>
          手动刷新签名目录。取回的版本须在下方试玩和审核，已有用户继续使用原版。
        </p>
        {!sources.length ? (
          <p>
            本站未配置在线来源。可以继续导入文件，或由运维配置
            ISLAND_CONTENT_SOURCES。
          </p>
        ) : (
          <input
            aria-label="搜索扩展"
            placeholder="搜索标题、作者或编号"
            value={query}
            onChange={(e) => filter(e.target.value)}
          />
        )}
        {notice && <OkNotice>{notice}</OkNotice>}
        {sources.map((s) => (
          <section key={s.source}>
            <h3>
              {s.source} ·{" "}
              {s.checkedAt
                ? (s.offline ? "离线目录导入时间 " : "上次在线核对 ") +
                  new Date(s.checkedAt).toLocaleString()
                : "尚未同步"}
            </h3>
            <button
              disabled={busy}
              onClick={() =>
                run(async () => {
                  set(
                    await api<SiteCatalog[]>(
                      path + "/" + s.source + "/refresh",
                      { method: "POST" },
                    ),
                  );
                  say("目录签名已核对。");
                })
              }
            >
              刷新目录
            </button>
            <label>
              {" "}
              导入离线签名目录
              <input
                type="file"
                accept=".json"
                disabled={busy}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  void run(async () => {
                    const data = new FormData();
                    data.append("snapshot", file);
                    set(
                      await api<SiteCatalog[]>(
                        path + "/" + s.source + "/snapshot",
                        { method: "POST", body: data },
                      ),
                    );
                    say(
                      "离线目录已验证。请复核撤销提示，当前内容可能落后于在线来源。",
                    );
                  });
                }}
              />
            </label>
            <div className="market-grid">
              {s.entries
                .filter((m) =>
                  [m.id, m.title, m.author]
                    .join(" ")
                    .toLowerCase()
                    .includes(query.trim().toLowerCase()),
                )
                .map((m) => {
                  const installed = items.find(
                    (i) =>
                      i.source === "hub:" + s.source && i.sha256 === m.hash,
                  );
                  const prev = items.find(
                    (i) =>
                      i.source === "hub:" + s.source &&
                      i.manifest.id === m.id &&
                      i.state === "published",
                  );
                  return (
                    <article key={m.hash}>
                      <strong>
                        {m.title} · {m.version}
                      </strong>
                      <p>
                        {m.id} · {m.author}
                      </p>
                      <p>
                        {m.lessons} 门课 · {m.scenes} 处场景 ·{" "}
                        {Math.ceil(m.bytes / 1024)} KiB
                      </p>
                      <p>{m.note}</p>
                      <p>许可 · {m.license}</p>
                      <small>{m.requires.join(" · ")}</small>
                      {prev && prev.sha256 !== m.hash && (
                        <p>
                          本站 {prev.manifest.version} ·{" "}
                          {prev.manifest.license !== m.license
                            ? "许可有变化"
                            : "许可相同"}{" "}
                          ·{" "}
                          {prev.manifest.requires.join() === m.requires.join()
                            ? "能力相同"
                            : "能力有变化"}
                        </p>
                      )}
                      <details>
                        <summary>文件摘要</summary>
                        <code>{m.hash}</code>
                      </details>
                      {m.state !== "published" ? (
                        <p>
                          {m.state === "revoked" ? "已撤销" : "已下架"} ·{" "}
                          {m.reason}
                        </p>
                      ) : installed ? (
                        <p>本站已取回</p>
                      ) : (
                        <button
                          disabled={busy}
                          onClick={() =>
                            run(async () => {
                              const r = await api<{
                                accepted: boolean;
                                missing?: string[];
                              }>(path + "/" + s.source + "/acquire/" + m.hash, {
                                method: "POST",
                              });
                              if (!r.accepted)
                                throw Error(
                                  "本站缺少能力 " + r.missing?.join("、"),
                                );
                              await reload();
                              await read();
                              say(m.title + " 已加入本站待审列表。");
                            })
                          }
                        >
                          取回待审
                        </button>
                      )}
                    </article>
                  );
                })}
            </div>
          </section>
        ))}
      </details>
    </>
  );
}
