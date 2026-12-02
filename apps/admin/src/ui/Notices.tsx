import type { ReactNode } from "react";

/** Something went wrong; announced to screen readers as soon as it appears. */
export function ErrorNotice({ children }: { children: ReactNode }) {
  return (
    <p className="error" role="alert">
      {children}
    </p>
  );
}

/** Something was done. */
export function OkNotice({ children }: { children: ReactNode }) {
  return (
    <p className="ok" role="status">
      {children}
    </p>
  );
}

export function Loading({ children = "正在读取…" }: { children?: ReactNode }) {
  return (
    <p className="muted" role="status">
      {children}
    </p>
  );
}

/** Nothing to list yet: say so where the table would be, with the way to start. */
export function EmptyState({
  children,
  action,
}: {
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <p>{children}</p>
      {action}
    </div>
  );
}
