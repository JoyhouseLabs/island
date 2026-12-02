import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import type { ContentItem } from "../api";
import { errorText } from "./format";

/** The four calls every content editor makes. */
export type ContentApi<T> = {
  list: () => Promise<ContentItem<T>[]>;
  save: (definition: T) => Promise<unknown>;
  publish: (id: string) => Promise<unknown>;
  retire: (id: string) => Promise<unknown>;
};

/**
 * What the editors of books, animals, places and cards share: finding the item,
 * saving its draft, publishing a new version and taking it down, with the
 * notice each one shows. The API has no single-item read, so the item is looked
 * up in the list; `item` stays null until it is found.
 */
export function useContentEditor<T extends { id: string }>({
  id,
  blank,
  api,
  listPath,
  notFound,
  fromStored = (definition) => definition,
}: {
  id: string;
  blank: T;
  api: ContentApi<T>;
  /** Where 返回列表 leads and where a new item's own address begins. */
  listPath: string;
  notFound: string;
  /** The editor's copy of a stored definition, filled in where it is incomplete. */
  fromStored?: (definition: T) => T;
}) {
  const navigate = useNavigate();
  const [definition, setDefinition] = useState<T>(blank);
  const [isNew, setIsNew] = useState(id === "new");
  const [item, setItem] = useState<ContentItem<T> | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // The lookup belongs to the address, so it runs again for a change of id only.
  useEffect(() => {
    if (id === "new") return;
    void api
      .list()
      .then((items) => {
        const found = items.find((i) => i.id === id);
        if (!found) {
          setError(notFound);
          return;
        }
        setItem(found);
        // The item's id is the address it is stored under; a definition that
        // was saved without one still opens under it.
        setDefinition({ ...fromStored(found.definition), id: found.id });
        setIsNew(false);
      })
      .catch((e) => setError(errorText(e, "读取失败")));
  }, [id]);

  /** Save the draft. A new item then moves on to its own address. */
  const save = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await api.save(definition);
      setMessage("草稿已保存。");
      if (isNew) {
        setIsNew(false);
        navigate(`${listPath}/${definition.id}`);
      }
    } catch (e) {
      setError(errorText(e, "保存失败"));
    } finally {
      setBusy(false);
    }
  };
  /** Save the draft, then publish a new version or take the item down, then
   *  read back its state. A new item moves on to its own address, as after
   *  saving. */
  const act = async (action: () => Promise<unknown>, note: string) => {
    setBusy(true);
    setError("");
    try {
      await api.save(definition);
      await action();
      setMessage(note);
      setItem((await api.list()).find((i) => i.id === definition.id) ?? null);
      if (isNew) {
        setIsNew(false);
        navigate(`${listPath}/${definition.id}`);
      }
    } catch (e) {
      setError(errorText(e, "操作失败"));
    } finally {
      setBusy(false);
    }
  };
  const publish = () => act(() => api.publish(definition.id), "已发布新版本。");
  const retire = () => act(() => api.retire(definition.id), "已下架。");

  return {
    definition,
    setDefinition,
    isNew,
    item,
    message,
    error,
    busy,
    save,
    publish,
    retire,
  };
}

export type ContentEditor<T extends { id: string }> = ReturnType<
  typeof useContentEditor<T>
>;
