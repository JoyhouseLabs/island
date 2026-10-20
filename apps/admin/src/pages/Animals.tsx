import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { AnimalConfig } from "@island/contracts";
import { contentSceneSchema } from "@island/contracts";
import {
  listAnimals,
  listAssets,
  publishAnimal,
  retireAnimal,
  saveAnimal,
  type ContentItem,
} from "../api";

const scenes = contentSceneSchema.options;
const blank = (): AnimalConfig => ({
  id: "",
  name: "",
  species: "panda",
  placement: { scene: "island", x: -20, z: 20, wander: 10 },
});

export default function Animals() {
  const { id } = useParams();
  return id === undefined ? <AnimalList /> : <AnimalEditor id={id} />;
}

function AnimalList() {
  const [items, setItems] = useState<ContentItem<AnimalConfig>[] | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    listAnimals()
      .then(setItems)
      .catch((e) => setError(e instanceof Error ? e.message : "读取失败"));
  }, []);
  return (
    <>
      <header className="page-head">
        <h2>动物</h2>
        <Link className="button" to="/animals/new">
          新动物
        </Link>
      </header>
      {error && <p className="error">{error}</p>}
      {!items ? (
        <p className="muted">正在读取…</p>
      ) : items.length === 0 ? (
        <p className="muted">还没有配置过动物。配置发布后会走进对应场景。</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>名字</th>
              <th>id</th>
              <th>物种</th>
              <th>场景</th>
              <th>人设</th>
              <th>状态</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id}>
                <td>
                  <Link to={`/animals/${item.id}`}>{item.definition.name}</Link>
                </td>
                <td className="mono">{item.id}</td>
                <td>
                  {item.definition.species === "custom"
                    ? "自定义模型"
                    : item.definition.species}
                </td>
                <td>{item.definition.placement.scene}</td>
                <td>{item.definition.persona ? "已配置" : "—"}</td>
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

function AnimalEditor({ id }: { id: string }) {
  const navigate = useNavigate();
  const [animal, setAnimal] = useState<AnimalConfig>(blank),
    [isNew, setIsNew] = useState(id === "new"),
    [item, setItem] = useState<ContentItem<AnimalConfig> | null>(null),
    [models, setModels] = useState<Awaited<ReturnType<typeof listAssets>>>([]),
    [message, setMessage] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    listAssets()
      .then((all) => setModels(all.filter((a) => a.kind === "model")))
      .catch(() => {});
    if (id === "new") return;
    void listAnimals()
      .then((items) => {
        const found = items.find((i) => i.id === id);
        if (!found) {
          setError("找不到这只动物。");
          return;
        }
        setItem(found);
        setAnimal(found.definition);
        setIsNew(false);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "读取失败"));
  }, [id]);
  const set = (patch: Partial<AnimalConfig>) =>
    setAnimal((a) => ({ ...a, ...patch }));
  const setPlacement = (patch: Partial<AnimalConfig["placement"]>) =>
    setAnimal((a) => ({ ...a, placement: { ...a.placement, ...patch } }));
  const save = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await saveAnimal(animal);
      setMessage("草稿已保存。");
      if (isNew) {
        setIsNew(false);
        navigate(`/animals/${animal.id}`);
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
      await saveAnimal(animal);
      await fn();
      setMessage(note);
      setItem(
        (await listAnimals()).find((i) => i.id === animal.id) ?? null,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <header className="page-head">
        <h2>{isNew ? "新动物" : `编辑：${animal.name || id}`}</h2>
        <div className="row-actions">
          <Link className="button" to="/animals">
            返回列表
          </Link>
          {item?.status === "published" && (
            <button
              disabled={busy}
              onClick={() => void act(() => retireAnimal(animal.id), "已下架。")}
            >
              下架
            </button>
          )}
          {item && (
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                void act(() => publishAnimal(animal.id), "已发布新版本。")
              }
            >
              发布
            </button>
          )}
          <button className="primary" disabled={busy || !animal.id} onClick={() => void save()}>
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
            value={animal.id}
            disabled={!isNew}
            onChange={(e) => set({ id: e.target.value })}
            placeholder="如 xiaohai-turtle"
          />
        </label>
        <label>
          名字（孩子会看到并和它说话）
          <input value={animal.name} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <label>
          物种
          <select
            value={animal.species}
            onChange={(e) =>
              set({ species: e.target.value as AnimalConfig["species"] })
            }
          >
            <option value="fox">狐狸</option>
            <option value="panda">熊猫</option>
            <option value="giraffe">长颈鹿</option>
            <option value="wolf">狼</option>
            <option value="custom">自定义模型</option>
          </select>
        </label>
        {animal.species === "custom" && (
          <label>
            GLB 素材（先在素材库上传）
            <select
              value={animal.assetId ?? ""}
              onChange={(e) => set({ assetId: e.target.value || undefined })}
            >
              <option value="">请选择</option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.filename}（{(m.bytes / 1024 / 1024).toFixed(1)}MB）
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          安放场景
          <select
            value={animal.placement.scene}
            onChange={(e) =>
              setPlacement({
                scene: e.target.value as AnimalConfig["placement"]["scene"],
              })
            }
          >
            {scenes.map((s) => (
              <option key={s} value={s}>
                {s === "island" ? "主岛" : s}
              </option>
            ))}
          </select>
        </label>
        <label>
          位置 x（-160 ~ 160）
          <input
            type="number"
            value={animal.placement.x}
            onChange={(e) => setPlacement({ x: Number(e.target.value) })}
          />
        </label>
        <label>
          位置 z（-135 ~ 135）
          <input
            type="number"
            value={animal.placement.z}
            onChange={(e) => setPlacement({ z: Number(e.target.value) })}
          />
        </label>
        <label>
          活动半径（米）
          <input
            type="number"
            value={animal.placement.wander}
            onChange={(e) => setPlacement({ wander: Number(e.target.value) })}
          />
        </label>
      </div>
      <h3>性格人设（供「聊一聊」大模型对话使用）</h3>
      <div className="form-grid">
        <label className="wide">
          性格（它是怎样的伙伴）
          <textarea
            rows={2}
            value={animal.persona?.temperament ?? ""}
            onChange={(e) =>
              set({
                persona: {
                  temperament: e.target.value,
                  speechStyle: animal.persona?.speechStyle ?? "",
                  likes: animal.persona?.likes ?? "",
                },
              })
            }
            placeholder="如：慢性子，爱打瞌睡，什么都想尝一口"
          />
        </label>
        <label className="wide">
          说话口吻
          <textarea
            rows={2}
            value={animal.persona?.speechStyle ?? ""}
            onChange={(e) =>
              set({
                persona: {
                  temperament: animal.persona?.temperament ?? "",
                  speechStyle: e.target.value,
                  likes: animal.persona?.likes ?? "",
                },
              })
            }
            placeholder="如：句子短短的，喜欢用叠词，爱提小问题"
          />
        </label>
        <label className="wide">
          喜欢什么
          <textarea
            rows={2}
            value={animal.persona?.likes ?? ""}
            onChange={(e) =>
              set({
                persona: {
                  temperament: animal.persona?.temperament ?? "",
                  speechStyle: animal.persona?.speechStyle ?? "",
                  likes: e.target.value,
                },
              })
            }
            placeholder="如：新雨后的泥巴味、听孩子读书"
          />
        </label>
      </div>
      <p className="muted">
        留空人设的动物仍会出现在岛上，但没有「聊一聊」的深聊选项。
      </p>
    </>
  );
}
