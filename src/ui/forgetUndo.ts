import type { Plugin } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

/** Undo starts afresh in this editor: nothing before now can be taken back.
 *  Everything else about it stays as it is. */
export function forgetUndo(view: EditorView) {
  const { plugins } = view.state;
  // prosemirror-history's own key, which it doesn't export.
  const history = plugins.find(
    (p) => (p as Plugin & { key: string }).key === "history$",
  );
  if (!history) throw new Error("This editor has no undo history.");
  // Without it and with it again: a plugin that comes back starts anew.
  view.updateState(
    view.state
      .reconfigure({ plugins: plugins.filter((p) => p !== history) })
      .reconfigure({ plugins }),
  );
  // So that the Undo button is told.
  view.dispatch(view.state.tr);
}
