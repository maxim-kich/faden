// The visual editor's side of hyper focus (focus mode): typewriter scrolling, and the
// paragraphs around the caret faded back.
//
// The focused paragraph carries a class (a node decoration, so the element
// stays and its color can fade); everything else in the text fades through
// CSS. Nothing re-renders while typing, so spelling marks, IME composition
// and the caret are left alone.
import { Extension } from "@tiptap/core";
import {
  NodeSelection,
  Plugin,
  PluginKey,
  type EditorState,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { roomForBar } from "./phoneBars";
import {
  TYPEWRITER_EVENT,
  centerNow,
  followCaret,
  stopFollowing,
  typewriterOn,
  writingScroller,
} from "./typewriter";

export const FOCUS_BLOCK_CLASS = "is-focus-block";
/** Selecting more blocks than this focuses them all without decorations. */
const MAX_FOCUS_BLOCKS = 2000;

type FocusState = { fade: boolean; decorations: DecorationSet };
export const writingFocusKey = new PluginKey<FocusState>("writingFocus");

function computeFocus(state: EditorState, fade: boolean): FocusState {
  const empty = { fade, decorations: DecorationSet.empty };
  if (!fade) return empty;
  const { selection, doc } = state;
  const decorations: Decoration[] = [];
  const focus = (from: number, to: number) =>
    decorations.push(Decoration.node(from, to, { class: FOCUS_BLOCK_CLASS }));
  if (selection instanceof NodeSelection) {
    focus(selection.from, selection.to);
    return { fade, decorations: DecorationSet.create(doc, decorations) };
  }
  const { $from, $to, from, to } = selection;
  if ($from.parent.isTextblock && $from.sameParent($to)) {
    const start = $from.before();
    focus(start, start + $from.parent.nodeSize);
    return { fade, decorations: DecorationSet.create(doc, decorations) };
  }
  // A selection across paragraphs focuses every one it touches.
  let tooMany = false;
  doc.nodesBetween(from, to, (node, pos) => {
    if (tooMany) return false;
    if (!node.isTextblock) return true;
    focus(pos, pos + node.nodeSize);
    tooMany = decorations.length > MAX_FOCUS_BLOCKS;
    return false;
  });
  if (tooMany) return { fade: false, decorations: DecorationSet.empty };
  return { fade, decorations: DecorationSet.create(doc, decorations) };
}

/** Turns the fading of other paragraphs on or off in a running editor. */
export function setWritingFade(view: EditorView, fade: boolean) {
  if (writingFocusKey.getState(view.state)?.fade === fade) return;
  view.dispatch(view.state.tr.setMeta(writingFocusKey, fade));
}

function centerCaret(view: EditorView, smooth: boolean) {
  const scroller = writingScroller(view.dom);
  if (!scroller) return false;
  followCaret(
    scroller,
    () => {
      if (!view.dom.isConnected) return null;
      const rect = view.coordsAtPos(view.state.selection.head);
      return { top: rect.top, bottom: rect.bottom };
    },
    { smooth },
  );
  return true;
}

export const WritingFocus = Extension.create<{ fade: boolean }>({
  name: "writingFocus",
  addOptions() {
    return { fade: false };
  },
  addProseMirrorPlugins() {
    const initial = this.options.fade;
    const room = { top: 0, right: 0, bottom: 0, left: 0 };
    const margin = { top: 5, right: 5, bottom: 5, left: 5 };
    return [
      new Plugin<FocusState>({
        key: writingFocusKey,
        state: {
          init: (_, state) => computeFocus(state, initial),
          apply(tr, previous, _old, state) {
            const meta = tr.getMeta(writingFocusKey) as boolean | undefined;
            const fade = meta ?? previous.fade;
            if (meta === undefined && !tr.docChanged && !tr.selectionSet)
              return previous;
            return computeFocus(state, fade);
          },
        },
        props: {
          decorations: (state) => writingFocusKey.getState(state)?.decorations,
          attributes: (state): Record<string, string> =>
            writingFocusKey.getState(state)?.fade ? { "data-fade": "" } : {},
          // Typing and keyboard movement keep the caret line in place; the
          // editor's own scrolling would fight that. Changes made from
          // outside the text (replacing from the find panel) keep their own
          // scrolling, so the two never run at once.
          handleScrollToSelection: (view) => {
            if (typewriterOn() && view.hasFocus())
              return centerCaret(view, true);
            room.bottom = roomForBar(view.dom);
            margin.bottom = room.bottom || 5;
            return false;
          },
          // The editor's own distances, but clear of the formatting bar on
          // phones.
          scrollThreshold: room,
          scrollMargin: margin,
        },
        view(view) {
          // At once, so focus mode's move carries the line to the middle.
          const toggled = () => {
            if (!typewriterOn() || !view.hasFocus()) return;
            const scroller = writingScroller(view.dom);
            const rect = view.coordsAtPos(view.state.selection.head);
            if (scroller) centerNow(scroller, rect);
          };
          // The on-screen keyboard opening or closing moves the middle.
          const resized = () => {
            if (typewriterOn() && view.hasFocus()) centerCaret(view, false);
          };
          const blurred = () => stopFollowing(writingScroller(view.dom));
          window.addEventListener(TYPEWRITER_EVENT, toggled);
          window.visualViewport?.addEventListener("resize", resized);
          view.dom.addEventListener("blur", blurred);
          return {
            destroy() {
              window.removeEventListener(TYPEWRITER_EVENT, toggled);
              window.visualViewport?.removeEventListener("resize", resized);
              view.dom.removeEventListener("blur", blurred);
            },
          };
        },
      }),
    ];
  },
});
