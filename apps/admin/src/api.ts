import type {
  AnimalConfig,
  AssetInfo,
  AuthConfig,
  Book,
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
export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...options,
    credentials: "same-origin",
    headers: {
      ...(options.body instanceof FormData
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
export const logout = () => api<{ ok: boolean }>("/auth/logout", { method: "POST" });

export const listBooks = () => api<ContentItem<Book>[]>("/admin/books");
export const saveBook = (book: Book) =>
  api<{ ok: boolean }>(`/admin/books/${book.id}`, {
    method: "PUT",
    body: JSON.stringify({ definition: book }),
  });
export const publishBook = (id: string) =>
  api<{ ok: boolean; version: number }>(`/admin/books/${id}/publish`, {
    method: "POST",
  });
export const retireBook = (id: string) =>
  api<{ ok: boolean }>(`/admin/books/${id}/retire`, { method: "POST" });

export const listAnimals = () => api<ContentItem<AnimalConfig>[]>("/admin/animals");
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

export const listPlaces = () =>
  api<ContentItem<PlaceConfig>[]>("/admin/places");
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

export const listAssets = () =>
  api<(AssetInfo & { uploaded_at: string })[]>("/admin/assets");
export const uploadAsset = (file: File) => {
  const form = new FormData();
  form.append("file", file);
  return api<AssetInfo>("/admin/assets", { method: "POST", body: form });
};
export const deleteAsset = (id: string) =>
  api<{ ok: boolean }>(`/admin/assets/${id}`, { method: "DELETE" });

export const overview = () =>
  api<{
    book: { total: number; published: number };
    animal: { total: number; published: number };
    place: { total: number; published: number };
  }>("/admin/overview");
export const tutorStatus = () =>
  api<{ chat: boolean; speech: boolean; model: string | null }>("/tutor/status");
export const health = () => api<{ status: string; storage: string }>("/health");
