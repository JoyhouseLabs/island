import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import {
  lessonSchema,
  solidKinds,
  solidFacts,
  type Lesson,
  type LessonStep,
  type GeometryTask,
  type ModelTask,
  type SolidKind,
} from "@island/contracts";
import { api, type ContentItem } from "../api";
import { errorText } from "../lib/format";
import { useContentList } from "../lib/useContentList";
import { EditorActions } from "../ui/EditorActions";
import { EmptyState, ErrorNotice, Loading, OkNotice } from "../ui/Notices";
import { PageHead } from "../ui/PageHead";
import { StatusBadge } from "../ui/StatusBadge";
import { TableFrame } from "../ui/TableFrame";
const blank = (): Lesson => ({
  id: "",
  title: "",
  description: "",
  minutes: 10,
  trigger: "library",
  prerequisite: null,
  steps: [
    {
      id: "observe",
      kind: "reading",
      title: "观察一下",
      text: "一起找找你发现的特点。",
    },
  ],
});
const list = () => api<ContentItem<Lesson>[]>("/admin/lessons");
export default function Lessons() {
  const { id } = useParams();
  return id ? <Editor key={id} id={id} /> : <LessonList />;
}
function LessonList() {
  const { items, error } = useContentList(list);
  return (
    <>
      <PageHead
        title="学习课程"
        description="发布后显示在学习中心；绑定书屋的课程也会出现在小狐狸的邀请中。已开始的学习固定原版本。"
        actions={
          <Link className="button" to="/lessons/new">
            新课程
          </Link>
        }
      />
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {!items ? (
        <Loading />
      ) : items.length === 0 ? (
        <EmptyState>还没有课程。</EmptyState>
      ) : (
        <TableFrame>
          <table>
            <thead>
              <tr>
                <th>课程</th>
                <th>入口</th>
                <th>活动数</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td>
                    <Link to={`/lessons/${item.id}`}>
                      {item.definition.title || item.id}
                    </Link>
                  </td>
                  <td>
                    {item.definition.trigger === "library"
                      ? "书屋邀请"
                      : "学习中心"}
                  </td>
                  <td>{item.definition.steps.length}</td>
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
  const [lesson, setLesson] = useState<Lesson>(blank),
    [item, setItem] = useState<ContentItem<Lesson> | null>(null),
    [loaded, setLoaded] = useState(id === "new"),
    [message, setMessage] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [preview, setPreview] = useState(false);
  useEffect(() => {
    if (id === "new") return;
    void list()
      .then((items) => {
        const found = items.find((i) => i.id === id);
        if (!found) throw new Error("课程不存在");
        setLesson(found.definition);
        setItem(found);
        setLoaded(true);
      })
      .catch((e) => setError(errorText(e, "读取失败")));
  }, [id]);
  const set = (patch: Partial<Lesson>) =>
    setLesson((l) => ({ ...l, ...patch }));
  const step = (index: number, next: LessonStep) =>
    set({ steps: lesson.steps.map((s, i) => (i === index ? next : s)) });
  /** Run one of the editor's actions with its notices, then read back the
   *  lesson's state for the header. */
  async function run(fallback: string, action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (e) {
      setError(errorText(e, fallback));
    } finally {
      setBusy(false);
    }
  }
  /** Save the draft, or save it and then publish it as a new version. A new
   *  lesson moves on to its own address. */
  const save = (publish = false) =>
    run("保存失败", async () => {
      const valid = lessonSchema.safeParse(lesson);
      if (!valid.success)
        throw new Error(valid.error.issues[0]?.message ?? "请检查课程内容");
      await api(`/admin/lessons/${lesson.id}`, {
        method: "PUT",
        body: JSON.stringify({ definition: valid.data }),
      });
      if (publish) {
        const result = await api<{ version: number }>(
          `/admin/lessons/${lesson.id}/publish`,
          { method: "POST" },
        );
        setMessage(`第 ${result.version} 版已发布。`);
      } else setMessage("草稿已保存，学习者仍使用已发布的版本。");
      if (id === "new") void navigate(`/lessons/${lesson.id}`);
      else
        setItem(
          (await list()).find((i) => i.id === lesson.id) ?? null,
        );
    });
  const retire = () =>
    run("操作失败", async () => {
      await api(`/admin/lessons/${id}/retire`, { method: "POST" });
      setMessage("已下架，已开始的学习仍可继续。");
      setItem((await list()).find((i) => i.id === id) ?? null);
    });
  return (
    <>
      <PageHead
        sticky
        title={id === "new" ? "新课程" : lesson.title}
        meta={
          item && (
            <>
              <StatusBadge status={item.status} version={item.latest_version} />{" "}
              · 草稿版本 v{item.latest_version}
            </>
          )
        }
        actions={
          <EditorActions
            backTo="/lessons"
            form={preview ? undefined : "lesson-editor"}
            busy={busy}
            canSave={!preview}
            canRetire={item?.status === "published"}
            actions={{
              save: () => void save(),
              publish: () => void save(true),
              retire: () => void retire(),
            }}
          >
            <button type="button" onClick={() => setPreview((v) => !v)}>
              {preview ? "返回编辑" : "预览草稿"}
            </button>
          </EditorActions>
        }
      />
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {message && <OkNotice>{message}</OkNotice>}
      {loaded &&
        (preview ? (
          <section className="panel">
            <h1>{lesson.title}</h1>
            <p>{lesson.description}</p>
            <p>
              约 {lesson.minutes} 分钟 · {lesson.steps.length} 个活动
            </p>
            {lesson.steps.map((s, i) => (
              <article key={i}>
                <h3>
                  {i + 1}. {s.title}
                </h3>
                <p className="pre-wrap">{s.text}</p>
                {s.kind === "choice" && (
                  <ul>
                    {s.options.map((o, j) => (
                      <li key={j}>{o}</li>
                    ))}
                  </ul>
                )}
                {s.kind === "geometry-lab" && (
                  <p>
                    三维几何实验 · {s.geometry.mode}{" "}
                    {s.geometry.target &&
                      `· 目标：${solidFacts[s.geometry.target.solid].name}，高 ${s.geometry.target.height}，底面大小 ${s.geometry.target.size}`}
                  </p>
                )}
                {s.kind === "model-lab" && (
                  <p>
                    小模型实验 ·{" "}
                    {s.model.mode === "train"
                      ? "从样例训练"
                      : "继续训练适应新样例"}{" "}
                    · 训练误差需小于等于 0.01，并记录发现。
                  </p>
                )}
                {s.kind === "cat-shapes" && (
                  <p>
                    互动：调节小猫头宽、选择配色、记录一句发现。完成时需要填写发现。
                  </p>
                )}
              </article>
            ))}
            <p className="muted">这是内容预览，不会生成学习记录。</p>
          </section>
        ) : (
          <form
            id="lesson-editor"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <fieldset className="form-stack" disabled={busy}>
              <label>
                课程编号
                <input
                  required
                  disabled={id !== "new"}
                  value={lesson.id}
                  onChange={(e) => set({ id: e.target.value })}
                  placeholder="例如 forest-shapes"
                />
              </label>
              <label>
                标题
                <input
                  required
                  value={lesson.title}
                  onChange={(e) => set({ title: e.target.value })}
                />
              </label>
              <label>
                简介
                <textarea
                  required
                  rows={3}
                  value={lesson.description}
                  onChange={(e) => set({ description: e.target.value })}
                />
              </label>
              <label>
                学习目标（每行一个，最多 8 个）
                <textarea
                  rows={4}
                  value={lesson.goals?.join("\n") ?? ""}
                  onChange={(e) =>
                    set({
                      goals: e.target.value ? e.target.value.split("\n") : [],
                    })
                  }
                />
              </label>
              <label>
                系列编号（留空表示独立课程）
                <input
                  value={lesson.series?.id ?? ""}
                  onChange={(e) =>
                    set({
                      series: e.target.value
                        ? {
                            ...(lesson.series ?? {
                              title: "新的系列",
                              order: 1,
                            }),
                            id: e.target.value,
                          }
                        : undefined,
                    })
                  }
                />
              </label>
              {lesson.series && (
                <>
                  <label>
                    系列名称
                    <input
                      value={lesson.series.title}
                      onChange={(e) =>
                        set({
                          series: { ...lesson.series!, title: e.target.value },
                        })
                      }
                    />
                  </label>
                  <label>
                    系列顺序
                    <input
                      type="number"
                      min={1}
                      max={99}
                      value={lesson.series.order}
                      onChange={(e) =>
                        set({
                          series: {
                            ...lesson.series!,
                            order: Number(e.target.value),
                          },
                        })
                      }
                    />
                  </label>
                </>
              )}
              <label>
                预计分钟
                <input
                  type="number"
                  min={1}
                  max={120}
                  value={lesson.minutes}
                  onChange={(e) => set({ minutes: Number(e.target.value) })}
                />
              </label>
              <label>
                任务入口
                <select
                  value={lesson.trigger}
                  onChange={(e) =>
                    set({ trigger: e.target.value as Lesson["trigger"] })
                  }
                >
                  <option value="library">书屋邀请 + 学习中心</option>
                  <option value="anywhere">学习中心自由选择</option>
                </select>
              </label>
              <label>
                前置课程编号（可留空）
                <input
                  value={lesson.prerequisite ?? ""}
                  onChange={(e) =>
                    set({ prerequisite: e.target.value || null })
                  }
                />
              </label>
              {lesson.steps.map((s, i) => (
                <fieldset className="step" key={i}>
                  <legend>活动 {i + 1}</legend>
                  <label>
                    类型
                    <select
                      value={s.kind}
                      onChange={(e) => {
                        const base = { id: s.id, title: s.title, text: s.text };
                        if (e.target.value === "geometry-lab") {
                          step(i, {
                            ...base,
                            kind: "geometry-lab",
                            geometry: { mode: "observe" },
                          });
                          return;
                        }
                        if (e.target.value === "model-lab") {
                          step(i, {
                            ...base,
                            kind: "model-lab",
                            model: { mode: "train" },
                          });
                          return;
                        }
                        step(
                          i,
                          e.target.value === "choice"
                            ? {
                                ...base,
                                kind: "choice",
                                options: ["选项一", "选项二"],
                                correctIndex: 0,
                              }
                            : {
                                ...base,
                                kind: e.target.value as
                                  "reading" | "cat-shapes",
                              },
                        );
                      }}
                    >
                      <option value="reading">阅读与观察</option>
                      <option value="choice">单选活动</option>
                      <option value="cat-shapes">小猫形状创作</option>
                      <option value="geometry-lab">三维几何实验</option>
                      <option value="model-lab">模型训练实验</option>
                    </select>
                  </label>
                  <label>
                    活动编号
                    <input
                      value={s.id}
                      onChange={(e) => step(i, { ...s, id: e.target.value })}
                    />
                  </label>
                  <label>
                    活动标题
                    <input
                      value={s.title}
                      onChange={(e) => step(i, { ...s, title: e.target.value })}
                    />
                  </label>
                  <label>
                    引导文字
                    <textarea
                      rows={3}
                      value={s.text}
                      onChange={(e) => step(i, { ...s, text: e.target.value })}
                    />
                  </label>
                  {s.kind === "geometry-lab" && (
                    <>
                      <label>
                        实验重点
                        <select
                          value={s.geometry.mode}
                          onChange={(e) => {
                            const mode = e.target.value as GeometryTask["mode"];
                            step(i, {
                              ...s,
                              geometry: {
                                mode,
                                ...(mode === "parameters"
                                  ? {
                                      target: s.geometry.target ?? {
                                        solid: "cone",
                                        height: 2.6,
                                        size: 0.9,
                                      },
                                    }
                                  : {}),
                              },
                            });
                          }}
                        >
                          <option value="observe">观察形体</option>
                          <option value="formation">形成动画</option>
                          <option value="features">特征识别</option>
                          <option value="parameters">匹配目标参数</option>
                        </select>
                      </label>
                      {s.geometry.target && (
                        <>
                          <label>
                            目标形体
                            <select
                              value={s.geometry.target.solid}
                              onChange={(e) =>
                                step(i, {
                                  ...s,
                                  geometry: {
                                    ...s.geometry,
                                    target: {
                                      ...s.geometry.target!,
                                      solid: e.target.value as SolidKind,
                                    },
                                  },
                                })
                              }
                            >
                              {solidKinds.map((k) => (
                                <option key={k} value={k}>
                                  {solidFacts[k].name}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label>
                            目标高
                            <input
                              type="number"
                              min={0.8}
                              max={3.2}
                              step={0.1}
                              value={s.geometry.target.height}
                              onChange={(e) =>
                                step(i, {
                                  ...s,
                                  geometry: {
                                    ...s.geometry,
                                    target: {
                                      ...s.geometry.target!,
                                      height: Number(e.target.value),
                                    },
                                  },
                                })
                              }
                            />
                          </label>
                          <label>
                            目标底面大小（圆为半径，多边形为边长）
                            <input
                              type="number"
                              min={0.6}
                              max={2}
                              step={0.1}
                              value={s.geometry.target.size}
                              onChange={(e) =>
                                step(i, {
                                  ...s,
                                  geometry: {
                                    ...s.geometry,
                                    target: {
                                      ...s.geometry.target!,
                                      size: Number(e.target.value),
                                    },
                                  },
                                })
                              }
                            />
                          </label>
                        </>
                      )}
                    </>
                  )}
                  {s.kind === "model-lab" && (
                    <label>
                      实验类型
                      <select
                        value={s.model.mode}
                        onChange={(e) =>
                          step(i, {
                            ...s,
                            model: {
                              mode: e.target.value as ModelTask["mode"],
                            },
                          })
                        }
                      >
                        <option value="train">从样例训练</option>
                        <option value="adapt">继续训练适应新样例</option>
                      </select>
                    </label>
                  )}
                  {s.kind === "choice" && (
                    <>
                      <label>
                        选项（每行一个，2–6 个）
                        <textarea
                          rows={4}
                          value={s.options.join("\n")}
                          onChange={(e) =>
                            step(i, {
                              ...s,
                              options: e.target.value.split("\n"),
                            })
                          }
                        />
                      </label>
                      <label>
                        正确选项
                        <select
                          value={s.correctIndex}
                          onChange={(e) =>
                            step(i, {
                              ...s,
                              correctIndex: Number(e.target.value),
                            })
                          }
                        >
                          {s.options.map((o, j) => (
                            <option key={j} value={j}>
                              {j + 1}. {o}
                            </option>
                          ))}
                        </select>
                      </label>
                    </>
                  )}
                  <button
                    type="button"
                    disabled={lesson.steps.length <= 1}
                    onClick={() =>
                      set({ steps: lesson.steps.filter((_, n) => n !== i) })
                    }
                  >
                    删除活动
                  </button>
                </fieldset>
              ))}
              <button
                type="button"
                disabled={lesson.steps.length >= 20}
                onClick={() =>
                  set({
                    steps: [
                      ...lesson.steps,
                      {
                        id: `step-${crypto.randomUUID().slice(0, 8)}`,
                        kind: "reading",
                        title: "新的发现",
                        text: "写下活动引导。",
                      },
                    ],
                  })
                }
              >
                添加活动
              </button>
            </fieldset>
          </form>
        ))}
    </>
  );
}
