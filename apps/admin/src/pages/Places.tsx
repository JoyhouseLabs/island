import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import type { PlaceConfig, PlaceProp } from "@island/contracts";
import {
  listAssets,
  listPlaces,
  publishPlace,
  retirePlace,
  savePlace,
} from "../api";
import { formatTime } from "../lib/format";
import { useContentEditor } from "../lib/useContentEditor";
import { useContentList } from "../lib/useContentList";
import { ContentEditorActions } from "../ui/ContentEditorActions";
import { EmptyState, ErrorNotice, Loading, OkNotice } from "../ui/Notices";
import { PageHead } from "../ui/PageHead";
import { StatusBadge } from "../ui/StatusBadge";
import { TableFrame } from "../ui/TableFrame";

const blank = (): PlaceConfig => ({
  id: "",
  name: "",
  tagline: "",
  eyebrow: "A PLACE TO WANDER",
  accent: "#6f8d63",
  ground: { shape: "disc", size: 60, color: "#a8b58c" },
  sky: { day: "#c5d5bb", night: "#172d39", stars: 1800 },
  ambience: { volume: 0.5 },
  props: [],
});

const propKinds: PlaceProp["kind"][] = [
  "tree",
  "flower",
  "bench",
  "rock",
  "lamp",
  "pond",
];

export default function Places() {
  const { id } = useParams();
  return id === undefined ? <PlaceList /> : <PlaceEditor id={id} />;
}

function PlaceList() {
  const { items, error } = useContentList(listPlaces);
  return (
    <>
      <PageHead
        title="场景（秘境）"
        description="发布后还要在「岛屿配置」里装到具体某个人的岛上，才会出现在那座岛的「更多小天地」。"
        actions={
          <Link className="button" to="/places/new">
            新秘境
          </Link>
        }
      />
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {!items ? (
        <Loading />
      ) : items.length === 0 ? (
        <EmptyState>还没有配置过秘境。</EmptyState>
      ) : (
        <TableFrame>
          <table>
            <thead>
              <tr>
                <th>名字</th>
                <th>id</th>
                <th>地面</th>
                <th>道具</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td>
                    <Link to={`/places/${item.id}`}>
                      {item.definition.name || item.id}
                    </Link>
                  </td>
                  <td className="mono">{item.id}</td>
                  <td>
                    {item.definition.ground.shape} ·{" "}
                    {item.definition.ground.size}m
                  </td>
                  <td>{(item.definition.props ?? []).length}</td>
                  <td>
                    <StatusBadge
                      status={item.status}
                      version={item.published_version}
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

function PlaceEditor({ id }: { id: string }) {
  const [audios, setAudios] = useState<Awaited<ReturnType<typeof listAssets>>>([]);
  useEffect(() => {
    void listAssets()
      .then((all) => setAudios(all.filter((a) => a.kind === "audio")))
      .catch(() => {});
  }, []);
  const editor = useContentEditor<PlaceConfig>({
    id,
    blank: blank(),
    api: { list: listPlaces, save: savePlace, publish: publishPlace, retire: retirePlace },
    listPath: "/places",
    notFound: "找不到这处秘境。",
    fromStored: (stored) => ({ ...blank(), ...stored }),
  });
  const {
      definition: place,
      setDefinition: setPlace,
      item,
      isNew,
      message,
      error,
    } = editor;
  const set = (patch: Partial<PlaceConfig>) =>
    setPlace((p) => ({ ...p, ...patch }));
  const setGround = (patch: Partial<PlaceConfig["ground"]>) =>
    setPlace((p) => ({ ...p, ground: { ...p.ground, ...patch } }));
  const setSky = (patch: Partial<PlaceConfig["sky"]>) =>
    setPlace((p) => ({ ...p, sky: { ...p.sky, ...patch } }));
  const setProp = (index: number, patch: Partial<PlaceProp>) =>
    setPlace((p) => ({
      ...p,
      props: p.props.map((x, i) => (i === index ? { ...x, ...patch } : x)),
    }));
  /** Sprinkle a ring of trees and flowers inside the ground, for a quick start. */
  const scatter = (kind: "tree" | "flower", count: number) => {
    const half = place.ground.size / 2 - 6,
      next: PlaceProp[] = [];
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + Math.random() * 0.5,
        r = half * (0.45 + Math.random() * 0.5);
      next.push({
        kind,
        x: Math.round((place.ground.shape === "disc"
          ? Math.cos(a) * r
          : (Math.random() * 2 - 1) * half) * 10) / 10,
        z: Math.round(Math.sin(a) * r * 10) / 10,
        seed: Math.floor(Math.random() * 4294967295),
        scale: 1,
      });
    }
    set({ props: [...place.props.filter((p) => p.kind !== kind), ...next].slice(0, 60) });
  };
  return (
    <>
      <PageHead
        sticky
        title={isNew ? "新秘境" : `编辑：${place.name || id}`}
        meta={
          item && (
            <>
              <StatusBadge
                status={item.status}
                version={item.published_version}
              />{" "}
              · 草稿版本 v{item.latest_version} · {formatTime(item.updated_at)}
            </>
          )
        }
        actions={
          <ContentEditorActions
            backTo="/places"
            editor={editor}
            canSave={!!place.id}
          />
        }
      />
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {message && <OkNotice>{message}</OkNotice>}
      <div className="form-grid">
        <label>
          id（小写字母、数字、连字符）
          <input
            value={place.id}
            disabled={!isNew}
            onChange={(e) => set({ id: e.target.value })}
            placeholder="如 moon-valley"
          />
        </label>
        <label>
          名字（玩家可见）
          <input value={place.name} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <label>
          一句话标语
          <input value={place.tagline} onChange={(e) => set({ tagline: e.target.value })} />
        </label>
        <label>
          英文小标
          <input value={place.eyebrow} onChange={(e) => set({ eyebrow: e.target.value })} />
        </label>
        <label>
          主题色
          <input
            type="color"
            value={place.accent}
            onChange={(e) => set({ accent: e.target.value })}
          />
        </label>
        <label>
          地面形状
          <select
            value={place.ground.shape}
            onChange={(e) =>
              setGround({ shape: e.target.value as PlaceConfig["ground"]["shape"] })
            }
          >
            <option value="disc">圆形</option>
            <option value="square">方形</option>
          </select>
        </label>
        <label>
          地面尺寸（30–120 米）
          <input
            type="number"
            min={30}
            max={120}
            value={place.ground.size}
            onChange={(e) => setGround({ size: Number(e.target.value) })}
          />
        </label>
        <label>
          地面颜色
          <input
            type="color"
            value={place.ground.color}
            onChange={(e) => setGround({ color: e.target.value })}
          />
        </label>
        <label>
          白天天空
          <input
            type="color"
            value={place.sky.day}
            onChange={(e) => setSky({ day: e.target.value })}
          />
        </label>
        <label>
          夜晚天空
          <input
            type="color"
            value={place.sky.night}
            onChange={(e) => setSky({ night: e.target.value })}
          />
        </label>
        <label>
          星星数量（0–3000）
          <input
            type="number"
            min={0}
            max={3000}
            value={place.sky.stars}
            onChange={(e) => setSky({ stars: Number(e.target.value) })}
          />
        </label>
      </div>
      <h3>环境声（素材库音频）</h3>
      <div className="form-grid">
        <label>
          音频
          <select
            value={place.ambience.assetId ?? ""}
            onChange={(e) =>
              set({
                ambience: {
                  assetId: e.target.value || undefined,
                  volume: place.ambience.volume,
                },
              })
            }
          >
            <option value="">无</option>
            {audios.map((a) => (
              <option key={a.id} value={a.id}>
                {a.filename}
              </option>
            ))}
          </select>
        </label>
        <label>
          音量（{(place.ambience.volume * 100).toFixed(0)}%）
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={place.ambience.volume}
            onChange={(e) =>
              set({
                ambience: {
                  assetId: place.ambience.assetId,
                  volume: Number(e.target.value),
                },
              })
            }
          />
        </label>
      </div>
      <h3>
        道具（≤60；树/花/长椅沿用主岛渲染，石头/灯/池塘各有造型；动物在「动物」页安放）
      </h3>
      <div className="row-actions">
        <button onClick={() => scatter("tree", 8)}>随机撒 8 棵树</button>
        <button onClick={() => scatter("flower", 10)}>随机撒 10 片花</button>
        <button
          onClick={() =>
            set({
              props: [
                ...place.props,
                { kind: "rock", x: 4, z: -6, scale: 1, seed: 7 },
              ],
            })
          }
        >
          加一块石头
        </button>
        <button
          onClick={() =>
            set({
              props: [...place.props, { kind: "lamp", x: -4, z: -4, scale: 1 }],
            })
          }
        >
          加一盏灯
        </button>
        {!place.props.some((p) => p.kind === "pond") && (
          <button
            onClick={() =>
              set({
                props: [...place.props, { kind: "pond", x: -10, z: 8, scale: 1.2 }],
              })
            }
          >
            加一个池塘
          </button>
        )}
        <button
          onClick={() =>
            set({
              props: [...place.props, { kind: "bench", x: 0, z: -8, scale: 1 }],
            })
          }
        >
          加一把长椅
        </button>
      </div>
      <table>
        <thead>
          <tr>
            <th>类型</th>
            <th>x</th>
            <th>z</th>
            <th>种子</th>
            <th>大小</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {place.props.map((prop, i) => (
            <tr key={i}>
              <td>
                <select
                  value={prop.kind}
                  onChange={(e) =>
                    setProp(i, { kind: e.target.value as PlaceProp["kind"] })
                  }
                >
                  {propKinds.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </td>
              <td>
                <input
                  type="number"
                  value={prop.x}
                  onChange={(e) => setProp(i, { x: Number(e.target.value) })}
                />
              </td>
              <td>
                <input
                  type="number"
                  value={prop.z}
                  onChange={(e) => setProp(i, { z: Number(e.target.value) })}
                />
              </td>
              <td>
                <input
                  type="number"
                  value={prop.seed ?? 0}
                  onChange={(e) =>
                    setProp(i, { seed: Math.floor(Number(e.target.value)) })
                  }
                />
              </td>
              <td>
                <input
                  type="number"
                  step={0.1}
                  min={0.5}
                  max={2}
                  value={prop.scale}
                  onChange={(e) => setProp(i, { scale: Number(e.target.value) })}
                />
              </td>
              <td>
                <button
                  className="inline-remove"
                  onClick={() =>
                    set({ props: place.props.filter((_, k) => k !== i) })
                  }
                >
                  删除
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
