// Where the caret is in a Scroll, kept as a file and a block of it, so that
// switching between the Scroll and its Markdown view opens at the same
// place. The Markdown view's side is in ScrollSource.tsx.
import { TextSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/core";
import { SCROLL_FILE } from "../core/scroll";

/** A file of the Scroll, and the index of a block of its own. */
export type ScrollPlace = {
  id: string;
  block: number;
  /** The caret's offset in the file's Markdown, when known: on a switch
   *  between the views, the caret goes there rather than to the block. */
  offset?: number;
};

/** Where the caret is in the Scroll's editor. */
export function visualPlace(editor: Editor): ScrollPlace | null {
  const { $head } = editor.state.selection;
  if ($head.depth < 1) return null;
  const line = $head.node(1);
  if (line.type.name !== SCROLL_FILE) return null;
  // The file's name is its first child.
  return {
    id: String(line.attrs.docId),
    block: Math.max(0, $head.index(1) - 1),
  };
}

/** Puts the caret at the start of that block, or of the file's last, and
 *  brings it into view. */
export function goToVisualPlace(editor: Editor, place: ScrollPlace) {
  const { doc } = editor.state;
  let target = -1;
  doc.forEach((line, offset) => {
    if (line.type.name !== SCROLL_FILE || line.attrs.docId !== place.id) return;
    const index = Math.min(place.block + 1, line.childCount - 1);
    let pos = offset + 1;
    for (let i = 0; i < index; i++) pos += line.child(i).nodeSize;
    target = pos;
  });
  if (target < 0) return;
  editor.view.dispatch(
    editor.state.tr
      .setSelection(TextSelection.near(doc.resolve(target + 1)))
      .scrollIntoView(),
  );
}

/** Where the caret goes once the Scroll has read its files again, as after
 *  a version is restored. A new `round` is a new request. */
export type ScrollJump = { place: ScrollPlace; round: number };
