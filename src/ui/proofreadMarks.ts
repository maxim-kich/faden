// A proofread's waiting suggestions drawn in the visual editor as a diff:
// the original marked as going, the replacement shown right after it as
// coming. Decorations only, never text: the document, its Markdown, copy
// and export stay as they are until the writer accepts. The source view's
// version is proofreadSourceMarks.ts. Loaded with the proofreading screen.
import type { Editor } from "@tiptap/react";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { diffArrays, diffWordsWithSpace } from "diff";

const segmenter =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;
/** The characters of `text` as a writer sees them. */
const graphemes = (text: string) =>
  segmenter ? [...segmenter.segment(text)].map((g) => g.segment) : [...text];

/** One suggestion as drawn, in the editor's own positions. */
export type DiffMark = {
  id: string;
  from: number;
  to: number;
  /** The text from `from` to `to`, as it reads. */
  original: string;
  replacement: string;
  /** Markdown syntax: the replacement is shown as Markdown. */
  syntax: boolean;
  /** "current", "pointed": how strongly it is marked. */
  state: string;
  /** The editor's characters from `from` to `to` are `original`'s, one
   *  for one, so single letters can be marked; else the whole of it. */
  exact: boolean;
};

/** Characters that change nothing you can see. */
export const INVISIBLE = /[\s\u200b-\u200d\u2060\ufeff]/g;

/** Text with a sign for each character you can't see, a different one for
 *  each kind, so a change in them can be seen: · a space, ° a non-breaking
 *  space, ⇥ a tab, ↵ a line break, ◦ any other. Where a drawn sign can be
 *  used (the card, the text), it stands for a plain space instead. */
export const withSigns = (text: string) =>
  text
    .replace(/\r?\n/g, "↵")
    .replace(/ /g, "·")
    .replace(/\u00a0/g, "°")
    .replace(/\t/g, "⇥")
    .replace(INVISIBLE, "◦");

/** A piece of a change: kept, taken out or put in. */
export type Part = { kind: "same" | "del" | "ins"; text: string };

const changed = (p: Part | undefined) => !!p && p.kind !== "same";

/**
 * A suggestion as only the letters that change: "recieved" → "received"
 * is rec, ie out, ei in, ved. Within one word, by letters; a change of
 * several words, by words. A single unchanged letter between two changes
 * is taken into them, so the change reads as one ("teh" → "the" is t, eh
 * out, he in, not four bits). Within each change, what goes comes first.
 */
export function partsOf(original: string, replacement: string): Part[] {
  const bare = (t: string) => t.replace(INVISIBLE, "");
  const words =
    bare(original) !== bare(replacement) &&
    (/\s/.test(original.trim()) || /\s/.test(replacement.trim()));
  // By whole characters as a writer sees them: a letter and its accent
  // stay together.
  const raw = words
    ? diffWordsWithSpace(original, replacement).map((c) => ({
        ...c,
        value: c.value,
      }))
    : diffArrays(graphemes(original), graphemes(replacement)).map((c) => ({
        ...c,
        value: c.value.join(""),
      }));
  let parts: Part[] = raw.map((c) => ({
    kind: c.added ? "ins" : c.removed ? "del" : "same",
    text: c.value,
  }));
  if (!words)
    parts = parts.flatMap((p, i) =>
      p.kind === "same" &&
      graphemes(p.text).length === 1 &&
      changed(parts[i - 1]) &&
      changed(parts[i + 1])
        ? [
            { kind: "del", text: p.text },
            { kind: "ins", text: p.text },
          ]
        : [p],
    );
  // Each run of changes as one stretch out, then one in.
  const out: Part[] = [];
  for (let i = 0; i < parts.length;) {
    if (parts[i].kind === "same") {
      out.push(parts[i++]);
      continue;
    }
    let del = "";
    let ins = "";
    for (; i < parts.length && parts[i].kind !== "same"; i++)
      if (parts[i].kind === "del") del += parts[i].text;
      else ins += parts[i].text;
    if (del) out.push({ kind: "del", text: del });
    if (ins) out.push({ kind: "ins", text: ins });
  }
  return out;
}

/** Whether a piece of text is only spaces, shown with a drawn sign. */
export const blank = (text: string) => !text.replace(INVISIBLE, "");

/** Text for the page, with a drawn sign for each space and a written one
 *  for each other character you can't see. */
export function signedNodes(text: string): Node[] {
  const nodes: Node[] = [];
  let run = "";
  const flush = () => {
    if (run) nodes.push(document.createTextNode(run));
    run = "";
  };
  for (const c of text)
    if (c === " ") {
      flush();
      const sp = document.createElement("span");
      sp.className = "proofread-sp";
      nodes.push(sp);
    } else if (/[\s\u200b-\u200d\u2060\ufeff]/.test(c)) run += withSigns(c);
    else run += c;
  flush();
  return nodes;
}

/** What goes in, drawn after what goes out. Read aloud through the review
 *  card, not here, where it would run into the text. */
export function insertedElement(
  mark: Pick<DiffMark, "id" | "state" | "syntax" | "replacement">,
  text: string,
): HTMLElement {
  const el = document.createElement("span");
  el.className = `proofread-ins ${mark.syntax ? "syntax" : ""} ${mark.state}`;
  el.dataset.suggestion = mark.id;
  el.dataset.reads = mark.replacement;
  el.setAttribute("aria-hidden", "true");
  if (blank(text)) el.append(...signedNodes(text));
  else el.textContent = text;
  return el;
}

/** Where each part of a mark goes: stretches taken out and places where
 *  text goes in, in the mark's own positions. */
export function layout(m: DiffMark) {
  const parts = m.exact
    ? partsOf(m.original, m.replacement)
    : (
        [
          { kind: "del", text: m.original },
          { kind: "ins", text: m.replacement },
        ] as Part[]
      ).filter((p) => p.text);
  const out: (
    | { kind: "del"; from: number; to: number; blank: boolean }
    | { kind: "ins"; at: number; text: string }
  )[] = [];
  let at = m.from;
  for (const p of parts) {
    const n = m.exact ? p.text.length : m.to - m.from;
    if (p.kind === "same") at += n;
    else if (p.kind === "del") {
      // Spaces that go: a sign for each.
      if (m.exact && blank(p.text))
        for (let i = 0; i < n; i++)
          out.push({ kind: "del", from: at + i, to: at + i + 1, blank: true });
      else out.push({ kind: "del", from: at, to: at + n, blank: false });
      at += n;
    } else out.push({ kind: "ins", at, text: p.text });
  }
  return out;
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
    // The whole of it, to point at and to mark as current.
    if (m.to > m.from)
      decorations.push(
        Decoration.inline(
          m.from,
          m.to,
          {
            class: `proofread-mark ${m.state}`,
            "data-suggestion": m.id,
            "data-reads": m.replacement,
            "data-original": m.original,
          },
          { id: m.id },
        ),
      );
    // Only the letters that change.
    let n = 0;
    for (const part of layout(m))
      if (part.kind === "del")
        decorations.push(
          Decoration.inline(
            part.from,
            part.to,
            {
              class: `proofread-del${part.blank ? " space" : ""}`,
              "data-suggestion": m.id,
            },
            { id: m.id },
          ),
        );
      else
        decorations.push(
          Decoration.widget(part.at, () => insertedElement(m, part.text), {
            side: 1 + n++,
            ignoreSelection: true,
            key: `${m.id} ${m.state} ${part.at} ${part.text}`,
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
