import "./adult-practices.css";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import {
  adultPracticeSchema,
  practiceSettings,
  practiceSheetRows,
  renderPracticeStory,
  sceneRegistry,
  type AdultPractice,
  type PracticeSheet,
  type StoryNode,
} from "@island/contracts";
import { api, type ContentItem } from "../api";
import { useContentList } from "../lib/useContentList";
import { errorText } from "../lib/format";
import { EditorActions } from "../ui/EditorActions";
import { PageHead } from "../ui/PageHead";
import { EmptyState, ErrorNotice, Loading, OkNotice } from "../ui/Notices";
import { StatusBadge } from "../ui/StatusBadge";
import { TableFrame } from "../ui/TableFrame";

type Item = ContentItem<AdultPractice> & { revision: string };
const base = "/adult-practices";
const endpoint = "/admin/adult-practices";
const list = () => api<Item[]>(endpoint);
const settings = {
  sunroom: "日光花房",
  workshop: "工坊桌",
  kitchen: "饭桌与电话",
  evening: "夜里的灯",
  rehearsal: "排练鼓",
  model: "长椅模型",
};
const nodeKey = () => "card-" + crypto.randomUUID().slice(0, 8);
function newNode(id: string, scene: StoryNode["scene"]): StoryNode {
  return {
    id,
    title: "新情节",
    text: "",
    choices: [],
    kind: "ending",
    scene,
    speaker: null,
  };
}
function blank(): AdultPractice {
  const start = newNode("start", "island");
  return {
    id: "practice-" + crypto.randomUUID().slice(0, 8),
    topic: "",
    goals: [],
    sortOrder: 100,
    story: {
      version: 1,
      title: "新的成人练习",
      synopsis: "",
      cast: ["cat"],
      entry: start.id,
      nodes: [start],
    },
  };
}

export default function AdultPractices() {
  const { id } = useParams();
  return id ? <Editor key={id} id={id} /> : <List />;
}
function List() {
  const { items, error } = useContentList(list);
  return (
    <>
      <PageHead
        title="成人练习室"
        description="维护练习意图、生活场景和选择的后果。玩家看到最近发布的版本。"
        actions={
          <Link className="button" to={base + "/new"}>
            新建练习
          </Link>
        }
      />
      {error ? (
        <ErrorNotice>{error}</ErrorNotice>
      ) : !items ? (
        <Loading />
      ) : !items.length ? (
        <EmptyState>还没有练习。</EmptyState>
      ) : (
        <TableFrame>
          <table>
            <thead>
              <tr>
                <th>排序</th>
                <th>练习</th>
                <th>题材</th>
                <th>练习意图</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {[...items]
                .sort(
                  (a, b) =>
                    a.definition.sortOrder - b.definition.sortOrder ||
                    a.id.localeCompare(b.id),
                )
                .map((item) => (
                  <tr key={item.id}>
                    <td>{item.definition.sortOrder}</td>
                    <td>
                      <Link to={base + "/" + item.id}>
                        {item.definition.story.title}
                      </Link>
                    </td>
                    <td>{item.definition.topic}</td>
                    <td>{item.definition.goals.join("、")}</td>
                    <td>
                      <StatusBadge
                        status={item.status}
                        version={item.latest_version}
                      />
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

function Editor({ id }: { id: string }) {
  const navigate = useNavigate();
  const [draft, setDraft] = useState<AdultPractice>(blank);
  const [revision, setRevision] = useState<string | null>(null);
  const [status, setStatus] = useState<Item["status"]>("draft");
  const [ready, setReady] = useState(id === "new");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const [active, setActive] = useState("start");
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    if (id === "new") return;
    let alive = true;
    void list()
      .then((items) => {
        if (!alive) return;
        const item = items.find((i) => i.id === id);
        if (!item) throw Error("找不到这项练习。");
        setDraft(item.definition);
        setRevision(item.revision);
        setStatus(item.status);
        setActive(item.definition.story.entry);
        setReady(true);
      })
      .catch((e) => {
        if (alive) setError(errorText(e, "读取失败"));
      });
    return () => {
      alive = false;
    };
  }, [id]);
  const patch = (change: Partial<AdultPractice>) => {
    setDraft({ ...draft, ...change });
    setMessage("");
  };
  const story = (change: Partial<AdultPractice["story"]>) =>
    patch({ story: { ...draft.story, ...change } });
  const node =
    draft.story.nodes.find((n) => n.id === active) ?? draft.story.nodes[0]!;
  const updateNode = (change: Partial<StoryNode>) =>
    story({
      nodes: draft.story.nodes.map((n) =>
        n.id === node.id ? { ...n, ...change } : n,
      ),
    });
  const choices = (next: StoryNode["choices"]) =>
    updateNode({
      choices: next,
      kind:
        next.length === 0
          ? "ending"
          : next.length === 1
            ? "dialogue"
            : "choice",
    });
  const sheet = draft.sheets?.[node.id];
  const setSheet = (next: PracticeSheet | undefined) => {
    const sheets = { ...draft.sheets };
    if (next) sheets[node.id] = next;
    else delete sheets[node.id];
    patch({ sheets });
  };
  const normalized = {
    ...draft,
    goals: draft.goals.map((s) => s.trim()).filter(Boolean),
  };
  const validation = adultPracticeSchema.safeParse(normalized);
  async function write(action: "save" | "publish" | "retire") {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const url =
        endpoint +
        "/" +
        encodeURIComponent(draft.id) +
        (action === "save" ? "" : "/" + action);
      const result = await api<{ status?: Item["status"]; revision: string }>(
        url,
        {
          method: action === "save" ? "PUT" : "POST",
          body: JSON.stringify({
            expectedRevision: revision,
            definition: normalized,
          }),
        },
      );
      setRevision(result.revision);
      setStatus(result.status ?? "retired");
      if (id === "new") navigate(base + "/" + draft.id, { replace: true });
      else
        setMessage(
          action === "publish"
            ? "新版已发布。"
            : action === "save"
              ? "草稿已保存。"
              : "已下架。",
        );
    } catch (e) {
      setError(errorText(e, "操作失败"));
    } finally {
      setBusy(false);
    }
  }
  const previewStory = preview === null ? null : renderPracticeStory(draft);
  const previewNode = previewStory?.nodes.find((n) => n.id === preview);
  const issue = validation.success
    ? ""
    : validation.error.issues
        .map((i) => [i.path.join("."), i.message].filter(Boolean).join(" "))
        .join("；");
  return (
    <>
      <PageHead
        sticky
        title={id === "new" ? "新建成人练习" : "编辑成人练习"}
        actions={
          <EditorActions
            backTo={base}
            busy={busy || !ready}
            canRetire={status === "published"}
            actions={{
              save: () => void write("save"),
              publish: () => void write("publish"),
              retire: () => void write("retire"),
            }}
          />
        }
      />
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {message && <OkNotice>{message}</OkNotice>}
      {!ready ? (
        !error && <Loading />
      ) : (
        <fieldset className="adult-editor" disabled={busy}>
          <div className="field-grid">
            <label>
              标题
              <input
                value={draft.story.title}
                onChange={(e) => story({ title: e.target.value })}
              />
            </label>
            <label>
              题材
              <input
                value={draft.topic}
                onChange={(e) => patch({ topic: e.target.value })}
              />
            </label>
            <label>
              编号
              <input
                disabled={id !== "new"}
                value={draft.id}
                onChange={(e) => patch({ id: e.target.value })}
              />
            </label>
            <label>
              排列顺序
              <input
                type="number"
                min="0"
                max="99999"
                value={draft.sortOrder}
                onChange={(e) => patch({ sortOrder: Number(e.target.value) })}
              />
            </label>
            <label>
              桌面小景
              <select
                value={draft.setting ?? "sunroom"}
                onChange={(e) =>
                  patch({ setting: e.target.value as AdultPractice["setting"] })
                }
              >
                {practiceSettings.map((s) => (
                  <option key={s} value={s}>
                    {settings[s]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              挪花发生在哪一页
              <select
                value={draft.flowerMoveAt ?? ""}
                onChange={(e) =>
                  patch({ flowerMoveAt: e.target.value || undefined })
                }
              >
                <option value="">无</option>
                {draft.story.nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.title}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            场景预告
            <textarea
              rows={2}
              value={draft.story.synopsis}
              onChange={(e) => story({ synopsis: e.target.value })}
            />
          </label>
          <label>
            练习意图（每行一项）
            <textarea
              rows={3}
              value={draft.goals.join("\n")}
              onChange={(e) => patch({ goals: e.target.value.split("\n") })}
            />
          </label>
          <h3>情节与视角</h3>
          <p className="muted">
            可以从角色选择开始，让不同角色走向不同情节。没有后继选项的情节就是结局。
          </p>
          <div className="field-grid">
            <label>
              开场情节
              <select
                value={draft.story.entry}
                onChange={(e) => story({ entry: e.target.value })}
              >
                {draft.story.nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              正在编辑的情节
              <select
                value={node.id}
                onChange={(e) => setActive(e.target.value)}
              >
                {draft.story.nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.title} · {n.id}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="row-actions">
            <button
              disabled={draft.story.nodes.length >= 24}
              onClick={() => {
                const next = newNode(nodeKey(), node.scene);
                story({ nodes: [...draft.story.nodes, next] });
                setActive(next.id);
              }}
            >
              添加情节
            </button>
            <button
              disabled={
                node.id === draft.story.entry ||
                draft.story.nodes.some((n) =>
                  n.choices.some((c) => c.next === node.id),
                )
              }
              onClick={() => {
                const sheets = { ...draft.sheets };
                delete sheets[node.id];
                patch({
                  sheets,
                  flowerMoveAt:
                    draft.flowerMoveAt === node.id
                      ? undefined
                      : draft.flowerMoveAt,
                  story: {
                    ...draft.story,
                    nodes: draft.story.nodes.filter((n) => n.id !== node.id),
                  },
                });
                setActive(draft.story.entry);
              }}
            >
              移除未被引用的情节
            </button>
          </div>
          <div className="field-grid">
            <label>
              情节标题
              <input
                value={node.title}
                onChange={(e) => updateNode({ title: e.target.value })}
              />
            </label>
            <label>
              故事地点
              <select
                value={node.scene}
                onChange={(e) =>
                  updateNode({ scene: e.target.value as StoryNode["scene"] })
                }
              >
                {sceneRegistry.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            情节正文
            <textarea
              rows={4}
              value={node.text}
              onChange={(e) => updateNode({ text: e.target.value })}
            />
          </label>
          {node.choices.map((choice, i) => (
            <div className="row-actions" key={i}>
              <label>
                选项 {i + 1}
                <input
                  value={choice.label}
                  onChange={(e) =>
                    choices(
                      node.choices.map((c, j) =>
                        j === i ? { ...c, label: e.target.value } : c,
                      ),
                    )
                  }
                />
              </label>
              <label>
                前往情节
                <select
                  value={choice.next}
                  onChange={(e) =>
                    choices(
                      node.choices.map((c, j) =>
                        j === i ? { ...c, next: e.target.value } : c,
                      ),
                    )
                  }
                >
                  {draft.story.nodes
                    .filter((n) => n.id !== node.id)
                    .map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.title}
                      </option>
                    ))}
                </select>
              </label>
              <button
                onClick={() => choices(node.choices.filter((_, j) => j !== i))}
              >
                移除选项 {i + 1}
              </button>
            </div>
          ))}
          <button
            disabled={node.choices.length >= 4 || draft.story.nodes.length < 2}
            onClick={() =>
              choices([
                ...node.choices,
                {
                  label: "继续",
                  next: draft.story.nodes.find((n) => n.id !== node.id)!.id,
                },
              ])
            }
          >
            添加选项
          </button>
          {(node.kind === "ending" || sheet) && (
            <section>
              <h3>结局清单</h3>
              {!sheet ? (
                <button
                  onClick={() =>
                    setSheet({ title: "这次的结果", rows: [["约定", ""]] })
                  }
                >
                  添加清单
                </button>
              ) : (
                <>
                  <label>
                    清单标题
                    <input
                      value={sheet.title}
                      onChange={(e) =>
                        setSheet({ ...sheet, title: e.target.value })
                      }
                    />
                  </label>
                  {sheet.rows.map(([k, v], i) => (
                    <div className="row-actions" key={i}>
                      <label>
                        项目
                        <input
                          value={k}
                          onChange={(e) =>
                            setSheet({
                              ...sheet,
                              rows: sheet.rows.map((r, j) =>
                                j === i ? [e.target.value, v] : r,
                              ),
                            })
                          }
                        />
                      </label>
                      <label>
                        值
                        <input
                          value={v}
                          onChange={(e) =>
                            setSheet({
                              ...sheet,
                              rows: sheet.rows.map((r, j) =>
                                j === i ? [k, e.target.value] : r,
                              ),
                            })
                          }
                        />
                      </label>
                      <button
                        onClick={() =>
                          setSheet({
                            ...sheet,
                            rows: sheet.rows.filter((_, j) => j !== i),
                          })
                        }
                      >
                        移除项目
                      </button>
                    </div>
                  ))}
                  <div className="row-actions">
                    <button
                      onClick={() =>
                        setSheet({ ...sheet, rows: [...sheet.rows, ["", ""]] })
                      }
                    >
                      添加项目
                    </button>
                    <button
                      onClick={() =>
                        setSheet({
                          ...sheet,
                          bill: sheet.bill
                            ? undefined
                            : { income: 0, materials: 0, hours: 0, rate: 0 },
                        })
                      }
                    >
                      {sheet.bill ? "移除模拟账单" : "添加模拟账单"}
                    </button>
                    <button onClick={() => setSheet(undefined)}>
                      移除清单
                    </button>
                  </div>
                  {sheet.bill && (
                    <>
                      <div className="field-grid">
                        {(
                          [
                            ["income", "收入"],
                            ["materials", "材料"],
                            ["hours", "小时"],
                            ["rate", "每小时工价"],
                          ] as const
                        ).map(([key, name]) => (
                          <label key={key}>
                            {name}
                            <input
                              type="number"
                              min={0}
                              max={100000}
                              value={sheet.bill![key]}
                              onChange={(e) =>
                                setSheet({
                                  ...sheet,
                                  bill: {
                                    ...sheet.bill!,
                                    [key]: Number(e.target.value),
                                  },
                                })
                              }
                            />
                          </label>
                        ))}
                      </div>
                      <p className="muted">
                        正文或选项可用{" "}
                        <code>{"{{" + node.id + ".income}}"}</code>{" "}
                        引用收入，也可引用 materials、hours、rate。
                      </p>
                    </>
                  )}
                </>
              )}
            </section>
          )}
          <h3>发布前试玩</h3>
          {issue ? (
            <p className="muted">{issue}</p>
          ) : (
            <button onClick={() => setPreview(draft.story.entry)}>
              从头试玩草稿
            </button>
          )}
          {previewNode && !issue && (
            <section aria-label="草稿试玩">
              <h4>{previewNode.title}</h4>
              <p>{previewNode.text}</p>
              {previewNode.choices.map((c, i) => (
                <button key={i} onClick={() => setPreview(c.next)}>
                  {c.label}
                </button>
              ))}
              {draft.sheets?.[previewNode.id] && (
                <dl>
                  {practiceSheetRows(draft.sheets[previewNode.id]!).map(
                    ([k, v], i) => (
                      <div key={i}>
                        <dt>{k}</dt>
                        <dd>{v}</dd>
                      </div>
                    ),
                  )}
                </dl>
              )}
              <button onClick={() => setPreview(null)}>结束试玩</button>
            </section>
          )}
        </fieldset>
      )}
    </>
  );
}
