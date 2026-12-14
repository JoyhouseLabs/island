import PackMarket from "./PackMarket";
import { lazy, Suspense, useEffect, useState } from "react";
import type {
  PackComparison,
  CoursePack,
  PackPreview,
  PackRelease,
  ReleaseChange,
} from "@island/contracts";
import { api } from "../api";
import PackComposer, {
  type CourseSource,
  type PlaceSource,
} from "./PackComposer";
import { useConsoleRole } from "../session";
import { errorText } from "../lib/format";
import { PageHead } from "../ui/PageHead";
import { TableFrame } from "../ui/TableFrame";
import { Loading, EmptyState, ErrorNotice, OkNotice } from "../ui/Notices";
const MapEditor = lazy(
  () => import("../../../../open/apps/web/src/pack-space/MapEditor"),
);
const SpacePreview = lazy(
  () => import("../../../../open/apps/web/src/pack-space/SpacePreview"),
);
const Preview = lazy(
  () => import("../../../../open/apps/web/src/CoursePreview"),
);
const states = {
  pending: "待审核",
  published: "已发布",
  retired: "已下架",
  disabled: "已停用",
};
const verbs = {
  discard: "清理草稿",
  publish: "发布到本站",
  retire: "下架",
  disable: "紧急停用",
  restore: "恢复已有用户访问",
};
const impacts = {
  discard:
    "只清理从未发布的草稿文件，保留摘要与操作记录。重新导入同版本必须使用原文件，请先导出备份。",
  publish:
    "请核实作者、授权、内容和版本。新添加的用户将使用这一版，已有用户保留原版。",
  retire: "停止新添加。已添加的用户仍可学习。",
  disable: "这一版的所有用户都将停止学习。原有进度保留。",
  restore: "这一版的已有用户可继续学习，重新发布后才允许新用户添加。",
};
async function download(path: string, name: string, body?: object) {
  const response = await fetch("/api/admin/packs/" + path, {
    credentials: "same-origin",
    ...(body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  if (!response.ok)
    throw Error((await response.json()).error?.message ?? "下载失败");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(await response.blob());
  a.download = name + ".islandpack";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
export default function Packs() {
  const admin = useConsoleRole() === "admin";
  const [items, setItems] = useState<PackRelease[]>();
  const [lessons, setLessons] = useState<CourseSource[]>([]);
  const [places, setPlaces] = useState<PlaceSource[]>([]);
  const [diff, setDiff] = useState<PackComparison>();
  const [provider, showProvider] = useState<string | null>(null);
  const [design, setDesign] = useState<{ id?: string; pack?: CoursePack }>();
  const [preview, setPreview] = useState<PackPreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const load = async () => setItems(await api<PackRelease[]>("/admin/packs"));
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      setError(errorText(e, "操作失败，请刷新后再试。"));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void run(async () => {
      await load();
      if (admin) {
        const [courses, rooms] = await Promise.all([
          api<CourseSource[]>("/admin/lessons"),
          api<PlaceSource[]>("/admin/places"),
        ]);
        showProvider(
          (await api<{ label: string | null }>("/admin/packs/wish")).label,
        );
        setLessons(courses.filter((l) => l.status !== "retired"));
        setPlaces(rooms.filter((p) => p.status !== "retired"));
      }
    });
  }, [admin]);
  function upload(file?: File) {
    if (!file) return;
    void run(async () => {
      const form = new FormData();
      form.append("pack", file);
      const result = await api<{
        accepted: boolean;
        duplicate?: boolean;
        missing?: string[];
      }>("/admin/packs/import", { method: "POST", body: form });
      if (!result.accepted) {
        setError(
          "预检通过，本站尚不支持 " + result.missing?.join("、") + "。未导入。",
        );
        return;
      }
      setNotice(
        result.duplicate
          ? "此版本已存在，未重复导入。"
          : "已导入待审核版本。请试玩并核对授权后发布。",
      );
      await load();
    });
  }
  function change(row: PackRelease, action: ReleaseChange["action"]) {
    if (
      !confirm(
        verbs[action] +
          "《" +
          row.manifest.title +
          "》 v" +
          row.manifest.version +
          "？\n" +
          impacts[action],
      )
    )
      return;
    void run(async () => {
      await api("/admin/packs/" + row.id + "/change", {
        method: "POST",
        body: JSON.stringify({
          action,
          revision: row.revision,
          operation: crypto.randomUUID(),
        }),
      });
      await load();
      setNotice("操作成功。" + impacts[action]);
    });
  }
  if (design && admin)
    return (
      <Suspense fallback={<Loading />}>
        <MapEditor
          initial={design.pack}
          wish={
            provider
              ? {
                  label: provider,
                  generate: (input) =>
                    api("/admin/packs/wish", {
                      method: "POST",
                      body: JSON.stringify(input),
                      signal: AbortSignal.timeout(35000),
                    }),
                }
              : undefined
          }
          close={() => setDesign(undefined)}
          save={async (pack) => {
            const response = await api<{
              accepted: boolean;
              duplicate?: boolean;
              missing?: string[];
            }>(
              design.id
                ? "/admin/packs/" + design.id + "/design"
                : "/admin/packs/design",
              {
                method: "POST",
                body: JSON.stringify({ pack, rightsConfirmed: true }),
              },
            );
            if (!response.accepted)
              throw Error("本站缺少能力 " + response.missing?.join("、"));
            if (response.duplicate) throw Error("该版本已存在，请检查版本号。");
            await load();
          }}
        />
      </Suspense>
    );
  if (preview)
    return (
      <>
        <PageHead
          title="扩展管理"
          actions={
            <button onClick={() => setPreview(undefined)}>返回列表</button>
          }
        />
        <Suspense fallback={<Loading />}>
          {preview.manifest.schemaVersion === 2 ? (
            <SpacePreview
              pack={preview}
              renderLesson={(initial, onReturn) => (
                <Preview
                  consolePreview
                  pack={preview}
                  initial={initial}
                  onReturn={onReturn}
                />
              )}
            />
          ) : (
            <Preview consolePreview pack={preview} />
          )}
        </Suspense>
      </>
    );
  return (
    <>
      <PageHead
        title="扩展管理"
        description="本站支持单课、平地地图和多层地图包。导入后先试玩，核对署名、授权范围和来源。归档包含题解，请妥善保管。"
        actions={
          <>
            <button disabled={busy} onClick={() => void run(load)}>
              刷新列表
            </button>
            {admin && (
              <button disabled={busy} onClick={() => setDesign({})}>
                新建学习世界
              </button>
            )}
            {admin && (
              <label className="button primary">
                导入课程包
                <input
                  type="file"
                  aria-label="导入课程包"
                  accept=".islandpack"
                  hidden
                  disabled={busy}
                  onChange={(e) => {
                    upload(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </label>
            )}
          </>
        }
      />
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {notice && <OkNotice>{notice}</OkNotice>}
      {admin && <PackMarket items={items ?? []} reload={load} />}
      {admin && (
        <PackComposer
          lessons={lessons}
          places={places}
          busy={busy}
          save={(plan) =>
            void run(async () => {
              const result = await api<{
                accepted: boolean;
                duplicate?: boolean;
              }>("/admin/packs/compose", {
                method: "POST",
                body: JSON.stringify(plan),
              });
              if (!result.accepted) throw Error("请为所选课程添加秘境入口。");
              await load();
              setNotice(
                result.duplicate
                  ? "该版本已存在。"
                  : "已保存待审核包。请试玩并复核后发布。",
              );
            })
          }
        />
      )}
      {diff && (
        <section aria-label="版本差异">
          <h3>
            版本 {diff.base} → {diff.version}
          </h3>
          <p>增加文件　{diff.added.join("、") || "无"}</p>
          <p>改动文件　{diff.changed.join("、") || "无"}</p>
          <p>移除文件　{diff.removed.join("、") || "无"}</p>
          <button onClick={() => setDiff(undefined)}>关闭比较</button>
        </section>
      )}
      {admin && (
        <details className="pack-export">
          <summary>从本站已发布的课程导出</summary>
          <form
            className="toolbar"
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget),
                id = String(form.get("course"));
              const version = lessons.find((l) => l.id === id)?.latest_version;
              void run(() =>
                download("lessons/" + id + "/export", id, {
                  publisher: form.get("publisher"),
                  author: form.get("author"),
                  license: form.get("license"),
                  version,
                }),
              );
            }}
          >
            <label>
              课程
              <select name="course" required>
                <option value="">请选择</option>
                {lessons
                  .filter((l) => l.status === "published")
                  .map((l) => (
                    <option value={l.id} key={l.id}>
                      {l.id} · 第 {l.latest_version} 版
                    </option>
                  ))}
              </select>
            </label>
            <label>
              发布者编号
              <input
                name="publisher"
                pattern="[a-z0-9\-]{2,40}"
                required
                placeholder="school-a"
              />
            </label>
            <label>
              署名
              <input name="author" maxLength={80} required />
            </label>
            <label>
              授权说明
              <input name="license" maxLength={240} required />
            </label>
            <button disabled={busy} type="submit">
              导出课程包
            </button>
          </form>
          <p>
            导出所选课程的已发布快照。含前置课的课程暂不支持。请确认有权分发。
          </p>
        </details>
      )}
      {busy && <Loading />}
      {items &&
        (items.length === 0 ? (
          <EmptyState>尚未导入课程包。</EmptyState>
        ) : (
          <TableFrame>
            <table>
              <thead>
                <tr>
                  <th>来源与署名</th>
                  <th>版本</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((row) => {
                  const m = row.manifest;
                  const others = items.filter(
                    (i) =>
                      i.id !== row.id &&
                      i.source === row.source &&
                      i.manifest.id === m.id,
                  );
                  const actions: ReleaseChange["action"][] =
                    row.state === "pending"
                      ? ["publish", "discard"]
                      : row.state === "published"
                        ? ["retire", "disable"]
                        : row.state === "retired"
                          ? ["publish", "disable"]
                          : ["restore"];
                  return (
                    <tr key={row.id}>
                      <td>
                        <strong>{m.title}</strong>
                        <br />
                        {m.id} · {m.author}
                        <br />
                        <small>
                          {row.source === "local-file"
                            ? "本地文件"
                            : row.source}
                        </small>
                        <details>
                          <summary>授权与摘要</summary>
                          <p>{m.license}</p>
                          <code className="pack-digest">
                            SHA-256 {row.sha256}
                          </code>
                        </details>
                      </td>
                      <td>
                        {m.version}
                        <p>
                          {m.lessons.length} 门课 · {m.map?.scenes.length ?? 0}{" "}
                          处场景 · {Math.ceil(row.bytes / 1024)} KiB
                        </p>
                        <p>
                          绑定 {row.references} 人 · 已添加 {row.active} 人
                        </p>
                        {!!others.length && (
                          <select
                            aria-label={"比较 " + m.version}
                            value=""
                            onChange={(e) => {
                              const base = e.currentTarget.value;
                              if (base)
                                void run(async () =>
                                  setDiff(
                                    await api<PackComparison>(
                                      "/admin/packs/" +
                                        row.id +
                                        "/compare/" +
                                        base,
                                    ),
                                  ),
                                );
                            }}
                          >
                            <option value="">选择对照版本</option>
                            {others.map((b) => (
                              <option value={b.id} key={b.id}>
                                {b.manifest.version}
                              </option>
                            ))}
                          </select>
                        )}
                      </td>
                      <td>{states[row.state]}</td>
                      <td>
                        <div className="button-row">
                          <button
                            disabled={busy}
                            onClick={() =>
                              void run(async () =>
                                setPreview(
                                  await api<PackPreview>(
                                    "/admin/packs/" + row.id + "/preview",
                                  ),
                                ),
                              )
                            }
                          >
                            试玩
                          </button>
                          {admin && m.map && (
                            <button
                              disabled={busy}
                              onClick={() =>
                                run(async () => {
                                  const pack = await api<CoursePack>(
                                    "/admin/packs/" + row.id + "/design",
                                  );
                                  setDesign({ id: row.id, pack });
                                })
                              }
                            >
                              编辑地图
                            </button>
                          )}
                          {admin && (
                            <>
                              <button
                                disabled={busy}
                                onClick={() =>
                                  void run(() =>
                                    download(
                                      row.id + "/archive",
                                      m.id.replace("/", "-") + "-" + m.version,
                                    ),
                                  )
                                }
                              >
                                导出原包
                              </button>
                              {row.publishBlocked &&
                                actions.includes("publish") && (
                                  <small>{row.publishBlocked}</small>
                                )}
                              {actions.map((a) => (
                                <button
                                  key={a}
                                  disabled={
                                    busy ||
                                    (a === "publish" && !!row.publishBlocked)
                                  }
                                  onClick={() => change(row, a)}
                                >
                                  {verbs[a]}
                                </button>
                              ))}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableFrame>
        ))}
    </>
  );
}
