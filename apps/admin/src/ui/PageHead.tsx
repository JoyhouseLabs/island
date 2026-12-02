import type { ReactNode } from "react";

/**
 * The one header every page starts with. `scripts/check-admin-browser.mjs` and
 * screen readers find a page by the title in `.page-head h2`, so a page renders
 * exactly one of these and no other h2.
 */
export function PageHead({
  title,
  description,
  meta,
  actions,
  sticky,
}: {
  title: ReactNode;
  /** A sentence under the title saying what the page is for. */
  description?: ReactNode;
  /** The state of what is on the page, such as a badge and a draft version. */
  meta?: ReactNode;
  /** Buttons at the top right. */
  actions?: ReactNode;
  /** Keep the head in reach while a long form scrolls under it. */
  sticky?: boolean;
}) {
  return (
    <header className={sticky ? "page-head sticky" : "page-head"}>
      <div className="page-head-text">
        <h2>{title}</h2>
        {description && <p>{description}</p>}
        {meta && <p className="meta-line">{meta}</p>}
      </div>
      {actions && <div className="row-actions">{actions}</div>}
    </header>
  );
}
