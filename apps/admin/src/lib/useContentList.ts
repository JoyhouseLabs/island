import { useEffect, useState } from "react";
import type { ContentItem } from "../api";
import { errorText } from "./format";

/**
 * Everything publishable of one kind, as the API lists it. `items` is null
 * while the list is being read; `error` carries the message when that failed.
 */
export function useContentList<T>(load: () => Promise<ContentItem<T>[]>) {
  const [items, setItems] = useState<ContentItem<T>[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    void load()
      .then(setItems)
      .catch((e) => setError(errorText(e, "读取失败")));
  }, []);
  return { items, error };
}
