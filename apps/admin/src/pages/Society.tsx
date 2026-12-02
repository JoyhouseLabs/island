import { useEffect, useState } from "react";
import { societySpots } from "@island/contracts";
import { api } from "../api";
import { formatTime } from "../lib/format";
import { EmptyState, ErrorNotice, Loading } from "../ui/Notices";
import { PageHead } from "../ui/PageHead";

type Attempt = {
  id: string;
  ownerId: string;
  scene: string;
  topic: string;
  spot: string;
  participants: string[];
  source: "model" | "curated";
  accepted: boolean;
  rejectReason: string | null;
  rawOutput: string | null;
  turns: { speaker: string; text: string }[] | null;
  createdAt: string;
  startAt: string | null;
  endAt: string | null;
};
type Filter = "all" | "model" | "curated" | "rejected";

const reasons: Record<string, string> = {
  unparseable: "不是要求的对话格式",
  structure: "角色或发言顺序不符合要求",
  blocked_term: "含有不允许出现的词",
  too_long: "输出过长",
};
const filters: Array<[Filter, string]> = [
  ["all", "全部"],
  ["model", "模型生成"],
  ["curated", "人工示范"],
  ["rejected", "已拦截"],
];

/**
 * Every discussion attempt on every island. Accepted ones play on the island;
 * a rejected model reply stays here, with the reason it was turned away, and
 * never reaches a player.
 */
export default function Society() {
  const [list, setList] = useState<Attempt[] | null>(null),
    [error, setError] = useState(""),
    [filter, setFilter] = useState<Filter>("all"),
    [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setError("");
    setList(null);
    void api<{ discussions: Attempt[] }>("/admin/society?limit=200", {
      signal: abort.signal,
    })
      .then((value) => {
        if (!abort.signal.aborted) setList(value.discussions);
      })
      .catch(() => {
        if (!abort.signal.aborted)
          setError("讨论记录读取失败，请稍后重试。");
      });
    return () => abort.abort();
  }, [attempt]);
  const shown = (list ?? []).filter((d) =>
    filter === "all"
      ? true
      : filter === "rejected"
        ? !d.accepted
        : d.accepted && d.source === filter,
  );
  return (
    <>
      <PageHead
        title="动物社会 · 讨论记录"
        description="每次讨论尝试都留档。通过的会在岛上播出；未通过的只在这里可见，不会出现在玩家面前。"
      />
      <div className="button-row">
        {filters.map(([id, label]) => (
          <button
            key={id}
            className={filter === id ? "button primary" : "button"}
            onClick={() => setFilter(id)}
          >
            {label}
          </button>
        ))}
        <button className="button" onClick={() => setAttempt((n) => n + 1)}>
          刷新
        </button>
      </div>
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {!list && !error && <Loading>正在读取讨论记录…</Loading>}
      {list && !shown.length && (
        <EmptyState>这个范围里还没有讨论记录。</EmptyState>
      )}
      <div className="stack">
        {shown.map((d) => (
          <section className="card anywhere" key={d.id}>
            <h3>{d.topic}</h3>
            <p className="muted">
              {formatTime(d.createdAt)} · {d.source === "model" ? "模型生成" : "人工示范"} ·{" "}
              {d.accepted ? "已播出" : "已拦截"} · {d.participants.join("、")} ·{" "}
              {societySpots.find((s) => s.id === d.spot)?.name ?? d.spot} · 岛主{" "}
              {d.ownerId}
            </p>
            {d.accepted && d.turns && (
              <ol>
                {d.turns.map((t, i) => (
                  <li key={i}>
                    <b>{t.speaker}</b>：{t.text}
                  </li>
                ))}
              </ol>
            )}
            {!d.accepted && (
              <>
                <p>
                  拦截原因：{reasons[d.rejectReason ?? ""] ?? d.rejectReason}
                </p>
                {d.rawOutput && <pre>{d.rawOutput}</pre>}
              </>
            )}
          </section>
        ))}
      </div>
    </>
  );
}
