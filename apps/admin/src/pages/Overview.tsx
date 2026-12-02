import { useEffect, useState } from "react";
import { Link } from "react-router";
import { health, overview, tutorStatus } from "../api";
import { Loading } from "../ui/Notices";
import { PageHead } from "../ui/PageHead";

type State = {
  counts: Awaited<ReturnType<typeof overview>> | null;
  llm: Awaited<ReturnType<typeof tutorStatus>> | null;
  api: Awaited<ReturnType<typeof health>> | null;
};

export default function Overview() {
  const [state, setState] = useState<State | null>(null);
  useEffect(() => {
    void (async () => {
      // Each figure stands on its own: one that cannot be read shows as "—".
      const [counts, llm, api] = await Promise.all([
        overview().catch(() => null),
        tutorStatus().catch(() => null),
        health().catch(() => null),
      ]);
      setState({ counts, llm, api });
    })();
  }, []);
  if (!state)
    return (
      <>
        <PageHead
          title="总览"
          description="发布的内容会在玩家小岛即时生效；已发布版本不可变，再发布会成为新版本。"
        />
        <Loading />
      </>
    );
  return (
    <>
      <PageHead
        title="总览"
        description="发布的内容会在玩家小岛即时生效；已发布版本不可变，再发布会成为新版本。"
      />
      <div className="cards">
        <div className="card">
          <span>API 服务</span>
          <strong>{state.api?.status === "ok" ? "正常" : "不可用"}</strong>
          <small>{state.api?.storage ?? "—"}</small>
        </div>
        <div className="card">
          <span>大模型</span>
          <strong>
            {state.llm ? (state.llm.chat ? "已配置" : "未配置") : "读取失败"}
          </strong>
          <small>{state.llm?.model ?? "在服务端设置模型服务配置"}</small>
          {state.llm?.chat && (
            <small>尚未验证连接；密钥有效性以实际模型请求为准。</small>
          )}
        </div>
        <Link className="card" to="/books">
          <span>书籍</span>
          <strong>
            {state.counts?.book.published ?? "—"} /{" "}
            {state.counts?.book.total ?? "—"}
          </strong>
          <small>已发布 / 全部</small>
        </Link>
        <Link className="card" to="/animals">
          <span>动物</span>
          <strong>
            {state.counts?.animal.published ?? "—"} /{" "}
            {state.counts?.animal.total ?? "—"}
          </strong>
          <small>已发布 / 全部</small>
        </Link>
        <Link className="card" to="/places">
          <span>场景</span>
          <strong>
            {state.counts?.place.published ?? "—"} /{" "}
            {state.counts?.place.total ?? "—"}
          </strong>
          <small>已发布 / 全部</small>
        </Link>
        <Link className="card" to="/cards">
          <span>图鉴卡片</span>
          <strong>
            {state.counts?.card.published ?? "—"} /{" "}
            {state.counts?.card.total ?? "—"}
          </strong>
          <small>已发布 / 全部</small>
        </Link>
      </div>
    </>
  );
}
