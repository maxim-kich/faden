// The source view's side of hyper focus (focus mode): typewriter scrolling and the
// paragraphs around the caret faded back, as in the visual editor. A
// paragraph here is a run of lines without a blank line between them.
import type { EditorState, Extension, Range } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { roomForBar } from "./phoneBars";
import {
  TYPEWRITER_EVENT,
  centerNow,
  followCaret,
  stopFollowing,
  typewriterOn,
  writingScroller,
} from "./typewriter";

const focusLine = Decoration.line({ class: "cm-focus-line" });
/** A line that starts a block of its own, even without a blank line. */
const BLOCK_START = /^\s{0,3}(?:[-*+]\s|\d+[.)]\s|>|#{1,6}\s|```|~~~)/;

/** Keeps the paragraphs from one place to another in full ink. */
export function paragraphLines(
  { doc }: EditorState,
  from: number,
  to: number,
): Range<Decoration>[] {
  const blank = (n: number) => !doc.line(n).text.trim();
  let first = doc.lineAt(from).number;
  let last = doc.lineAt(to).number;
  if (first === last && blank(first))
    return [focusLine.range(doc.line(first).from)];
  while (
    first > 1 &&
    !blank(first - 1) &&
    !BLOCK_START.test(doc.line(first).text)
  )
    first--;
  while (
    last < doc.lines &&
    !blank(last + 1) &&
    !BLOCK_START.test(doc.line(last + 1).text)
  )
    last++;
  const ranges = [];
  for (let n = first; n <= last; n++)
    ranges.push(focusLine.range(doc.line(n).from));
  return ranges;
}
function focusDecorations(state: EditorState): DecorationSet {
  const { from, to } = state.selection.main;
  return Decoration.set(paragraphLines(state, from, to), true);
}

function centerCaret(view: EditorView, head: number, smooth = true) {
  const scroller = writingScroller(view.dom);
  if (!scroller) return false;
  followCaret(
    scroller,
    () => {
      const rect = view.coordsAtPos(head);
      return rect && { top: rect.top, bottom: rect.bottom };
    },
    { smooth },
  );
  return true;
}

export function sourceFocus(fade: boolean): Extension {
  const extensions: Extension[] = [
    // Typing and keyboard movement keep the caret line in place.
    EditorView.scrollHandler.of(
      (view, range) =>
        typewriterOn() && view.hasFocus && centerCaret(view, range.head),
    ),
    // Clear of the formatting bar on phones.
    EditorView.scrollMargins.of((view) => ({ bottom: roomForBar(view.dom) })),
    ViewPlugin.define((view) => {
      // At once, so focus mode's move carries the line to the middle.
      const toggled = () => {
        if (!typewriterOn() || !view.hasFocus) return;
        const scroller = writingScroller(view.dom);
        const rect = view.coordsAtPos(view.state.selection.main.head);
        if (scroller && rect) centerNow(scroller, rect);
      };
      // See stopFollowing: another scroll may follow the focus elsewhere.
      const blurred = () => stopFollowing(writingScroller(view.dom));
      window.addEventListener(TYPEWRITER_EVENT, toggled);
      view.contentDOM.addEventListener("blur", blurred);
      return {
        destroy: () => {
          window.removeEventListener(TYPEWRITER_EVENT, toggled);
          view.contentDOM.removeEventListener("blur", blurred);
        },
      };
    }),
  ];
  if (fade)
    extensions.push(
      EditorView.editorAttributes.of({ "data-fade": "" }),
      ViewPlugin.fromClass(
        class {
          decorations: DecorationSet;
          constructor(view: EditorView) {
            this.decorations = focusDecorations(view.state);
          }
          update(update: ViewUpdate) {
            if (update.docChanged || update.selectionSet)
              this.decorations = focusDecorations(update.state);
          }
        },
        { decorations: (plugin) => plugin.decorations },
      ),
    );
  return extensions;
}
