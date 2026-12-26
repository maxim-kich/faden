// The browser tells of a moved caret (Home, a double click) a moment after it
// moved. A key pressed in between must use the caret the writer sees, not the
// one ProseMirror last heard of.
import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

export function readVisibleCaret(view: EditorView) {
  const selection = view.dom.ownerDocument.getSelection();
  if (
    !selection?.anchorNode ||
    !selection.focusNode ||
    !view.dom.contains(selection.anchorNode) ||
    !view.dom.contains(selection.focusNode)
  )
    return;
  try {
    const anchor = view.posAtDOM(selection.anchorNode, selection.anchorOffset);
    const head = view.posAtDOM(selection.focusNode, selection.focusOffset);
    const { doc, selection: known, tr } = view.state;
    if (
      doc.resolve(anchor).parent.isTextblock &&
      doc.resolve(head).parent.isTextblock &&
      (known.anchor !== anchor || known.head !== head)
    )
      view.dispatch(tr.setSelection(TextSelection.create(doc, anchor, head)));
  } catch {
    /* Leave non-text and transient DOM selections to ProseMirror. */
  }
}
