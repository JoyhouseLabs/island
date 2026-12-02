import type { ReactNode } from "react";

/** A list's table. On a narrow screen it scrolls inside this frame instead of
 *  stretching the page. */
export function TableFrame({ children }: { children: ReactNode }) {
  return <div className="table-wrap">{children}</div>;
}
