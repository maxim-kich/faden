// A proofread's waiting suggestions drawn in the visual editor as a diff:
// the original marked as going, the replacement shown right after it as
// coming. Decorations only, never text: the document, its Markdown, copy
// and export stay as they are until the writer accepts. The source view's
// version is proofreadSourceMarks.ts. Loaded with the proofreading screen.
import type { Editor } from "@tiptap/react";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/** One suggestion as drawn, in the editor's own positions. */
export type DiffMark = {
  id: string;
  from: number;
  to: number;
  replacement: string;
  /** Markdown syntax: the replacement is shown as Markdown. */
  syntax: boolean;
  /** "current", "pointed": how strongly it is marked. */
  state: string;
  /** Only spaces (or other characters you can't see) change: they are
   *  shown with a sign each, not struck through. */
  space?: boolean;
};

/** Characters that change nothing you can see. */
export const INVISIBLE = /[\s\u200b-\u200d\u2060\ufeff]/g;

/** Text with a sign for each character you can't see, a different one for
 *  each kind, so a change in them can be seen: · a space, ° a non-breaking
 *  space, → a tab, ↵ a line break, ◦ any other. */
export const withSigns = (text: string) =>
  text
    .replace(/\r?\n/g, "↵")
    .replace(/ /g, "·")
    .replace(/\u00a0/g, "°")
    .replace(/\t/g, "→")
    .replace(INVISIBLE, "◦");

/** The stretches a suggestion's original is marked in: one, or for a
 *  change of spaces one per character. */
export function pieces(m: DiffMark): [number, number][] {
  if (m.to <= m.from) return [];
  if (!m.space) return [[m.from, m.to]];
  return Array.from({ length: m.to - m.from }, (_, i) => [
    m.from + i,
    m.from + i + 1,
  ]);
}

/** What stands for the replacement: spaces alone would be invisible. */
export const shownText = (text: string, space = false) =>
  space || !text.trim() ? withSigns(text) : text;

/** The replacement's element, after the original. Read aloud through the
 *  review card, not here, where it would run into the text. */
export function insertedElement(mark: DiffMark): HTMLElement {
  const el = document.createElement("span");
  el.className = `proofread-ins ${mark.syntax ? "syntax" : ""} ${
    mark.space ? "space" : ""
  } ${mark.state}`;
  el.dataset.suggestion = mark.id;
  el.setAttribute("aria-hidden", "true");
  el.textContent = shownText(mark.replacement, mark.space);
  return el;
}

const key = new PluginKey<DecorationSet>("proofreadDiff");

const plugin = () =>
  new Plugin<DecorationSet>({
    key,
    state: {
      init: () => DecorationSet.empty,
      apply: (tr, old) => tr.getMeta(key) ?? old.map(tr.mapping, tr.doc),
    },
    props: { decorations: (state) => key.getState(state) },
  });

/** Draws `marks` in the editor, in place of what it drew before; says how
 *  many decorations that took. */
export function showDiff(
  editor: Editor,
  marks: readonly DiffMark[],
  /** A paragraph to mark for a moment: gone to from the card. */
  flash?: { from: number; to: number } | null,
) {
  if (editor.isDestroyed) return 0;
  if (!key.getState(editor.state)) {
    if (!marks.length && !flash) return 0;
    editor.registerPlugin(plugin());
  }
  const decorations: Decoration[] = [];
  if (flash)
    try {
      decorations.push(
        Decoration.node(flash.from, flash.to, { class: "proofread-flash" }),
      );
    } catch {
      /* Not a paragraph any more. */
    }
  for (const m of marks) {
    // Spaces that go: one mark, and so one dot, for each.
    for (const [from, to] of pieces(m))
      decorations.push(
        Decoration.inline(
          from,
          to,
          {
            class: `proofread-del ${m.space ? "space" : ""} ${m.state}`,
            "data-suggestion": m.id,
          },
          { id: m.id },
        ),
      );
    if (m.replacement)
      decorations.push(
        Decoration.widget(m.to, () => insertedElement(m), {
          side: 1,
          ignoreSelection: true,
          key: `${m.id} ${m.state} ${m.replacement} ${m.space}`,
          id: m.id,
        }),
      );
  }
  editor.view.dispatch(
    editor.state.tr
      .setMeta(key, DecorationSet.create(editor.state.doc, decorations))
      .setMeta("addToHistory", false),
  );
  return decorations.length;
}

/** How many decorations of the diff are drawn now. Fewer than were made
 *  means the editor's text was replaced under them (another file opened
 *  in the same editor, say), so they are made again. */
export const diffCount = (editor: Editor) =>
  editor.isDestroyed ? 0 : (key.getState(editor.state)?.find().length ?? 0);

/** The suggestion drawn at an editor position (also at its edges). */
export function diffAt(editor: Editor, pos: number): string | null {
  const found = key.getState(editor.state)?.find(pos, pos) ?? [];
  return (found[0]?.spec as { id?: string } | undefined)?.id ?? null;
}

/** Takes the diff away, and its plugin with it. */
export function hideDiff(editor: Editor) {
  try {
    if (editor.isDestroyed || !key.getState(editor.state)) return;
    editor.unregisterPlugin(key);
  } catch {
    /* That editor is already gone, and its marks with it. */
  }
}
