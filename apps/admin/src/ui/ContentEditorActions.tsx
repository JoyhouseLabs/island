import type { ReactNode } from "react";
import type { ContentEditor } from "../lib/useContentEditor";
import { EditorActions } from "./EditorActions";

/** The header buttons for an editor built on `useContentEditor`. */
export function ContentEditorActions<T extends { id: string }>({
  backTo,
  editor,
  canSave,
  children,
}: {
  backTo: string;
  editor: ContentEditor<T>;
  canSave?: boolean;
  children?: ReactNode;
}) {
  return (
    <EditorActions
      backTo={backTo}
      busy={editor.busy}
      canSave={canSave}
      canRetire={editor.item?.status === "published"}
      actions={editor}
    >
      {children}
    </EditorActions>
  );
}
