import { useEffect, useState } from "react";
import { residentChain, type ResidentChainStatus } from "@island/contracts";
import { api } from "../api";

export default function ResidentChain() {
  const [status, setStatus] = useState<ResidentChainStatus | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setError("");
    setStatus(null);
    void api<ResidentChainStatus>("/residents/chain", { signal: abort.signal })
      .then((value) => {
        if (!abort.signal.aborted) setStatus(value);
      })
      .catch(() => {
        if (!abort.signal.aborted) setError("链上状态读取失败，请稍后重试。");
      });
    return () => abort.abort();
  }, [attempt]);
  return (
    <section className="card" style={{ overflowWrap: "anywhere" }}>
      <h3>居民 NFT · BSC 主网</h3>
      <p role="status">
        {error ||
          (status
            ? {
                verified: "基础合约已上线，运行时代码和链参数校验通过。",
                unavailable: "RPC 暂不可用，当前链上状态未核验。",
                mismatch: "链上代码或网络参数与部署记录不符，请核查。",
              }[status.verification]
            : "正在读取链上状态…")}
      </p>
      <p>
        网络：{residentChain.network} · chainId {residentChain.chainId}
      </p>
      <dl>
        {(
          [
            ["NFT 收藏品合约", residentChain.nft],
            ["ERC-6551 账户实现", residentChain.implementation],
            ["标准账户注册表", residentChain.registry],
          ] as const
        ).map(([label, address]) => (
          <div key={address}>
            <dt>{label}</dt>
            <dd style={{ marginLeft: 0 }}>
              <a
                href={`${residentChain.explorer}/address/${address}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                {address} ↗
              </a>
            </dd>
          </div>
        ))}
      </dl>
      {status?.verification === "verified" && (
        <>
          <p>当前合约管理员：{status.administrator}</p>
          <p>
            核验区块：{status.block} ·{" "}
            {new Date(status.checkedAt).toLocaleString("zh-CN")}
          </p>
        </>
      )}
      <p>
        当前阶段：基础合约和状态入口已上线。具体动物的永久实例登记、NFT
        铸造、钱包绑定与持有人权限同步尚未开放；没有把现有居民自动变为 NFT。
      </p>
      <p>
        私人对话不会写入链上；账户实现地址不是某位居民的钱包，也不是充值地址。
      </p>
      <button
        disabled={!status && !error}
        onClick={() => setAttempt((n) => n + 1)}
      >
        刷新链上状态
      </button>
    </section>
  );
}
