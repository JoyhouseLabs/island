import type { ReactNode } from "react";
import { Link } from "react-router";
import { useConsoleRole } from "../session";

/**
 * What an editor's header can do, in the same order on every editor:
 * 返回列表, 下架, 保存草稿, 保存并发布新版, then whatever only this editor has.
 * Publishing always saves the draft first, on every editor, which is why the
 * button says so. A content editor gets 返回列表 and 保存草稿 only: taking a
 * version down and putting one up are an admin's, on every editor alike.
 */
export function EditorActions({
  backTo,
  form,
  busy,
  canSave = true,
  canRetire = false,
  actions,
  children,
}: {
  backTo: string;
  /** The id of the editor's `<form>`. Given, 保存草稿 submits it, so the
   *  browser checks `required` fields before anything is sent. */
  form?: string;
  busy: boolean;
  /** False while there is nothing to save yet, such as before an id is typed. */
  canSave?: boolean;
  /** True only while a published version is up; there is nothing to take
   *  down otherwise. */
  canRetire?: boolean;
  /** The editor's own save, publish and retire. */
  actions: { save: () => void; publish: () => void; retire: () => void };
  children?: ReactNode;
}) {
  const publishes = useConsoleRole() === "admin";
  return (
    <>
      <Link className="button" to={backTo}>
        返回列表
      </Link>
      {publishes && canRetire && (
        <button type="button" disabled={busy} onClick={actions.retire}>
          下架
        </button>
      )}
      <button
        className="primary"
        type={form ? "submit" : "button"}
        form={form}
        disabled={busy || !canSave}
        onClick={form ? undefined : actions.save}
      >
        保存草稿
      </button>
      {publishes ? (
        <button
          type="button"
          form={form}
          disabled={busy || !canSave}
          onClick={actions.publish}
        >
          保存并发布新版
        </button>
      ) : (
        <span className="muted">
          内容编辑只能保存草稿；发布和下架由管理员操作。
        </span>
      )}
      {children}
    </>
  );
}
