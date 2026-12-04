import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { lessonSchema, type Lesson, type LessonStep } from "@island/contracts";
import { api, type ContentItem } from "../api";
import { errorText } from "../lib/format";
import { useContentList } from "../lib/useContentList";
import { EditorActions } from "../ui/EditorActions";
import { EmptyState, ErrorNotice, Loading, OkNotice } from "../ui/Notices";
import { PageHead } from "../ui/PageHead";
import { StatusBadge } from "../ui/StatusBadge";
import { TableFrame } from "../ui/TableFrame";
import {
  StepFields,
  StepSummary,
  stepOfKind,
  stepTypeOptions,
} from "./lessons/activities";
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
/** What the import button hands to a lesson's page: the lesson it read. */
type Imported = { imported: Lesson };
export default function Lessons() {
  const { id } = useParams();
  return id ? <Editor key={id} id={id} /> : <LessonList />;
}
function LessonList() {
  const navigate = useNavigate();
  const { items, error } = useContentList(list);
  const [importError, setImportError] = useState("");
  /** A lesson file from this repository (content/lessons): read it, check
   *  it the way the server does, and open it in the editor as a draft. The
   *  file itself changes nothing; saving and publishing still do. */
  async function importFile(file: File | undefined) {
    setImportError("");
    if (!file) return;
    try {
      const parsed = lessonSchema.safeParse(JSON.parse(await file.text()));
      if (!parsed.success)
        throw new Error(parsed.error.issues[0]?.message ?? "格式不对");
      void navigate(`/lessons/${parsed.data.id}`, { state: { imported: parsed.data } satisfies Imported });
    } catch (e) {
      setImportError(errorText(e, "这个文件读不出来。"));
    }
  }
  return (
    <>
      <PageHead
        title="学习课程"
        description="发布后显示在学习中心；绑定书屋的课程也会出现在小狐狸的邀请中。已开始的学习固定原版本。"
        actions={
          <>
            <Link className="button" to="/lessons/new">
              新课程
            </Link>
            <label className="button">
              导入课程文件
              <input
                type="file"
                accept=".json,application/json"
                hidden
                aria-label="导入课程文件"
                onChange={(e) => void importFile(e.target.files?.[0])}
              />
            </label>
          </>
        }
      />
      {(error || importError) && <ErrorNotice>{error || importError}</ErrorNotice>}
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
  const location = useLocation();
  // A lesson read from a file: it opens as the draft, where a lesson that is
  // already here keeps its server draft until this one is saved.
  const [imported, setImported] = useState<Lesson | null>(() => {
    const state = location.state as Imported | null;
    return state?.imported.id === id ? state.imported : null;
  });
  const [lesson, setLesson] = useState<Lesson>(() =>
    id === "new" ? blank() : (imported ?? blank()),
  );
  const [item, setItem] = useState<ContentItem<Lesson> | null>(null),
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
        if (found) {
          if (!imported) setLesson(found.definition);
          setItem(found);
        } else if (!imported) throw new Error("课程不存在");
        setLoaded(true);
        // The import is read once; a reload goes back to what the server has.
        void navigate(location.pathname, { replace: true, state: null });
      })
      .catch((e) => setError(errorText(e, "读取失败")));
    // The import is only read the first time; `location` changes right after,
    // which is why it is not a dependency.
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
      setImported(null);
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
        title={
          id === "new" ? "新课程" : imported ? lesson.title || "导入的课程" : lesson.title
        }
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
            canSave={!preview && !!lesson.id}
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
      {imported && (
        <OkNotice>
          {item
            ? `已读入课程文件「${imported.title}」。这个编号已有课程：保存会替换草稿，已发布的版本不变，直到你再次发布。`
            : `已读入课程文件「${imported.title}」。核对后点「保存草稿」，它才会留在这里。`}
        </OkNotice>
      )}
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
                <StepSummary step={s} />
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
                  <label>
                    系列介绍（可选；同一系列的课程要写得一样）
                    <textarea
                      rows={3}
                      maxLength={300}
                      value={lesson.series.description ?? ""}
                      onChange={(e) => {
                        const { description: _before, ...rest } = lesson.series!;
                        set({
                          series: e.target.value
                            ? { ...rest, description: e.target.value }
                            : rest,
                        });
                      }}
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
                      onChange={(e) =>
                        step(i, stepOfKind(e.target.value as LessonStep["kind"], s))
                      }
                    >
                      {stepTypeOptions.map(({ kind, label }) => (
                        <option key={kind} value={kind}>
                          {label}
                        </option>
                      ))}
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
                  <StepFields step={s} onChange={(next) => step(i, next)} />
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
