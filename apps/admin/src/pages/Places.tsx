import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { PlaceConfig, PlaceProp } from "@island/contracts";
import {
  listAssets,
  listPlaces,
  publishPlace,
  retirePlace,
  savePlace,
  type ContentItem,
} from "../api";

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
  const [items, setItems] = useState<ContentItem<PlaceConfig>[] | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    listPlaces()
      .then(setItems)
      .catch((e) => setError(e instanceof Error ? e.message : "读取失败"));
  }, []);
  return (
    <>
      <header className="page-head">
        <h2>场景（秘境）</h2>
        <Link className="button" to="/places/new">
          新秘境
        </Link>
      </header>
      <p className="muted">
        发布后还要在「岛屿配置」里装到具体某个人的岛上，才会出现在那座岛的「更多小天地」。
      </p>
      {error && <p className="error">{error}</p>}
      {!items ? (
        <p className="muted">正在读取…</p>
      ) : items.length === 0 ? (
        <p className="muted">还没有配置过秘境。</p>
      ) : (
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
                  <Link to={`/places/${item.id}`}>{item.definition.name}</Link>
                </td>
                <td className="mono">{item.id}</td>
                <td>
                  {item.definition.ground.shape} · {item.definition.ground.size}
                  m
                </td>
                <td>{item.definition.props.length}</td>
                <td>
                  <span className={`badge ${item.status}`}>
                    {item.status === "published"
                      ? `已发布 v${item.published_version ?? "?"}`
                      : item.status === "retired"
                        ? "已下架"
                        : "草稿"}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function PlaceEditor({ id }: { id: string }) {
  const navigate = useNavigate();
  const [place, setPlace] = useState<PlaceConfig>(blank),
    [isNew, setIsNew] = useState(id === "new"),
    [item, setItem] = useState<ContentItem<PlaceConfig> | null>(null),
    [audios, setAudios] = useState<Awaited<ReturnType<typeof listAssets>>>([]),
    [message, setMessage] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    listAssets()
      .then((all) => setAudios(all.filter((a) => a.kind === "audio")))
      .catch(() => {});
    if (id === "new") return;
    void listPlaces()
      .then((items) => {
        const found = items.find((i) => i.id === id);
        if (!found) {
          setError("找不到这处秘境。");
          return;
        }
        setItem(found);
        setPlace({ ...blank(), ...found.definition });
        setIsNew(false);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "读取失败"));
  }, [id]);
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
  const save = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await savePlace(place);
      setMessage("草稿已保存。");
      if (isNew) {
        setIsNew(false);
        navigate(`/places/${place.id}`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy(false);
    }
  };
  const act = async (fn: () => Promise<unknown>, note: string) => {
    setBusy(true);
    setError("");
    try {
      await savePlace(place);
      await fn();
      setMessage(note);
      setItem((await listPlaces()).find((i) => i.id === place.id) ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  };
  /** Sprinkle a ring of trees and flowers inside the ground, for a quick start. */
  const scatter = (kind: "tree" | "flower", count: number) => {
    const half = place.ground.size / 2 - 6,
      next: PlaceProp[] = [];
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + Math.random() * 0.5,
        r = half * (0.45 + Math.random() * 0.5);
      next.push({
        kind,
        x:
          Math.round(
            (place.ground.shape === "disc"
              ? Math.cos(a) * r
              : (Math.random() * 2 - 1) * half) * 10,
          ) / 10,
        z: -Math.abs(Math.round(Math.sin(a) * r * 10) / 10),
        seed: Math.floor(Math.random() * 4294967295),
        scale: 1,
      });
    }
    set({
      props: [...place.props.filter((p) => p.kind !== kind), ...next].slice(
        0,
        60,
      ),
    });
  };
  return (
    <>
      <header className="page-head">
        <h2>{isNew ? "新秘境" : `编辑：${place.name || id}`}</h2>
        <div className="row-actions">
          <Link className="button" to="/places">
            返回列表
          </Link>
          {item?.status === "published" && (
            <button
              disabled={busy}
              onClick={() => void act(() => retirePlace(place.id), "已下架。")}
            >
              下架
            </button>
          )}
          {item && (
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                void act(() => publishPlace(place.id), "已发布新版本。")
              }
            >
              发布
            </button>
          )}
          <button
            className="primary"
            disabled={busy || !place.id}
            onClick={() => void save()}
          >
            保存草稿
          </button>
        </div>
      </header>
      {error && <p className="error">{error}</p>}
      {message && <p className="ok">{message}</p>}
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
          <input
            value={place.name}
            onChange={(e) => set({ name: e.target.value })}
          />
        </label>
        <label>
          一句话标语
          <input
            value={place.tagline}
            onChange={(e) => set({ tagline: e.target.value })}
          />
        </label>
        <label>
          英文小标
          <input
            value={place.eyebrow}
            onChange={(e) => set({ eyebrow: e.target.value })}
          />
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
              setGround({
                shape: e.target.value as PlaceConfig["ground"]["shape"],
              })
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
      <h3>道具（最多 60 件、4 盏灯、1 个池塘）</h3>
      <p className="muted">
        物件须完整位于地面内；南侧出生点到回家门的通道必须留空。新物理场景中物件具有实体碰撞，池塘为可踩踏的浅水装饰；动物与采集活动尚待迁入。
      </p>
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
                props: [
                  ...place.props,
                  {
                    kind: "pond",
                    x: -place.ground.size * 0.2,
                    z: 0,
                    scale: 1.2,
                  },
                ],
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
                  onChange={(e) =>
                    setProp(i, { scale: Number(e.target.value) })
                  }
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
