export type ContentStatus = "draft" | "published" | "retired";

/** A published item's version number as the API reports it: a number, or null
 *  when there is none. */
export type ContentVersion = number | null | undefined;

export function statusText(status: ContentStatus, version: ContentVersion) {
  if (status === "published") return `已发布 v${version ?? "?"}`;
  return status === "retired" ? "已下架" : "草稿";
}

/** One look and one wording for the state of anything publishable. */
export function StatusBadge({
  status,
  version,
}: {
  status: ContentStatus;
  version: ContentVersion;
}) {
  return (
    <span className={`badge ${status}`}>{statusText(status, version)}</span>
  );
}
