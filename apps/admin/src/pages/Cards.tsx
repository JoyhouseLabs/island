import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { KnowledgeCard } from "@island/contracts";
import { SPECIES } from "@island/contracts";
import {
  listAssets,
  listCards,
  publishCard,
  retireCard,
  saveCard,
  type ContentItem,
} from "../api";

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
  const [items, setItems] = useState<ContentItem<KnowledgeCard>[] | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    listCards()
      .then(setItems)
      .catch((e) => setError(e instanceof Error ? e.message : "读取失败"));
  }, []);
  return (
    <>
      <header className="page-head">
        <h2>图鉴卡片</h2>
        <Link className="button" to="/cards/new">
          新卡片
        </Link>
      </header>
      <p className="muted">
        讲解采集物和动物的小卡片；内置的十二张可以用相同 id 覆盖。发布后在「岛屿配置」里装到某个人的岛上。
      </p>
      {error && <p className="error">{error}</p>}
      {!items ? (
        <p className="muted">正在读取…</p>
      ) : items.length === 0 ? (
        <p className="muted">还没有自建的卡片（内置卡片不在列表里）。</p>
      ) : (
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
                  <Link to={`/cards/${item.id}`}>{item.definition.title}</Link>
                </td>
                <td className="mono">{item.id}</td>
                <td className="mono">{item.definition.subject}</td>
                <td>{item.definition.facts.length}</td>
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

function CardEditor({ id }: { id: string }) {
  const navigate = useNavigate();
  const [card, setCard] = useState<KnowledgeCard>(blank),
    [isNew, setIsNew] = useState(id === "new"),
    [item, setItem] = useState<ContentItem<KnowledgeCard> | null>(null),
    [images, setImages] = useState<Awaited<ReturnType<typeof listAssets>>>([]),
    [message, setMessage] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    listAssets()
      .then((all) => setImages(all.filter((a) => a.kind === "image")))
      .catch(() => {});
    if (id === "new") return;
    void listCards()
      .then((items) => {
        const found = items.find((i) => i.id === id);
        if (!found) {
          setError("找不到这张卡片。");
          return;
        }
        setItem(found);
        setCard({ ...blank(), ...found.definition });
        setIsNew(false);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "读取失败"));
  }, [id]);
  const set = (patch: Partial<KnowledgeCard>) =>
    setCard((c) => ({ ...c, ...patch }));
  const setTaxa = (patch: Partial<KnowledgeCard["taxa"]>) =>
    setCard((c) => ({ ...c, taxa: { ...c.taxa, ...patch } }));
  const setFact = (index: number, patch: Partial<{ label: string; text: string }>) =>
    setCard((c) => ({
      ...c,
      facts: c.facts.map((f, i) => (i === index ? { ...f, ...patch } : f)),
    }));
  const save = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await saveCard(card);
      setMessage("草稿已保存。");
      if (isNew) {
        setIsNew(false);
        navigate(`/cards/${card.id}`);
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
      await saveCard(card);
      await fn();
      setMessage(note);
      setItem((await listCards()).find((i) => i.id === card.id) ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <header className="page-head">
        <h2>{isNew ? "新卡片" : `编辑：${card.title || id}`}</h2>
        <div className="row-actions">
          <Link className="button" to="/cards">
            返回列表
          </Link>
          {item?.status === "published" && (
            <button
              disabled={busy}
              onClick={() => void act(() => retireCard(card.id), "已下架。")}
            >
              下架
            </button>
          )}
          {item && (
            <button
              className="primary"
              disabled={busy}
              onClick={() => void act(() => publishCard(card.id), "已发布新版本。")}
            >
              发布
            </button>
          )}
          <button className="primary" disabled={busy || !card.id} onClick={() => void save()}>
            保存草稿
          </button>
        </div>
      </header>
      {error && <p className="error">{error}</p>}
      {message && <p className="ok">{message}</p>}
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
