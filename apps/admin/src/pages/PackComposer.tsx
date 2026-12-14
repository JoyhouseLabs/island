import { activityRequirements } from "@island/contracts";
import { useState } from "react";
import type { Lesson, PlaceConfig } from "@island/contracts";
import type { ContentItem } from "../api";
type Source<T> = ContentItem<T> & { revision: string };
export type CourseSource = Source<Lesson>;
export type PlaceSource = Source<PlaceConfig>;

export default function PackComposer({
  lessons,
  places,
  busy,
  save,
}: {
  lessons: CourseSource[];
  places: PlaceSource[];
  busy: boolean;
  save: (plan: object) => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const chosen = lessons.filter((l) => selected.includes(l.id));
  const sites = places.filter((p) => selected.includes(p.id));
  const toggle = (id: string) =>
    setSelected((old) =>
      old.includes(id) ? old.filter((k) => k !== id) : [...old, id],
    );
  const pick = (id: string, label: string, disabled = false) => (
    <label key={id}>
      <input
        type="checkbox"
        checked={selected.includes(id)}
        disabled={disabled}
        onChange={() => toggle(id)}
      />
      {label}
    </label>
  );
  return (
    <details className="pack-export pack-compose">
      <summary>从本站课程和秘境制作地图包</summary>
      <p>
        从当前编辑稿制作快照，原稿不会更改。保存后在列表里试玩、导出或发布。修改内容请使用新版本。
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const get = (key: string) => String(data.get(key) ?? "").trim();
          const manifest = {
            schemaVersion: 1,
            id: get("pack"),
            version: get("version"),
            title: get("title"),
            author: get("author"),
            license: get("license"),
            requires: [
              "lessons@1",
              "places@1",
              ...activityRequirements(chosen.map((l) => l.definition)),
            ],
            lessons: chosen.map((l) => l.id),
            hints: chosen.flatMap((l) =>
              get("hint-" + l.id)
                ? [{ lesson: l.id, fallback: get("hint-" + l.id) }]
                : [],
            ),
            map: {
              entry: get("entry"),
              scenes: sites.map((p) => ({
                id: p.id,
                exits: data.getAll("exit-" + p.id),
                lessons: chosen
                  .filter((l) => get("at-" + l.id) === p.id)
                  .map((l) => l.id),
              })),
            },
          };
          save({
            manifest,
            rightsConfirmed: data.has("rights"),
            sources: [...chosen, ...sites].map(({ id, revision }) => ({
              id,
              revision,
            })),
            prerequisites: chosen.map((l) => ({
              lesson: l.id,
              requires: get("before-" + l.id) || null,
            })),
          });
        }}
      >
        <div className="toolbar">
          <label>
            包编号
            <input name="pack" placeholder="school-a/forest" required />
          </label>
          <label>
            包标题
            <input name="title" required maxLength={100} />
          </label>
          <label>
            版本号
            <input name="version" defaultValue="1.0.0" required />
          </label>
          <label>
            作者署名
            <input name="author" required maxLength={80} />
          </label>
          <label>
            授权范围
            <input name="license" required maxLength={240} />
          </label>
        </div>
        <fieldset>
          <legend>选课程 · {chosen.length} / 32</legend>
          <div className="pack-options">
            {lessons.map((l) => pick(l.id, l.definition.title))}
          </div>
        </fieldset>
        <fieldset>
          <legend>选秘境 · {sites.length} / 16</legend>
          <div className="pack-options">
            {places.map((p) =>
              pick(
                p.id,
                p.definition.name +
                  (p.definition.ambience?.assetId ? "（含站内音频）" : ""),
                !!p.definition.ambience?.assetId,
              ),
            )}
          </div>
          {!places.length && <p>请先在「场景（秘境）」里保存一个秘境草稿。</p>}
        </fieldset>
        {!!sites.length && (
          <>
            <label>
              地图入口
              <select name="entry" required>
                {sites.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.definition.name}
                  </option>
                ))}
              </select>
            </label>
            {sites.map((p) => (
              <fieldset key={p.id}>
                <legend>从{p.definition.name}可以去</legend>
                <div className="pack-options">
                  <label>
                    <input
                      type="checkbox"
                      name={"exit-" + p.id}
                      defaultChecked
                      value="island"
                    />
                    主岛
                  </label>
                  {sites
                    .filter((q) => p.id !== q.id)
                    .map((q) => (
                      <label key={q.id}>
                        <input
                          type="checkbox"
                          name={"exit-" + p.id}
                          value={q.id}
                        />
                        {q.definition.name}
                      </label>
                    ))}
                </div>
              </fieldset>
            ))}
            {chosen.map((l) => (
              <fieldset key={l.id}>
                <legend>{l.definition.title}</legend>
                <div className="toolbar">
                  <label>
                    开课地点
                    <select name={"at-" + l.id} required>
                      {sites.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.definition.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    先学哪门课
                    <select
                      name={"before-" + l.id}
                      defaultValue={l.definition.prerequisite ?? ""}
                    >
                      <option value="">无前置课</option>
                      {chosen
                        .filter((q) => q.id !== l.id)
                        .map((q) => (
                          <option key={q.id} value={q.id}>
                            {q.definition.title}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    观察提示
                    <input name={"hint-" + l.id} maxLength={80} />
                  </label>
                </div>
              </fieldset>
            ))}
          </>
        )}
        <label>
          <input required type="checkbox" name="rights" />
          我已核对课程、素材和署名，确认有权按以上范围分发。
        </label>
        <button
          disabled={
            busy ||
            !chosen.length ||
            !sites.length ||
            chosen.length > 32 ||
            sites.length > 16
          }
        >
          校验并保存待审核包
        </button>
      </form>
    </details>
  );
}
