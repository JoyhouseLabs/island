import { useEffect, useState } from "react";
import {
  agentConfigSchema,
  mcpSkillSchema,
  type AgentConfig,
  type McpSkill,
} from "@island/contracts";
import { api } from "../api";
import { errorText } from "../lib/format";
import { ErrorNotice, OkNotice } from "../ui/Notices";
import { PageHead } from "../ui/PageHead";
import ResidentChain from "./ResidentChain";

type Catalog = {
  users: { id: string; name: string }[];
  characters: { key: string; name: string }[];
  configs: { key: string; config: AgentConfig; revision: number }[];
  skills: { id: string; config: McpSkill; revision: number }[];
  builtinSkills: { id: string; label: string }[];
};
export default function Agents() {
  const [catalog, setCatalog] = useState<Catalog | null>(null),
    [key, setKey] = useState("resident:水伊布"),
    [cfg, setCfg] = useState<AgentConfig>(() => agentConfigSchema.parse({}));
  const [skill, setSkill] = useState<McpSkill>({
    id: "new-skill",
    label: "新技能",
    endpoint: "",
    tool: "",
    tokenEnv: "",
    enabled: false,
    autonomousAllowed: false,
    ownerIds: [],
  });
  const [tools, setTools] = useState<{ name: string; description?: string }[]>(
      [],
    ),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [error, setError] = useState("");
  const refresh = async () => {
    const next = await api<Catalog>("/admin/agents");
    setCatalog(next);
    return next;
  };
  useEffect(() => {
    void refresh()
      .then((c) =>
        setCfg(
          c.configs.find((p) => p.key === key)?.config ??
            agentConfigSchema.parse({}),
        ),
      )
      .catch((e) => setError(errorText(e, "读取失败")));
  }, []);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(errorText(e, "操作失败"));
    } finally {
      setBusy(false);
    }
  };
  const select = (value: string) => {
    setKey(value);
    setCfg(
      catalog?.configs.find((p) => p.key === value)?.config ??
        agentConfigSchema.parse({}),
    );
    setMessage("");
    setError("");
  };
  const persona = (
    field: "temperament" | "speechStyle" | "likes" | "model",
    value: string,
  ) =>
    setCfg({
      ...cfg,
      persona: {
        temperament: "温和好奇",
        speechStyle: "简短友善",
        likes: "岛上的日常生活",
        ...cfg.persona,
        [field]: value,
      },
    });
  return (
    <>
      <PageHead
        title="AI 居民"
        description="每位居民独立设置性格、记忆与技能。设置立即影响后续请求；各账号、各岛主的私人记忆分开保存。"
      />
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {message && <OkNotice>{message}</OkNotice>}
      <div className="agent-admin-grid">
        <ResidentChain />
        <section className="card">
          <h3>角色设置</h3>
          <label>
            居民
            <select value={key} onChange={(e) => select(e.target.value)}>
              {[
                ...new Map(
                  [
                    ...(catalog?.characters ?? []),
                    ...(catalog?.configs ?? []).map((c) => ({
                      key: c.key,
                      name: c.key,
                    })),
                  ].map((c) => [c.key, c]),
                ).values(),
              ].map((c) => (
                <option key={c.key} value={c.key}>
                  {c.name} · {c.key}
                </option>
              ))}
            </select>
          </label>
          <label>
            固定角色编号
            <input value={key} onChange={(e) => select(e.target.value)} />
            <small>
              内置居民编号保持不变；生态居民使用 eco:
              加场景代理编号。显示名可单独修改。
            </small>
          </label>
          <label>
            <input
              type="checkbox"
              checked={cfg.enabled}
              onChange={(e) => setCfg({ ...cfg, enabled: e.target.checked })}
            />
            启用智能居民
          </label>
          <label>
            显示名（留空沿用原名）
            <input
              value={cfg.name}
              maxLength={24}
              onChange={(e) => setCfg({ ...cfg, name: e.target.value })}
            />
          </label>
          <label>
            性格
            <input
              placeholder="沿用物种性格"
              value={cfg.persona?.temperament ?? ""}
              onChange={(e) => persona("temperament", e.target.value)}
            />
          </label>
          <label>
            说话方式
            <input
              placeholder="沿用物种口吻"
              value={cfg.persona?.speechStyle ?? ""}
              onChange={(e) => persona("speechStyle", e.target.value)}
            />
          </label>
          <label>
            喜好
            <input
              value={cfg.persona?.likes ?? ""}
              onChange={(e) => persona("likes", e.target.value)}
            />
          </label>
          <label>
            对话模型
            <input
              placeholder="留空沿用平台模型"
              value={cfg.persona?.model ?? ""}
              onChange={(e) => persona("model", e.target.value)}
            />
          </label>
          <label>
            背景
            <textarea
              value={cfg.background}
              maxLength={1200}
              onChange={(e) => setCfg({ ...cfg, background: e.target.value })}
            />
          </label>
          <label>
            目标（每行一条，最多 6 条）
            <textarea
              value={cfg.goals.join("\n")}
              onChange={(e) =>
                setCfg({
                  ...cfg,
                  goals: e.target.value.split("\n").slice(0, 6),
                })
              }
            />
          </label>
          <label>
            五行
            <select
              value={cfg.attributes.element}
              onChange={(e) =>
                setCfg({
                  ...cfg,
                  attributes: {
                    ...cfg.attributes,
                    element: e.target
                      .value as AgentConfig["attributes"]["element"],
                  },
                })
              }
            >
              {["未设定", "金", "木", "水", "火", "土"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <label>
            阴阳
            <select
              value={cfg.attributes.yinYang}
              onChange={(e) =>
                setCfg({
                  ...cfg,
                  attributes: {
                    ...cfg.attributes,
                    yinYang: e.target
                      .value as AgentConfig["attributes"]["yinYang"],
                  },
                })
              }
            >
              {["未设定", "阴", "阳", "平衡"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <h4>记忆</h4>
          <label>
            短期窗口（小时，1—168）
            <input
              type="number"
              min={1}
              max={168}
              value={cfg.memory.shortTermHours}
              onChange={(e) =>
                setCfg({
                  ...cfg,
                  memory: {
                    ...cfg.memory,
                    shortTermHours: Number(e.target.value),
                  },
                })
              }
            />
          </label>
          <label>
            最近消息数（2—40）
            <input
              type="number"
              min={2}
              max={40}
              value={cfg.memory.recentMessages}
              onChange={(e) =>
                setCfg({
                  ...cfg,
                  memory: {
                    ...cfg.memory,
                    recentMessages: Number(e.target.value),
                  },
                })
              }
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={cfg.memory.longTerm}
              onChange={(e) =>
                setCfg({
                  ...cfg,
                  memory: { ...cfg.memory, longTerm: e.target.checked },
                })
              }
            />
            启用长期摘要与记事
          </label>
          <h4>自主决策</h4>
          <label>
            <input
              type="checkbox"
              checked={cfg.autonomy.enabled}
              onChange={(e) =>
                setCfg({
                  ...cfg,
                  autonomy: { ...cfg.autonomy, enabled: e.target.checked },
                })
              }
            />
            岛主在线时自主活动
          </label>
          <label>
            最短决策间隔（秒）
            <input
              type="number"
              min={60}
              max={3600}
              value={cfg.autonomy.intervalSeconds}
              onChange={(e) =>
                setCfg({
                  ...cfg,
                  autonomy: {
                    ...cfg.autonomy,
                    intervalSeconds: Number(e.target.value),
                  },
                })
              }
            />
          </label>
          <label>
            24 小时内决策上限（包含聊天技能决策）
            <input
              type="number"
              min={1}
              max={120}
              value={cfg.autonomy.dailyDecisions}
              onChange={(e) =>
                setCfg({
                  ...cfg,
                  autonomy: {
                    ...cfg.autonomy,
                    dailyDecisions: Number(e.target.value),
                  },
                })
              }
            />
          </label>
          <small>
            页面可见时轮流调度附近居民；每次最多调用一个技能。账号总上限为 240
            次/24 小时，离线不持续调用模型。
          </small>
          <h4>允许使用的技能</h4>
          {[
            ...(catalog?.builtinSkills ?? []),
            ...(catalog?.skills ?? []).map((s) => ({
              id: s.id,
              label: s.config.label,
            })),
          ].map((s) => (
            <label key={s.id}>
              <input
                type="checkbox"
                checked={cfg.skills.includes(s.id)}
                onChange={(e) =>
                  setCfg({
                    ...cfg,
                    skills: e.target.checked
                      ? [...cfg.skills, s.id]
                      : cfg.skills.filter((id) => id !== s.id),
                  })
                }
              />
              {s.label} <small>{s.id}</small>
            </label>
          ))}
          <button
            className="primary"
            disabled={busy || !catalog}
            onClick={() =>
              void run(async () => {
                const clean = agentConfigSchema.parse({
                  ...cfg,
                  goals: cfg.goals.map((g) => g.trim()).filter(Boolean),
                });
                await api("/admin/agents/profiles/" + encodeURIComponent(key), {
                  method: "PUT",
                  body: JSON.stringify(clean),
                });
                await refresh();
                setMessage("居民配置已保存。");
              })
            }
          >
            保存居民
          </button>
        </section>
        <section className="card">
          <h3>MCP 技能库</h3>
          <p>
            使用 MCP 2025-11-25 Streamable
            HTTP。先发现工具，再登记并分配给居民。
          </p>
          <div>
            {catalog?.skills.map((s) => (
              <button
                key={s.id}
                onClick={() => {
                  setSkill(s.config);
                  setTools([]);
                }}
              >
                {s.config.label}
                {s.config.enabled ? "" : "（停用）"}
              </button>
            ))}
          </div>
          <label>
            技能编号
            <input
              value={skill.id}
              onChange={(e) => setSkill({ ...skill, id: e.target.value })}
            />
          </label>
          <label>
            名称
            <input
              value={skill.label}
              onChange={(e) => setSkill({ ...skill, label: e.target.value })}
            />
          </label>
          <label>
            HTTPS MCP 地址
            <input
              placeholder="https://服务域名/mcp"
              value={skill.endpoint}
              onChange={(e) => {
                setSkill({ ...skill, endpoint: e.target.value });
                setTools([]);
              }}
            />
          </label>
          <label>
            凭据环境变量名（可选）
            <input
              placeholder="ISLAND_MCP_WEATHER_TOKEN"
              value={skill.tokenEnv}
              onChange={(e) => setSkill({ ...skill, tokenEnv: e.target.value })}
            />
            <small>这里只填变量名，密钥保存在服务器上。</small>
          </label>
          <button
            disabled={busy || !catalog}
            onClick={() =>
              void run(async () => {
                const r = await api<{ tools: typeof tools }>(
                  "/admin/agents/discover",
                  {
                    method: "POST",
                    body: JSON.stringify({
                      endpoint: skill.endpoint,
                      tokenEnv: skill.tokenEnv,
                    }),
                  },
                );
                setTools(r.tools);
                setMessage(`发现 ${r.tools.length} 个工具。`);
              })
            }
          >
            发现工具
          </button>
          <label>
            工具名称
            <input
              list="mcp-tools"
              value={skill.tool}
              onChange={(e) => setSkill({ ...skill, tool: e.target.value })}
            />
            <datalist id="mcp-tools">
              {tools.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.description}
                </option>
              ))}
            </datalist>
          </label>
          <h4>允许调用的岛主</h4>
          <small>
            只有这些账号在自己的岛上，才能使用该服务凭据。访客不会代用岛主的外部技能。
          </small>
          {(catalog?.users ?? []).map((u) => (
            <label key={u.id}>
              <input
                type="checkbox"
                checked={skill.ownerIds.includes(u.id)}
                onChange={(e) =>
                  setSkill({
                    ...skill,
                    ownerIds: e.target.checked
                      ? [...skill.ownerIds, u.id]
                      : skill.ownerIds.filter((id) => id !== u.id),
                  })
                }
              />
              {u.name}
            </label>
          ))}
          <label>
            <input
              type="checkbox"
              checked={skill.enabled}
              onChange={(e) =>
                setSkill({ ...skill, enabled: e.target.checked })
              }
            />
            启用此技能，允许获授权角色在聊天时调用
          </label>
          <label>
            <input
              type="checkbox"
              checked={skill.autonomousAllowed}
              onChange={(e) =>
                setSkill({ ...skill, autonomousAllowed: e.target.checked })
              }
            />
            也允许角色自主调用，无需逐次提问
          </label>
          <p>
            <small>
              请核对工具用途及外部写入影响后授权。修改工具参数定义后需重新保存；关闭技能立即阻止后续派发，已在外部执行的请求无法撤回。
            </small>
          </p>
          <button
            className="primary"
            disabled={busy || !catalog}
            onClick={() =>
              void run(async () => {
                const clean = mcpSkillSchema.parse(skill);
                await api(
                  "/admin/agents/skills/" + encodeURIComponent(clean.id),
                  { method: "PUT", body: JSON.stringify(clean) },
                );
                await refresh();
                setMessage("技能配置已保存。");
              })
            }
          >
            保存技能
          </button>
        </section>
      </div>
    </>
  );
}
