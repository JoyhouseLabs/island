import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import type { KnowledgeCard } from "@island/contracts";
import { SPECIES } from "@island/contracts";
import { listAssets, listCards, publishCard, retireCard, saveCard } from "../api";
import { formatTime } from "../lib/format";
import { useContentEditor } from "../lib/useContentEditor";
import { useContentList } from "../lib/useContentList";
import { ContentEditorActions } from "../ui/ContentEditorActions";
import { EmptyState, ErrorNotice, Loading, OkNotice } from "../ui/Notices";
import { PageHead } from "../ui/PageHead";
import { StatusBadge } from "../ui/StatusBadge";
import { TableFrame } from "../ui/TableFrame";

const blank = (): KnowledgeCard => ({
  id: "",
  subject: "forage:crab",
  title: "",
  subtitle: "",
  taxa: { phylum: "", class: "", order: "", family: "" },
  facts: [],
  look: "",
});

/** The subjects a card most often describes; other valid subject ids
 *  (resident:…, content:…) can be typed in directly. */
const subjectOptions = [
  ...["petal", "pinecone", "mushroom", "shell", "starfish", "crab", "pebble", "mote"].map(
    (k) => `forage:${k}`,
  ),
  ...SPECIES.map((s) => `species:${s}`),
];

export default function Cards() {
  const { id } = useParams();
  return id === undefined ? <CardList /> : <CardEditor id={id} />;
}

function CardList() {
  const { items, error } = useContentList(listCards);
  return (
    <>
      <PageHead
        title="图鉴卡片"
        description="讲解采集物和动物的小卡片；内置的十二张可以用相同 id 覆盖。发布后在「岛屿配置」里装到某个人的岛上。"
        actions={
          <Link className="button" to="/cards/new">
            新卡片
          </Link>
        }
      />
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {!items ? (
        <Loading />
      ) : items.length === 0 ? (
        <EmptyState>还没有自建的卡片（内置卡片不在列表里）。</EmptyState>
      ) : (
        <TableFrame>
          <table>
            <thead>
              <tr>
                <th>标题</th>
                <th>id</th>
                <th>subject</th>
                <th>特性条数</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td>
                    <Link to={`/cards/${item.id}`}>
                      {item.definition.title || item.id}
                    </Link>
                  </td>
                  <td className="mono">{item.id}</td>
                  <td className="mono">{item.definition.subject}</td>
                  <td>{(item.definition.facts ?? []).length}</td>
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

function CardEditor({ id }: { id: string }) {
  const [images, setImages] = useState<Awaited<ReturnType<typeof listAssets>>>([]);
  useEffect(() => {
    void listAssets()
      .then((all) => setImages(all.filter((a) => a.kind === "image")))
      .catch(() => {});
  }, []);
  const editor = useContentEditor<KnowledgeCard>({
    id,
    blank: blank(),
    api: { list: listCards, save: saveCard, publish: publishCard, retire: retireCard },
    listPath: "/cards",
    notFound: "找不到这张卡片。",
    fromStored: (stored) => ({ ...blank(), ...stored }),
  });
  const {
    definition: card,
    setDefinition: setCard,
    item,
    isNew,
    message,
    error,
  } = editor;
  const set = (patch: Partial<KnowledgeCard>) =>
    setCard((c) => ({ ...c, ...patch }));
  const setTaxa = (patch: Partial<KnowledgeCard["taxa"]>) =>
    setCard((c) => ({ ...c, taxa: { ...c.taxa, ...patch } }));
  const setFact = (index: number, patch: Partial<{ label: string; text: string }>) =>
    setCard((c) => ({
      ...c,
      facts: c.facts.map((f, i) => (i === index ? { ...f, ...patch } : f)),
    }));
  return (
    <>
      <PageHead
        sticky
        title={isNew ? "新卡片" : `编辑：${card.title || id}`}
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
            backTo="/cards"
            editor={editor}
            canSave={!!card.id}
          />
        }
      />
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {message && <OkNotice>{message}</OkNotice>}
      <div className="form-grid">
        <label>
          id（小写字母、数字、连字符；覆盖内置卡请用相同 id）
          <input
            value={card.id}
            disabled={!isNew}
            onChange={(e) => set({ id: e.target.value })}
            placeholder="如 forage-crab、tuantuan-card"
          />
        </label>
        <label>
          标题（玩家可见）
          <input value={card.title} onChange={(e) => set({ title: e.target.value })} />
        </label>
        <label>
          副标题（一行分类，如：节肢动物门 · 甲壳纲 · 十足目）
          <input
            value={card.subtitle}
            onChange={(e) => set({ subtitle: e.target.value })}
          />
        </label>
        <label>
          subject（描述谁；可下拉选择或直接填写）
          <input
            list="card-subjects"
            value={card.subject}
            onChange={(e) => set({ subject: e.target.value as KnowledgeCard["subject"] })}
            placeholder="forage:crab / species:fox / resident:团团"
          />
          <datalist id="card-subjects">
            {subjectOptions.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </label>
        <label>
          门
          <input
            value={card.taxa.phylum}
            onChange={(e) => setTaxa({ phylum: e.target.value })}
            placeholder="如 节肢动物门"
          />
        </label>
        <label>
          纲
          <input
            value={card.taxa.class}
            onChange={(e) => setTaxa({ class: e.target.value })}
            placeholder="如 甲壳纲"
          />
        </label>
        <label>
          目
          <input
            value={card.taxa.order}
            onChange={(e) => setTaxa({ order: e.target.value })}
            placeholder="如 十足目"
          />
        </label>
        <label>
          科
          <input
            value={card.taxa.family}
            onChange={(e) => setTaxa({ family: e.target.value })}
          />
        </label>
        <label>
          配图（素材库图片）
          <select
            value={card.image ?? ""}
            onChange={(e) => set({ image: e.target.value || undefined })}
          >
            <option value="">无</option>
            {images.map((a) => (
              <option key={a.id} value={a.id}>
                {a.filename}
              </option>
            ))}
          </select>
        </label>
      </div>
      <h3>讲给孩子的一段话（会朗读的正文，≤200 字）</h3>
      <textarea
        rows={4}
        value={card.look}
        onChange={(e) => set({ look: e.target.value })}
        placeholder="用孩子听得懂的短句介绍它…"
      />
      <h3>特性（≤6 条）</h3>
      <div className="row-actions">
        <button
          disabled={card.facts.length >= 6}
          onClick={() => set({ facts: [...card.facts, { label: "", text: "" }] })}
        >
          加一条
        </button>
      </div>
      <table>
        <thead>
          <tr>
            <th>标签（≤8 字）</th>
            <th>内容（≤60 字）</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {card.facts.map((fact, i) => (
            <tr key={i}>
              <td>
                <input
                  value={fact.label}
                  onChange={(e) => setFact(i, { label: e.target.value })}
                  placeholder="走路"
                />
              </td>
              <td>
                <input
                  value={fact.text}
                  onChange={(e) => setFact(i, { text: e.target.value })}
                  placeholder="有八条腿，却喜欢横着走。"
                />
              </td>
              <td>
                <button
                  className="inline-remove"
                  onClick={() =>
                    set({ facts: card.facts.filter((_, k) => k !== i) })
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
