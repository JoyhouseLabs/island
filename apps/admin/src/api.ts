import { knowledgeCardSchema, placeSchema } from "@island/contracts";
import type {
  AnimalConfig,
  AssetInfo,
  AuthConfig,
  BookDraft,
  KnowledgeCard,
  PlaceConfig,
  User,
} from "@island/contracts";

export class RequestError extends Error {
  constructor(
    public code: string,
    message: string,
    public status: number,
  ) {
    super(message);
  }
}
export async function api<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...options,
    credentials: "same-origin",
    headers: {
      ...(options.body === undefined || options.body instanceof FormData
        ? {}
        : { "Content-Type": "application/json" }),
      ...options.headers,
    },
    signal: options.signal ?? AbortSignal.timeout(30000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok)
    throw new RequestError(
      data?.error?.code ?? "REQUEST_FAILED",
      data?.error?.message ?? "服务暂时不可用，请稍后重试。",
      response.status,
    );
  return data as T;
}

export type ContentItem<T> = {
  id: string;
  status: "draft" | "published" | "retired";
  latest_version: number;
  published_version: number | null;
  updated_at: string;
  definition: T;
};
export const authConfig = () => api<AuthConfig>("/auth/config");
export const me = () => api<User>("/auth/me");
export const devLogin = (name: string) =>
  api<User>("/auth/development", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
export const logout = () =>
  api<{ ok: boolean }>("/auth/logout", { method: "POST" });

export const listBooks = () => api<ContentItem<BookDraft>[]>("/admin/books");
export const saveBook = (book: BookDraft) => {
  const ids = new Set(book.passages?.map(p => p.id));
  const readingDesign = book.readingDesign && Object.fromEntries(
    Object.entries(book.readingDesign).filter(([id]) => ids.has(id)),
  );
  return api<{ ok: boolean }>(`/admin/books/${book.id}`, {
    method: "PUT",
    body: JSON.stringify({ definition: { ...book, readingDesign } }),
  });
};
export const publishBook = (id: string) =>
  api<{ ok: boolean; version: number }>(`/admin/books/${id}/publish`, {
    method: "POST",
  });
export const retireBook = (id: string) =>
  api<{ ok: boolean }>(`/admin/books/${id}/retire`, { method: "POST" });

export const listAnimals = () =>
  api<ContentItem<AnimalConfig>[]>("/admin/animals");
export const saveAnimal = (animal: AnimalConfig) =>
  api<{ ok: boolean }>(`/admin/animals/${animal.id}`, {
    method: "PUT",
    body: JSON.stringify({ definition: animal }),
  });
export const publishAnimal = (id: string) =>
  api<{ ok: boolean; version: number }>(`/admin/animals/${id}/publish`, {
    method: "POST",
  });
export const retireAnimal = (id: string) =>
  api<{ ok: boolean }>(`/admin/animals/${id}/retire`, { method: "POST" });

export const listPlaces = async () => {
  const items = await api<ContentItem<PlaceConfig>[]>("/admin/places");
  return items.map((item) => ({
    ...item,
    definition: placeSchema.parse(item.definition),
  }));
};
export const savePlace = (place: PlaceConfig) =>
  api<{ ok: boolean }>(`/admin/places/${place.id}`, {
    method: "PUT",
    body: JSON.stringify({ definition: place }),
  });
export const publishPlace = (id: string) =>
  api<{ ok: boolean; version: number }>(`/admin/places/${id}/publish`, {
    method: "POST",
  });
export const retirePlace = (id: string) =>
  api<{ ok: boolean }>(`/admin/places/${id}/retire`, { method: "POST" });

export const listCards = async () => {
  const items = await api<ContentItem<KnowledgeCard>[]>("/admin/cards");
  return items.map((item) => ({
    ...item,
    definition: knowledgeCardSchema.parse(item.definition),
  }));
};
export const saveCard = (card: KnowledgeCard) =>
  api<{ ok: boolean }>(`/admin/cards/${card.id}`, {
    method: "PUT",
    body: JSON.stringify({ definition: card }),
  });
export const publishCard = (id: string) =>
  api<{ ok: boolean; version: number }>(`/admin/cards/${id}/publish`, {
    method: "POST",
  });
export const retireCard = (id: string) =>
  api<{ ok: boolean }>(`/admin/cards/${id}/retire`, { method: "POST" });

export const listAssets = () =>
  api<(AssetInfo & { uploaded_at: string })[]>("/admin/assets");
export const uploadAsset = (file: File) => {
  const form = new FormData();
  form.append("file", file);
  return api<AssetInfo>("/admin/assets", { method: "POST", body: form });
};
export const deleteAsset = (id: string) =>
  api<{ ok: boolean }>(`/admin/assets/${id}`, { method: "DELETE" });

export type IslandUser = { id: string; name: string };
export type IslandInstall = {
  itemId: string;
  version: number;
  kind: string;
  status: string;
  name: string;
};
export const searchUsers = (q: string) =>
  api<{ users: IslandUser[] }>(`/admin/users?q=${encodeURIComponent(q)}`);
export const listInstalls = (userId: string) =>
  api<{ installs: IslandInstall[] }>(`/admin/users/${userId}/installs`);
export const installItem = (userId: string, itemId: string) =>
  api<{ ok: boolean; version: number }>(`/admin/users/${userId}/installs`, {
    method: "POST",
    body: JSON.stringify({ itemId }),
  });
export const uninstallItem = (userId: string, itemId: string) =>
  api<{ ok: boolean }>(`/admin/users/${userId}/installs/${itemId}`, {
    method: "DELETE",
  });

export const overview = () =>
  api<{
    book: { total: number; published: number };
    animal: { total: number; published: number };
    place: { total: number; published: number };
    card: { total: number; published: number };
  }>("/admin/overview");
export const tutorStatus = () =>
  api<{ chat: boolean; speech: boolean; model: string | null }>(
    "/tutor/status",
  );
export const health = () => api<{ status: string; storage: string }>("/health");

/* ------------------------------ 学习题库 ------------------------------ */

/** A theme of study questions as the console keeps it: with its answers. */
export type StudyDraft = import("@island/contracts").StudyDraft;
export type StudyThemeItem = {
  id: string;
  status: "draft" | "published" | "retired";
  latestVersion: number;
  versions: number;
  updatedAt: string;
  draft: unknown;
  /** What stands between the draft and publishing it, as it is now. */
  faults: { index: number; reasons: string[] }[];
};
export type StudyAttempt = {
  id: string;
  themeId: string;
  brief: string;
  accepted: number;
  refused: number;
  refusals: { index: number; reason: string }[];
  rawOutput: string | null;
  error: string | null;
  model: string | null;
  createdAt: string;
};
export const listStudy = () =>
  api<{ themes: StudyThemeItem[] }>("/admin/study");
export const saveStudy = (draft: StudyDraft) =>
  api<{ ok: boolean; faults: { index: number; reasons: string[] }[] }>(
    `/admin/study/${draft.id}`,
    { method: "PUT", body: JSON.stringify({ draft }) },
  );
export const publishStudy = (id: string) =>
  api<{ ok: boolean; version: number }>(`/admin/study/${id}/publish`, {
    method: "POST",
  });
export const retireStudy = (id: string) =>
  api<{ ok: boolean }>(`/admin/study/${id}/retire`, { method: "POST" });
export const generateStudy = (themeId: string, brief: string, count: number) =>
  api<{
    added: unknown[];
    refusals: { index: number; reason: string }[];
    failure: string | null;
    questionsInDraft: number;
  }>(`/admin/study/${themeId}/generate`, {
    method: "POST",
    body: JSON.stringify({ themeId, brief, count }),
  });
export const listStudyAttempts = (themeId: string) =>
  api<{ attempts: StudyAttempt[] }>(`/admin/study/${themeId}/generations`);
