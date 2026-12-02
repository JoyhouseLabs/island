import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import type { AnimalConfig } from "@island/contracts";
import { SPECIES, contentSceneSchema, speciesLabels } from "@island/contracts";
import {
  listAnimals,
  listAssets,
  publishAnimal,
  retireAnimal,
  saveAnimal,
} from "../api";
import { formatTime } from "../lib/format";
import { useContentEditor } from "../lib/useContentEditor";
import { useContentList } from "../lib/useContentList";
import { ContentEditorActions } from "../ui/ContentEditorActions";
import { EmptyState, ErrorNotice, Loading, OkNotice } from "../ui/Notices";
import { PageHead } from "../ui/PageHead";
import { StatusBadge } from "../ui/StatusBadge";
import { TableFrame } from "../ui/TableFrame";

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
  const { items, error } = useContentList(listAnimals);
  return (
    <>
      <PageHead
        title="动物"
        actions={
          <Link className="button" to="/animals/new">
            新动物
          </Link>
        }
      />
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {!items ? (
        <Loading />
      ) : items.length === 0 ? (
        <EmptyState>
          还没有配置过动物。配置发布后会走进对应场景。
        </EmptyState>
      ) : (
        <TableFrame>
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
                    <Link to={`/animals/${item.id}`}>
                      {item.definition.name || item.id}
                    </Link>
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

function AnimalEditor({ id }: { id: string }) {
  const [models, setModels] = useState<Awaited<ReturnType<typeof listAssets>>>([]);
  useEffect(() => {
    void listAssets()
      .then((all) => setModels(all.filter((a) => a.kind === "model")))
      .catch(() => {});
  }, []);
  const editor = useContentEditor<AnimalConfig>({
    id,
    blank: blank(),
    api: {
      list: listAnimals,
      save: saveAnimal,
      publish: publishAnimal,
      retire: retireAnimal,
    },
    listPath: "/animals",
    notFound: "找不到这只动物。",
  });
  const {
      definition: animal,
      setDefinition: setAnimal,
      item,
      isNew,
      message,
      error,
    } = editor;
  const set = (patch: Partial<AnimalConfig>) =>
    setAnimal((a) => ({ ...a, ...patch }));
  const setPlacement = (patch: Partial<AnimalConfig["placement"]>) =>
    setAnimal((a) => ({ ...a, placement: { ...a.placement, ...patch } }));
  const setPersona = (patch: Partial<NonNullable<AnimalConfig["persona"]>>) =>
    setAnimal((a) => ({
      ...a,
      persona: { temperament: "", speechStyle: "", likes: "", ...a.persona, ...patch },
    }));
  return (
    <>
      <PageHead
        sticky
        title={isNew ? "新动物" : `编辑：${animal.name || id}`}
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
            backTo="/animals"
            editor={editor}
            canSave={!!animal.id}
          />
        }
      />
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {message && <OkNotice>{message}</OkNotice>}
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
            {SPECIES.map((s) => (
              <option key={s} value={s}>
                {speciesLabels[s]}
              </option>
            ))}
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
            onChange={(e) => setPersona({ temperament: e.target.value })}
            placeholder="如：慢性子，爱打瞌睡，什么都想尝一口"
          />
        </label>
        <label className="wide">
          说话口吻
          <textarea
            rows={2}
            value={animal.persona?.speechStyle ?? ""}
            onChange={(e) => setPersona({ speechStyle: e.target.value })}
            placeholder="如：句子短短的，喜欢用叠词，爱提小问题"
          />
        </label>
        <label className="wide">
          喜欢什么
          <textarea
            rows={2}
            value={animal.persona?.likes ?? ""}
            onChange={(e) => setPersona({ likes: e.target.value })}
            placeholder="如：新雨后的泥巴味、听孩子读书"
          />
        </label>
        <label>
          对话模型
          <input
            value={animal.persona?.model ?? ""}
            onChange={(e) => setPersona({ model: e.target.value || undefined })}
            placeholder="留空用全局默认模型"
          />
        </label>
      </div>
      <p className="muted">
        留空人设的动物仍会出现在岛上，但没有「聊一聊」的深聊选项。
      </p>
    </>
  );
}
