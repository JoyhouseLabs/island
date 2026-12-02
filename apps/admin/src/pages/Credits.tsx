import { useEffect, useRef, useState } from "react";
import type { ShopHistory } from "@island/contracts";
import { api, searchUsers, type IslandUser } from "../api";
import { errorText, formatTime as when } from "../lib/format";
import { EmptyState, ErrorNotice, Loading } from "../ui/Notices";
import { PageHead } from "../ui/PageHead";
import { TableFrame } from "../ui/TableFrame";
export default function Credits() {
  const [query, setQuery] = useState(""),
    [users, setUsers] = useState<IslandUser[]>([]),
    [user, setUser] = useState<IslandUser | null>(null);
  const [history, setHistory] = useState<ShopHistory | null>(null),
    [page, setPage] = useState(0),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const requestId = useRef(0);
  const search = async () => {
    try {
      setUsers((await searchUsers(query)).users);
    } catch (e) {
      setError(errorText(e, "读取用户失败。"));
    }
  };
  useEffect(() => {
    void search();
  }, []);
  useEffect(() => {
    const id = ++requestId.current;
    setHistory(null);
    setError("");
    if (user)
      void api<ShopHistory>(`/admin/credits/${user.id}?page=${page}`)
        .then((h) => {
          if (id === requestId.current) setHistory(h);
        })
        .catch((e) => {
          if (id === requestId.current) setError(e.message);
        });
  }, [user?.id, page]);
  const check = async (id: string) => {
    if (!user || busy) return;
    setBusy(true);
    const stamp = requestId.current;
    try {
      await api(`/admin/credits/${user.id}/recharges/${id}/check`, {
        method: "POST",
        body: "{}",
      });
      const h = await api<ShopHistory>(
        `/admin/credits/${user.id}?page=${page}`,
      );
      if (stamp === requestId.current) setHistory(h);
    } catch (e) {
      if (stamp === requestId.current)
        setError(errorText(e, "查询失败。"));
    } finally {
      setBusy(false);
    }
  };
  const empty =
    history &&
    history.recharges.length === 0 &&
    history.purchases.length === 0 &&
    history.ledger.length === 0;
  return (
    <>
      <PageHead
        title="积分与交易"
        description="按账号查询微信充值、家具购买和 Credit 流水。充值以微信服务端核验结果入账。"
      />
      <form
        className="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <label>
          查找用户
          <input value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <button>搜索</button>
      </form>
      <div className="button-row">
        {users.map((u) => (
          <button
            key={u.id}
            className={user?.id === u.id ? "primary" : undefined}
            aria-pressed={user?.id === u.id}
            disabled={busy}
            onClick={() => {
              setUser(u);
              setPage(0);
            }}
          >
            {u.name}
          </button>
        ))}
      </div>
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {user && (
        <h3>
          {user.name} · {user.id}
        </h3>
      )}
      {user && !history && !error && <Loading>正在读取交易记录…</Loading>}
      {empty && (
        <EmptyState>这个账号还没有充值、购买或积分变动。</EmptyState>
      )}
      {history && !empty && (
        <>
          <h3>微信充值</h3>
          <TableFrame>
            <table>
              <thead>
                <tr>
                  <th>订单 / 时间</th>
                  <th>金额</th>
                  <th>Credit</th>
                  <th>状态 / 微信交易号</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {history.recharges.map((r) => (
                  <tr key={r.id}>
                    <td>
                      {r.id}
                      <br />
                      {when(r.createdAt)}
                    </td>
                    <td>¥{(r.amountFen / 100).toFixed(2)}</td>
                    <td>{r.credits}</td>
                    <td>
                      {r.status}
                      <br />
                      {r.transactionId}
                    </td>
                    <td>
                      {r.status === "PENDING" && (
                        <button
                          disabled={busy}
                          onClick={() => void check(r.id)}
                        >
                          向微信核查
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableFrame>
          <h3>家具购买</h3>
          <TableFrame>
            <table>
              <thead>
                <tr>
                  <th>订单 / 时间</th>
                  <th>商品</th>
                  <th>扣除 Credit</th>
                  <th>余额</th>
                </tr>
              </thead>
              <tbody>
                {history.purchases.map((p) => (
                  <tr key={p.id}>
                    <td>
                      {p.id}
                      <br />
                      {when(p.createdAt)}
                    </td>
                    <td>{p.itemName} × 1</td>
                    <td>{p.price}</td>
                    <td>{p.balanceAfter}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableFrame>
          <h3>积分流水</h3>
          <TableFrame>
            <table>
              <thead>
                <tr>
                  <th>时间</th>
                  <th>说明 / 关联订单</th>
                  <th>变动</th>
                  <th>余额</th>
                </tr>
              </thead>
              <tbody>
                {history.ledger.map((l) => (
                  <tr key={l.id}>
                    <td>{when(l.createdAt)}</td>
                    <td>
                      {l.description}
                      <br />
                      {l.reference}
                    </td>
                    <td>
                      {l.delta > 0 ? "+" : ""}
                      {l.delta}
                    </td>
                    <td>{l.balanceAfter}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableFrame>
          <div className="button-row">
            <button
              disabled={!page || busy}
              onClick={() => setPage((p) => p - 1)}
            >
              上一页
            </button>
            <span>第 {page + 1} 页</span>
            <button
              disabled={!history.hasMore || busy}
              onClick={() => setPage((p) => p + 1)}
            >
              下一页
            </button>
          </div>
        </>
      )}
    </>
  );
}
