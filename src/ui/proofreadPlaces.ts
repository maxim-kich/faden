// Proofreads are placed in a document's Markdown (core/proofreadJobs.ts).
// This finds those places in the visual editor, to draw them and to turn the
// writer's selection into a Markdown range, and makes a proofread's changes
// there as one undoable step. Loaded with the rest of the proofreading
// screen, on first use.
import type { Editor } from "@tiptap/react";
import { Fragment, Mark, type Node as PMNode } from "@tiptap/pm/model";
import { closeHistory } from "@tiptap/pm/history";
import type { Step } from "@tiptap/pm/transform";
import { alignBlocks, readingPlaces } from "../core/readingPlaces";
import type { TextChange, TextRange } from "../core/textChanges";
import { OBJECT } from "../readingText";
import { parseSourceBlocks } from "../sourceModel";

/** A text block of the editor: its text as read, and the editor position
 *  of each of its characters (and of its end). */
type EditorBlock = { pos: number; node: PMNode; text: string; at: number[] };

function editorBlocks(doc: PMNode): EditorBlock[] {
  const blocks: EditorBlock[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let text = "";
    const at: number[] = [];
    node.forEach((child, offset) => {
      const start = pos + 1 + offset;
      if (child.isText) {
        for (let i = 0; i < child.text!.length; i++) at.push(start + i);
        text += child.text;
      } else {
        at.push(start);
        text += child.type.name === "hardBreak" ? "\n" : OBJECT;
      }
    });
    at.push(pos + 1 + node.content.size);
    // Spaces at a paragraph's start or end (a space typed before Enter,
    // text pasted with them) stay in the editor but aren't in what the
    // Markdown reads: left out here, so the block still lines up with its
    // reading text. The positions of the rest are unchanged.
    // The same as the reading drops: spaces and tabs before a line, any
    // white space (a non-breaking space too) after it.
    const lead = text.length - text.replace(/^[ \t]+/, "").length;
    const kept = text.slice(lead).replace(/[^\S\n]+$/u, "");
    if (kept.length !== text.length && !node.type.spec.code) {
      blocks.push({
        pos,
        node,
        text: kept,
        at: at.slice(lead, lead + kept.length + 1),
      });
      return false;
    }
    blocks.push({ pos, node, text, at });
    return false;
  });
  return blocks;
}

/** The same text whatever stands in for an image or a line break. */
const comparable = (text: string) => text.replace(/[\n￼]/g, " ");

// Reading the Markdown is the costly part; the same text is asked about
// many times while a proofread is drawn.
let cached: { markdown: string; places: ReturnType<typeof readingPlaces> };
const placesOf = (markdown: string) => {
  if (cached?.markdown !== markdown)
    cached = { markdown, places: readingPlaces(markdown) };
  return cached.places;
};

/** The ways between the Markdown and the editor's positions now. */
export function editorMap(editor: Editor, markdown: string) {
  const places = placesOf(markdown);
  const blocks = editorBlocks(editor.state.doc);
  const align = alignBlocks(
    places.texts,
    blocks.map((b) => b.text),
  );
  const byReading = new Map<number, number>();
  align.forEach((r, e) => {
    if (r >= 0) byReading.set(r, e);
  });
  /**
   * Where reading block `r`'s character `k` is in the editor, for a block
   * the editor shows a little differently (a paragraph the Markdown reads
   * as a list item, a kind of space): found by the text around it, which
   * must occur exactly once in the editor blocks that could be it. Null
   * when it isn't found exactly once.
   */
  function locate(r: number, k: number): { e: number; offset: number } | null {
    const e = byReading.get(r);
    const text = places.texts[r];
    if (text === undefined) return null;
    // The editor blocks that could show it: its own, or those between the
    // blocks that line up before and after it.
    let candidates: number[];
    if (e !== undefined) candidates = [e];
    else {
      let low = -1;
      let high = blocks.length;
      align.forEach((a, i) => {
        if (a >= 0 && a < r) low = Math.max(low, i);
        if (a > r) high = Math.min(high, i);
      });
      candidates = [];
      for (let i = low + 1; i < high; i++) if (align[i] < 0) candidates.push(i);
    }
    const shown = candidates.map((i) => loose(blocks[i].text));
    const read = loose(text);
    for (const reach of [12, 24, 48, text.length]) {
      const before = read.slice(Math.max(0, k - reach), k);
      const after = read.slice(k, k + reach);
      if (!before.trim() && !after.trim()) continue;
      const found: { e: number; offset: number }[] = [];
      shown.forEach((t, i) => {
        for (let at = t.indexOf(before + after); at >= 0;) {
          found.push({ e: candidates[i], offset: at + before.length });
          at = t.indexOf(before + after, at + 1);
        }
      });
      if (found.length === 1) return found[0];
      if (!found.length) return null;
    }
    return null;
  }
  return {
    places,
    blocks,
    align,
    byReading,
    locate,
    /** The editor position of a Markdown offset, or null where it can't be
     *  found exactly. */
    pos(offset: number, side: -1 | 1): number | null {
      const place = places.toReading(offset, side);
      if (!place) return null;
      const e = byReading.get(place.block);
      if (
        e !== undefined &&
        comparable(blocks[e].text) === comparable(places.texts[place.block])
      ) {
        const b = blocks[e];
        return b.at[Math.min(place.offset, b.text.length)];
      }
      const found = locate(place.block, place.offset);
      return found ? blocks[found.e].at[found.offset] : null;
    },
  };
}

/** Text with every kind of space as a plain one, character for character:
 *  what reads the same whatever space the editor or the Markdown has. */
const loose = (text: string) => text.replace(/[\s\u00a0\u202f￼]/gu, " ");

// Characters that would be Markdown syntax: a change that puts one in is
// more than plain text.
const SYNTAX = /[*_`\\[\]#>|~<&\r\n￼]/;

/** The writer's selection in the visual editor as a Markdown range. */
export function editorSelection(
  editor: Editor,
  markdown: string,
): TextRange | null {
  const { from, to, empty } = editor.state.selection;
  if (empty) return null;
  const { places, blocks, align } = editorMap(editor, markdown);
  let start: number | null = null;
  let end: number | null = null;
  blocks.forEach((b, e) => {
    const first = b.pos + 1;
    const last = first + b.node.content.size;
    if (last < from || first > to || align[e] < 0) return;
    const offset = (pos: number) => {
      const i = b.at.findIndex((p) => p >= pos);
      return i < 0 ? b.text.length : i;
    };
    const a = places.toMarkdown({
      block: align[e],
      offset: offset(Math.max(from, first)),
    });
    // An end stays before closing syntax: the end of "plan" in `**plan**`.
    const z = places.toMarkdown(
      { block: align[e], offset: offset(Math.min(to, last)) },
      -1,
    );
    if (a === null || z === null) return;
    if (start === null) start = a;
    end = z;
  });
  return start !== null && end !== null && end > start
    ? { from: start, to: end }
    : null;
}

/**
 * A change of plain words, placed by the words themselves where its block
 * doesn't line up exactly: the stretch it replaces is whole characters of
 * one reading block, and the editor holds exactly those characters, with
 * the text around them found exactly once. Null when any of that fails.
 */
function findPlain(
  map: ReturnType<typeof editorMap>,
  doc: PMNode,
  change: TextChange,
): Op | null {
  if (SYNTAX.test(change.insert)) return null;
  const { places } = map;
  const start = places.toReading(change.from, 1);
  if (!start) return null;
  const r = start.block;
  let i = start.offset;
  let j = i;
  if (change.to > change.from) {
    const end = places.toReading(change.to, -1);
    if (!end || end.block !== r || end.offset <= i) return null;
    j = end.offset;
  }
  // The stretch starts where a character starts and ends where one ends:
  // no syntax at its edges is taken in, such as the spaces of a line
  // break, which the editor doesn't show as text.
  const md = (offset: number, side: -1 | 1) =>
    places.toMarkdown({ block: r, offset }, side);
  if (md(i, 1) !== change.from) return null;
  if (j > i && md(j, -1) !== change.to) return null;
  const at = map.locate(r, i);
  if (!at) return null;
  const b = map.blocks[at.e];
  const words = places.texts[r].slice(i, j);
  // Never across a line break.
  if (/[\r\n]/.test(words)) return null;
  // The very words, not just ones that read alike.
  if (b.text.slice(at.offset, at.offset + words.length) !== words) return null;
  const from = b.at[at.offset];
  const to = b.at[at.offset + words.length];
  const marks = marksOf(doc, from, to);
  if (from === undefined || to === undefined || !marks) return null;
  return {
    from,
    to,
    insert: change.insert,
    marks: from === to ? undefined : marks,
  };
}

/** The marks every character from `from` to `to` has, or null when they
 *  differ. An empty stretch has none to keep. */
function marksOf(
  doc: PMNode,
  from: number,
  to: number,
): readonly Mark[] | null {
  let marks: readonly Mark[] | undefined;
  let same = true;
  doc.nodesBetween(from, to, (node) => {
    if (!node.isInline) return true;
    if (marks === undefined) marks = node.marks;
    else if (!Mark.sameSet(marks, node.marks)) same = false;
    return false;
  });
  return same ? (marks ?? Mark.none) : null;
}

/**
 * Where a change of plain words is typed in the editor, or null: in its
 * block when the editor shows that block as the Markdown reads it, else
 * where its words, and the text around them, are found exactly once.
 * The new words keep the marks of those they replace (a link, a comment,
 * bold), when all of them have the same; else it isn't typed here.
 */
function placePlain(
  map: ReturnType<typeof editorMap>,
  doc: PMNode,
  change: TextChange,
): Op | null {
  const edit = map.places.plainEdit(change);
  const e = edit ? map.byReading.get(edit.block) : undefined;
  const b = e === undefined ? null : map.blocks[e];
  const from = b?.at[edit?.from ?? 0];
  const to = b?.at[edit?.to ?? 0];
  const marks =
    edit && b && from !== undefined && to !== undefined
      ? marksOf(doc, from, to)
      : null;
  if (edit && b && marks && comparable(b.text) === comparable(edit.text))
    return {
      from: from!,
      to: to!,
      insert: edit.insert,
      marks: from === to ? undefined : marks,
    };
  // A block the editor shows a little differently.
  return findPlain(map, doc, change);
}

/**
 * For each change, the editor range of the words it replaces when it is a
 * change of plain words, placed exactly as making it places it (so what
 * the review draws is what Accept changes); null for one that isn't.
 */
export function plainPlaces(
  editor: Editor,
  markdown: string,
  changes: readonly TextChange[],
): ({ from: number; to: number } | null)[] {
  const map = editorMap(editor, markdown);
  return changes.map((change) => {
    const op = placePlain(map, editor.state.doc, change);
    return op && { from: op.from, to: op.to };
  });
}

type Op = {
  from: number;
  to: number;
  insert: string | Fragment;
  /** The marks of the text it replaces, which the new text keeps. */
  marks?: readonly Mark[];
};

const strip = (node: Record<string, unknown>): Record<string, unknown> => ({
  ...node,
  ...(node.attrs ? { attrs: { ...(node.attrs as object), id: null } } : {}),
  ...(node.marks
    ? {
        marks: (node.marks as { type: string }[]).filter(
          (m) => m.type !== "comment",
        ),
      }
    : {}),
  ...(node.content
    ? { content: (node.content as Record<string, unknown>[]).map(strip) }
    : {}),
});

/**
 * The editor steps that make `changes` (positions in `markdown`, the text
 * the editor shows now), and for each change whether its place is
 * confirmed; one that isn't gets no step. Null when the steps would
 * overlap. A change of plain text is typed in place, keeping the
 * formatting and comments around it. A change of Markdown syntax (a
 * missing `*`, say) reads the top-level block it is in anew, but only
 * after checking that the editor shows exactly that block there now.
 */
function plan(
  editor: Editor,
  markdown: string,
  changes: readonly TextChange[],
): { ops: Op[]; placed: boolean[] } | null {
  const map = editorMap(editor, markdown);
  const source = parseSourceBlocks(markdown);
  const blockOf = (c: TextChange) =>
    source.findIndex((b) => b.pos <= c.from && c.to <= b.pos + b.size);
  // Each change: typed in place, read anew with its block, or not placed.
  const plain = new Map<number, Op>();
  const reread = new Map<number, number[]>();
  const placed = changes.map(() => false);
  changes.forEach((change, i) => {
    const found = placePlain(map, editor.state.doc, change);
    if (found) {
      plain.set(i, found);
      placed[i] = true;
      return;
    }
    const block = blockOf(change);
    if (block >= 0) reread.set(block, [...(reread.get(block) ?? []), i]);
  });
  const ops: Op[] = [];
  const doc = editor.state.doc;
  const parse = (text: string) =>
    (editor.markdown!.parse(text).content ?? []).map((n) =>
      editor.schema.nodeFromJSON(n),
    );
  // Compared without ids and comment marks, with text pieces merged.
  const same = (a: PMNode, b: PMNode) =>
    editor.schema
      .nodeFromJSON(strip(a.toJSON()))
      .eq(editor.schema.nodeFromJSON(strip(b.toJSON())));
  const hasComment = (node: PMNode) => {
    let found = false;
    node.descendants((child) => {
      if (child.marks.some((m) => m.type.name === "comment")) found = true;
      return !found;
    });
    return found;
  };
  // An empty paragraph (Enter pressed twice) is in the editor, not in the
  // Markdown.
  const blank = (node: PMNode) =>
    node.type.name === "paragraph" && node.content.size === 0;
  for (const [index, needs] of reread) {
    const block = source[index];
    const read = () => {
      // The editor's top-level node where this block starts.
      const before = parse(markdown.slice(0, block.pos).trimEnd()).length;
      let first = -1;
      for (let i = 0, counted = 0; i < doc.childCount; i++) {
        if (blank(doc.child(i))) continue;
        if (counted === before) {
          first = i;
          break;
        }
        counted++;
      }
      const old = parse(block.text.trimEnd());
      if (first < 0 || !old.length || first + old.length > doc.childCount)
        return null;
      let from = 0;
      for (let i = 0; i < first; i++) from += doc.child(i).nodeSize;
      let to = from;
      for (let i = 0; i < old.length; i++) {
        const shown = doc.child(first + i);
        // Read anew, the block would lose its comments' marks, and the
        // comments their place: such a change is left out.
        if (hasComment(shown) || !same(shown, old[i])) return null;
        to += shown.nodeSize;
      }
      // Every change in the block, plain ones too, goes in its new text.
      const inside = changes
        .map((c, i) => ({ c, i }))
        .filter(({ c }) => blockOf(c) === index);
      let text = block.text;
      for (const { c } of [...inside].reverse())
        text =
          text.slice(0, c.from - block.pos) +
          c.insert +
          text.slice(c.to - block.pos);
      const made = parse(text.trimEnd());
      if (!made.length) return null;
      // The first block keeps its id, so what refers to it still finds it.
      const firstId = doc.child(first).attrs.id;
      if (firstId && made[0].type === doc.child(first).type)
        made[0] = made[0].type.create(
          { ...made[0].attrs, id: firstId },
          made[0].content,
          made[0].marks,
        );
      return { op: { from, to, insert: Fragment.from(made) }, inside };
    };
    const done = read();
    if (!done) continue; // Its plain changes are still typed in place.
    ops.push(done.op);
    for (const { i } of done.inside) {
      plain.delete(i);
      placed[i] = true;
    }
    for (const i of needs) placed[i] = true;
  }
  ops.push(...plain.values());
  ops.sort((a, b) => b.from - a.from);
  for (let i = 1; i < ops.length; i++)
    if (ops[i].to > ops[i - 1].from) return null;
  return { ops, placed };
}

/** For each of `changes`, whether its place in the editor is confirmed,
 *  so it can be made; null when they can't be made together at all. */
export const placeableInEditor = (
  editor: Editor,
  markdown: string,
  changes: readonly TextChange[],
) => plan(editor, markdown, changes)?.placed ?? null;

/** Whether all of `changes` can be made in the editor now. */
export const canApplyInEditor = (
  editor: Editor,
  markdown: string,
  changes: readonly TextChange[],
) => !!plan(editor, markdown, changes)?.placed.every(Boolean);

/**
 * Makes `changes` in the visual editor as one undo step of its own, as the
 * writer's edit: saved, counted and undone like typing. All or nothing:
 * false, and nothing changed, when they can't all be made exactly.
 */
export function applyInEditor(
  editor: Editor,
  markdown: string,
  changes: readonly TextChange[],
): boolean {
  return !!applyWithUndo(editor, markdown, changes);
}

/** How to take edits made by `applyWithUndo` back: the editor's content
 *  right after them, and the steps that invert them. */
export type EditorUndo = { doc: PMNode; steps: Step[] };

/** `applyInEditor`, giving back how to undo exactly those edits; null
 *  when nothing was made. */
export function applyWithUndo(
  editor: Editor,
  markdown: string,
  changes: readonly TextChange[],
): EditorUndo | null {
  const planned = plan(editor, markdown, changes);
  if (!planned?.placed.every(Boolean)) return null;
  const ops = planned.ops;
  const tr = editor.state.tr;
  try {
    for (const op of ops)
      if (typeof op.insert !== "string")
        tr.replaceWith(op.from, op.to, op.insert);
      else if (op.insert && op.marks)
        tr.replaceWith(
          op.from,
          op.to,
          editor.schema.text(op.insert, op.marks as Mark[]),
        );
      else if (op.insert) tr.insertText(op.insert, op.from, op.to);
      else tr.delete(op.from, op.to);
  } catch {
    return null;
  }
  const steps = tr.steps.map((step, i) => step.invert(tr.docs[i])).reverse();
  // Its own step: typing just before or after isn't undone with it.
  editor.view.dispatch(closeHistory(tr));
  editor.view.dispatch(closeHistory(editor.state.tr));
  return { doc: editor.state.doc, steps };
}

/** Whether `undo` can take its edits back now: the editor's content is
 *  just as they left it. */
export const canUndoInEditor = (editor: Editor, undo: EditorUndo) =>
  editor.state.doc === undo.doc || editor.state.doc.eq(undo.doc);

/** Takes edits back as a new step of their own, as the writer's edit. */
export function undoInEditor(editor: Editor, undo: EditorUndo): boolean {
  if (!canUndoInEditor(editor, undo)) return false;
  const tr = editor.state.tr;
  try {
    for (const step of undo.steps) tr.step(step);
  } catch {
    return false;
  }
  editor.view.dispatch(closeHistory(tr));
  editor.view.dispatch(closeHistory(editor.state.tr));
  return true;
}

/** The editor text block that holds a position, as a DOM element. */
export function blockElement(editor: Editor, pos: number): Element | null {
  try {
    const $pos = editor.state.doc.resolve(pos);
    if ($pos.depth < 1) return null;
    const node = editor.view.nodeDOM($pos.before($pos.depth));
    return node instanceof Element ? node : null;
  } catch {
    return null;
  }
}
