import { useEffect, useState } from "react";
import type { AnimalConfig, Book, PlaceConfig } from "@island/contracts";
import {
  installItem,
  listAnimals,
  listBooks,
  listInstalls,
  listPlaces,
  searchUsers,
  uninstallItem,
  type ContentItem,
  type IslandInstall,
  type IslandUser,
} from "../api";
import { errorText } from "../lib/format";
import { EmptyState, ErrorNotice, Loading } from "../ui/Notices";
import { PageHead } from "../ui/PageHead";
import { TableFrame } from "../ui/TableFrame";

type CatalogEntry = { id: string; name: string; kind: "book" | "animal" | "place" };

function publishedName(item: ContentItem<Book | AnimalConfig | PlaceConfig>) {
  const definition = item.definition as { name?: string; title?: string };
  return definition.title || definition.name || item.id;
}

export default function Islands() {
  const [query, setQuery] = useState("");
  const [users, setUsers] = useState<IslandUser[] | null>(null);
  const [selected, setSelected] = useState<IslandUser | null>(null);
  const [installs, setInstalls] = useState<IslandInstall[]>([]);
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  const [itemId, setItemId] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Promise.all([listBooks(), listAnimals(), listPlaces()])
      .then(([books, animals, places]) => {
        const rows: CatalogEntry[] = [
          ...books
            .filter((item) => item.status === "published")
            .map((item) => ({
              id: item.id,
              name: publishedName(item),
              kind: "book" as const,
            })),
          ...animals
            .filter((item) => item.status === "published")
            .map((item) => ({
              id: item.id,
              name: publishedName(item),
              kind: "animal" as const,
            })),
          ...places
            .filter((item) => item.status === "published")
            .map((item) => ({
              id: item.id,
              name: publishedName(item),
              kind: "place" as const,
            })),
        ];
        setCatalog(rows);
      })
      .catch((e) => setError(errorText(e, "读取目录失败")));
  }, []);

  const loadUsers = (q: string) => {
    setError("");
    searchUsers(q)
      .then((res) => setUsers(res.users))
      .catch((e) => setError(errorText(e, "找不到人")));
  };
  useEffect(() => {
    loadUsers("");
  }, []);

  const openUser = (user: IslandUser) => {
    setSelected(user);
    setError("");
    listInstalls(user.id)
      .then((res) => setInstalls(res.installs))
      .catch((e) => setError(errorText(e, "读取配置失败")));
  };

  const install = async () => {
    if (!selected || !itemId) return;
    setBusy(true);
    setError("");
    try {
      await installItem(selected.id, itemId);
      setInstalls((await listInstalls(selected.id)).installs);
      setItemId("");
    } catch (e) {
      setError(errorText(e, "没装上"));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id: string) => {
    if (!selected) return;
    setBusy(true);
    setError("");
    try {
      await uninstallItem(selected.id, id);
      setInstalls((await listInstalls(selected.id)).installs);
    } catch (e) {
      setError(errorText(e, "没卸下"));
    } finally {
      setBusy(false);
    }
  };

  const available = catalog.filter(
    (item) => !installs.some((row) => row.itemId === item.id),
  );
  return (
    <>
      <PageHead
        title="岛屿配置"
        description="每座岛按岛主单独配置。发布只是把内容放进目录，装到某个人的岛上之后，岛主和来参观的朋友才能看见。"
      />
      {error && <ErrorNotice>{error}</ErrorNotice>}
      <form
        className="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          loadUsers(query);
        }}
      >
        <label>
          查找用户
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="名字"
          />
        </label>
        <button>搜索</button>
      </form>
      {!users ? (
        <Loading />
      ) : users.length === 0 ? (
        <EmptyState>没有找到这样的人。</EmptyState>
      ) : (
        <TableFrame>
          <table>
            <thead>
              <tr>
                <th>名字</th>
                <th>id</th>
              </tr>
            </thead>
            <tbody>
              {users.map((user) => (
                <tr key={user.id} className={selected?.id === user.id ? "active" : undefined}>
                  <td>
                    <button className="button" onClick={() => openUser(user)}>
                      {user.name}
                    </button>
                  </td>
                  <td className="mono">{user.id}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableFrame>
      )}
      {selected && (
        <section>
          <h3>{selected.name} 的岛</h3>
          {installs.length === 0 ? (
            <p className="muted">这座岛还是基础配置，没有额外的书、动物或秘境。</p>
          ) : (
            <TableFrame>
              <table>
                <thead>
                  <tr>
                    <th>内容</th>
                    <th>种类</th>
                    <th>版本</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {installs.map((row) => (
                    <tr key={row.itemId}>
                      <td>
                        {row.name} <span className="mono">{row.itemId}</span>
                      </td>
                      <td>{row.kind}</td>
                      <td>{row.version}</td>
                      <td>
                        <button
                          className="button"
                          disabled={busy}
                          onClick={() => void remove(row.itemId)}
                        >
                          卸下
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableFrame>
          )}
          <form
            className="toolbar"
            onSubmit={(e) => {
              e.preventDefault();
              void install();
            }}
          >
            <label>
              装上已发布的内容
              <select value={itemId} onChange={(e) => setItemId(e.target.value)}>
                <option value="">选择…</option>
                {available.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.kind} · {item.name}
                  </option>
                ))}
              </select>
            </label>
            <button disabled={busy || !itemId}>装到这座岛</button>
          </form>
        </section>
      )}
    </>
  );
}
