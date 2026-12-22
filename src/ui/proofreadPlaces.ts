// Proofreads are placed in a document's Markdown (core/proofreadJobs.ts).
// This finds those places in the visual editor, to draw them and to turn the
// writer's selection into a Markdown range, and makes a proofread's changes
// there as one undoable step. It also keeps the caret's place in the words
// across a switch to the Markdown view and back. Loaded with the rest of
// the proofreading screen, or by that switch, on first use.
import type { Editor } from "@tiptap/react";
import { Fragment, Mark, type Node as PMNode } from "@tiptap/pm/model";
import { closeHistory } from "@tiptap/pm/history";
import type { Step } from "@tiptap/pm/transform";
import { readingPlaces } from "../core/readingPlaces";
import { LINE_START_SYNTAX } from "../core/proofread";
import type { TextChange, TextRange } from "../core/textChanges";
import { OBJECT } from "../readingText";
import { SCROLL_FILE, scrollFileOf } from "../core/scrollFiles";
import { fileParser } from "./scrollNodes";

/** What writes and reads the Markdown of what a proofread reads: the
 *  editor's own, or in a Scroll a file's (its editor can't: its top node
 *  is the Scroll). */
export const markdownOf = (editor: Editor) =>
  scrollFileOf(editor) === undefined
    ? editor.markdown!
    : fileParser().markdown!;

/** What of the editor a proofread reads: its top-level blocks, from `from`
 *  to `to`. That is the whole document, or in a Scroll the text of the
 *  file proofread, after its name line, so nothing read or placed there
 *  reaches another file. */
export type Scope = {
  from: number;
  to: number;
  blocks: PMNode[];
  /** The Scroll file it is; none for a file's own editor. */
  file?: string;
};

/** The editor's part a proofread reads now; null when the Scroll's file
 *  isn't in it (yet). */
export function scopeOf(editor: Editor): Scope | null {
  const doc = editor.state.doc;
  const file = scrollFileOf(editor);
  if (file === undefined) {
    const blocks: PMNode[] = [];
    doc.forEach((block) => void blocks.push(block));
    return { from: 0, to: doc.content.size, blocks };
  }
  let found: Scope | null = null;
  doc.forEach((line, offset) => {
    if (found || line.type.name !== SCROLL_FILE) return;
    if (line.attrs.docId !== file || !line.firstChild) return;
    const blocks: PMNode[] = [];
    line.forEach((block, _, i) => void (i > 0 && blocks.push(block)));
    const from = offset + 1 + line.firstChild.nodeSize;
    found = { from, to: offset + line.nodeSize - 1, blocks, file };
  });
  return found;
}

/** The index in `scope.blocks` of the top-level block holding `pos`. */
const topIndex = (doc: PMNode, scope: Scope, pos: number) =>
  scope.file === undefined
    ? doc.resolve(pos).index(0)
    : doc.resolve(pos).index(1) - 1;

/** A text block of the editor: its text as read, and the editor position
 *  of each of its characters (and of its end). */
type EditorBlock = { pos: number; node: PMNode; text: string; at: number[] };

function editorBlocks(doc: PMNode, scope: Scope): EditorBlock[] {
  const blocks: EditorBlock[] = [];
  doc.nodesBetween(scope.from, scope.to, (node, pos) => {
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
    if (node.type.spec.code) {
      blocks.push({ pos, node, text, at });
      return false;
    }
    // Spaces at the start or end of a line (a space typed before Enter or
    // Shift+Enter, text pasted with them, the two spaces of a line break)
    // stay in the editor but aren't in what the Markdown reads, which drops
    // spaces and tabs before a line and any white space after it. Left out
    // here as there, so the block lines up with its reading text; the
    // positions of the rest are unchanged.
    const drop = new Uint8Array(text.length);
    for (let start = 0, i = 0; i <= text.length; i++) {
      if (i < text.length && text[i] !== "\n") continue;
      let a = start;
      while (a < i && (text[a] === " " || text[a] === "\t")) drop[a++] = 1;
      for (let z = i - 1; z >= a && /[^\S\n]/u.test(text[z]); z--) drop[z] = 1;
      start = i + 1;
    }
    if (drop.includes(1)) {
      let kept = "";
      const keptAt: number[] = [];
      for (let i = 0; i < text.length; i++)
        if (!drop[i]) {
          kept += text[i];
          keptAt.push(at[i]);
        }
      keptAt.push(keptAt.length ? keptAt[keptAt.length - 1] + 1 : pos + 1);
      blocks.push({ pos, node, text: kept, at: keptAt });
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

// The same editor text and Markdown are asked about many times while a
// proofread is drawn and made.
let lastMap: {
  doc: PMNode;
  file: string | undefined;
  markdown: string;
  map: ReturnType<typeof makeMap>;
} | null = null;

/**
 * The ways between the Markdown and the editor's positions now. `markdown`
 * is the Markdown the editor writes of its content (what a proofread in
 * the visual editor works on): each top-level block's own Markdown is then
 * found in it, in order, so which block a Markdown position belongs to is
 * known exactly, with no reading of it to line up. Within a block, its
 * paragraphs line up one to one where they read the same; elsewhere a fix
 * is placed by its own words, made unique inside that block.
 */
export function editorMap(editor: Editor, markdown: string) {
  const doc = editor.state.doc;
  const file = scrollFileOf(editor);
  if (
    lastMap?.doc !== doc ||
    lastMap.file !== file ||
    lastMap.markdown !== markdown
  )
    lastMap = { doc, file, markdown, map: makeMap(editor, markdown) };
  return lastMap.map;
}

/** Where each top-level block's own Markdown is in `markdown`, in order,
 *  with only white space (or the `&nbsp;` of an empty paragraph) between;
 *  null when they can't all be found so. */
function blockRanges(editor: Editor, markdown: string, scope: Scope) {
  const ranges: { from: number; to: number }[] = [];
  let at = 0;
  for (const block of scope.blocks) {
    const own = markdownOf(editor).serialize({
      type: "doc",
      content: [block.toJSON()],
    });
    const piece = own.replace(/^\n+|\n+$/g, "");
    if (!piece) {
      ranges.push({ from: at, to: at });
      continue;
    }
    const found = markdown.indexOf(piece, at);
    if (found < 0 || !/^(?:\s|&nbsp;)*$/.test(markdown.slice(at, found)))
      return null;
    ranges.push({ from: found, to: found + piece.length });
    at = found + piece.length;
  }
  return /^(?:\s|&nbsp;)*$/.test(markdown.slice(at)) ? ranges : null;
}

/** Text with every run of white space of any kind as one space, and where
 *  each of its characters came from. */
function evenOut(parts: { key: number; text: string }[]) {
  let text = "";
  const from: { key: number; offset: number }[] = [];
  const index = new Map<number, number[]>();
  let space = true;
  for (const { key, text: t } of parts) {
    const own: number[] = [];
    index.set(key, own);
    for (let offset = 0; offset <= t.length; offset++) {
      // Each part ends in a space between it and the next.
      const c = offset < t.length ? t[offset] : " ";
      const blank = /[\s\u00a0\u202f\u2028\u2029￼]/u.test(c);
      if (blank && space) {
        own.push(text.length - (offset < t.length ? 1 : 0));
        continue;
      }
      own.push(text.length);
      text += blank ? " " : c;
      from.push({ key, offset });
      space = blank;
    }
  }
  return { text, from, index };
}

/** The index of the range (sorted, apart) that holds `at`, or -1. */
function rangeAt(ranges: readonly { from: number; to: number }[], at: number) {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ranges[mid].to <= at) lo = mid + 1;
    else if (ranges[mid].from > at) hi = mid - 1;
    else return mid;
  }
  return -1;
}

const occurrences = (text: string, part: string) => {
  let n = 0;
  let at = -1;
  for (let i = text.indexOf(part); i >= 0; i = text.indexOf(part, i + 1)) {
    n++;
    at = i;
  }
  return { n, at };
};

function makeMap(editor: Editor, markdown: string) {
  const places = placesOf(markdown);
  const doc = editor.state.doc;
  // A Scroll's file not there (yet) has nothing to place.
  const scope = scopeOf(editor) ?? { from: 0, to: 0, blocks: [] };
  const tops = scope.blocks.length;
  const blocks = editorBlocks(doc, scope);
  const ranges = blockRanges(editor, markdown, scope);
  // The top-level block each editor paragraph is in, and each reading
  // block's, by where its Markdown starts.
  const topOf = blocks.map((b) => topIndex(doc, scope, b.pos));
  const readTop = places.texts.map((_, r) => {
    const at = places.toMarkdown({ block: r, offset: 0 });
    return ranges && at !== null ? rangeAt(ranges, at) : -1;
  });
  // Each top-level block's reading blocks and editor paragraphs.
  const readIn = Array.from({ length: tops }, () => [] as number[]);
  const shownIn = Array.from({ length: tops }, () => [] as number[]);
  readTop.forEach((t, r) => t >= 0 && readIn[t].push(r));
  topOf.forEach((t, e) => shownIn[t].push(e));
  // Within one top-level block, its paragraphs one to one, in order, when
  // there are as many on each side; sure where they read the same.
  const align = blocks.map(() => -1);
  const byReading = new Map<number, number>();
  if (ranges)
    for (let t = 0; t < tops; t++) {
      const rs = readIn[t];
      const es = shownIn[t].filter((e) => blocks[e].text.trim());
      if (rs.length !== es.length) continue;
      rs.forEach((r, q) => {
        if (comparable(blocks[es[q]].text) !== comparable(places.texts[r]))
          return;
        align[es[q]] = r;
        byReading.set(r, es[q]);
      });
    }
  // Each top-level block's text on both sides, evened out, built when
  // first needed.
  const evened = new Map<number, ReturnType<typeof both>>();
  const both = (t: number) => ({
    read: evenOut(readIn[t].map((r) => ({ key: r, text: places.texts[r] }))),
    shown: evenOut(shownIn[t].map((e) => ({ key: e, text: blocks[e].text }))),
  });
  /** Why the last `find` found nothing, in a few words. */
  let missed = "";
  /**
   * Where reading block `r`'s stretch from `i` to `j` is in the editor,
   * for a paragraph that doesn't read the same on both sides: inside its
   * own top-level block only, by the stretch with as little of the text
   * around it as makes it occur exactly once in that block on each side.
   */
  function find(r: number, i: number, j: number) {
    missed = "";
    const t = readTop[r];
    if (t < 0) {
      missed = ranges
        ? "its place isn't in a block of the editor"
        : "the editor's blocks can't be found in this Markdown";
      return null;
    }
    if (!evened.has(t)) evened.set(t, both(t));
    const { read: R, shown: S } = evened.get(t)!;
    const own = R.index.get(r)!;
    const ci = own[i];
    const cj = own[j];
    if (ci === undefined || cj === undefined) return null;
    for (const reach of [0, 8, 16, 32, 64, Infinity]) {
      const a = Math.max(0, ci - reach);
      const z = Math.min(R.text.length, cj + reach);
      const part = R.text.slice(a, z);
      if (!part.trim()) continue;
      const inRead = occurrences(R.text, part);
      const inShown = occurrences(S.text, part);
      missed = `in its block, its words with ${part.length - (cj - ci)} characters around them occur ${inRead.n} ${inRead.n === 1 ? "time" : "times"} as the Markdown reads them and ${inShown.n} as the editor shows them`;
      if (inRead.n === 1 && inShown.n === 1) {
        const at = inShown.at + (ci - a);
        const here = S.from[at];
        if (here && here.offset < blocks[here.key].text.length)
          return { e: here.key, offset: here.offset };
        const before = S.from[at - 1];
        return before ? { e: before.key, offset: before.offset + 1 } : null;
      }
      if (inRead.n === 0 || inShown.n === 0 || (a === 0 && z === R.text.length))
        break;
    }
    return null;
  }
  /** Where reading block `r`'s character `k` is in the editor, where its
   *  paragraph reads the same on both sides. */
  function locate(r: number, k: number): { e: number; offset: number } | null {
    const e = byReading.get(r);
    return e === undefined ? null : { e, offset: k };
  }
  /**
   * Where editor paragraph `e`'s character `k` is in the reading, for a
   * paragraph that doesn't read the same on both sides (an address in it
   * is read as one character): by the words just before it, or just
   * after, that occur exactly once in its top-level block on each side.
   */
  function back(
    e: number,
    k: number,
  ): { block: number; offset: number } | null {
    const t = topOf[e];
    if (!readIn[t]?.length) return null;
    if (!evened.has(t)) evened.set(t, both(t));
    const { read: R, shown: S } = evened.get(t)!;
    const c = S.index.get(e)?.[k];
    if (c === undefined) return null;
    // At the start or the end of the block's words: the reading's too.
    let at: number | null = !S.text.slice(0, c).trim()
      ? 0
      : !S.text.slice(c).trim()
        ? R.text.trimEnd().length
        : null;
    // Else the fewest words just before, or just after, that occur once
    // on each side; never past the address, which the reading lacks.
    for (const before of [true, false]) {
      for (let n = 1; at === null && n <= 64; n++) {
        const [a, z] = before ? [c - n, c] : [c, c + n];
        if (a < 0 || z > S.text.length) break;
        const part = S.text.slice(a, z);
        const inRead = occurrences(R.text, part);
        if (!inRead.n) break;
        if (inRead.n === 1 && occurrences(S.text, part).n === 1)
          at = inRead.at + (c - a);
      }
    }
    if (at === null) return null;
    const here = R.from[at];
    if (here) return { block: here.key, offset: here.offset };
    const last = R.from[at - 1];
    return last ? { block: last.key, offset: last.offset + 1 } : null;
  }
  return {
    places,
    /** What of the editor the map is of. */
    scope,
    blocks,
    align,
    byReading,
    /** The Markdown range of each top-level block, or null when the
     *  editor's blocks can't be found in this Markdown. */
    ranges,
    locate,
    back,
    find,
    /** The editor paragraph reading block `r` is in or paired with. */
    pairOf: (r: number) => {
      const e = byReading.get(r);
      if (e !== undefined) return e;
      const t = readTop[r];
      const first = topOf.findIndex((x) => x === t);
      return t >= 0 && first >= 0 ? first : undefined;
    },
    /** Why the last `find` found nothing. */
    missed: () => missed,
    /** The editor position of a Markdown offset, or null where it can't be
     *  found exactly. */
    pos(offset: number, side: -1 | 1): number | null {
      const place = places.toReading(offset, side);
      if (!place) return null;
      // The nearest read character, but never past a paragraph break: text
      // the reader doesn't read (a footnote definition) has no place.
      const near = places.toMarkdown(place, side);
      if (
        near === null ||
        /\n[ \t]*\n/.test(
          side > 0
            ? markdown.slice(offset, near)
            : markdown.slice(near, offset),
        )
      )
        return null;
      const found =
        locate(place.block, place.offset) ??
        find(place.block, place.offset, place.offset);
      if (!found) return null;
      const b = blocks[found.e];
      const k = Math.min(found.offset, b.text.length);
      return side < 0 ? endOf(b, k) : b.at[k];
    },
  };
}

const UNREAD =
  "Its words aren't read as text from the Markdown (a footnote definition, HTML, code or an address), so their place in the editor isn't known.";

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
  const { places, blocks, align, back } = editorMap(editor, markdown);
  let start: number | null = null;
  let end: number | null = null;
  blocks.forEach((b, e) => {
    const first = b.pos + 1;
    const last = first + b.node.content.size;
    if (last < from || first > to) return;
    const offset = (pos: number) => {
      const i = b.at.findIndex((p) => p >= pos);
      return i < 0 ? b.text.length : i;
    };
    // A paragraph that reads differently from the Markdown (an address in
    // it is read as one character) is placed by the words around.
    const place = (k: number) =>
      align[e] < 0 ? back(e, k) : { block: align[e], offset: k };
    const from_ = place(offset(Math.max(from, first)));
    const to_ = place(offset(Math.min(to, last)));
    if (!from_ || !to_) return;
    const a = places.toMarkdown(from_);
    // An end stays before closing syntax: the end of "plan" in `**plan**`.
    const z = places.toMarkdown(to_, -1);
    if (a === null || z === null) return;
    if (start === null) start = a;
    end = z;
  });
  return start !== null && end !== null && end > start
    ? { from: start, to: end }
    : null;
}

/**
 * A change of plain words where plainEdit can't make it (its block reads a
 * little differently, or it crosses an escape): the stretch it replaces is
 * whole characters of one reading block, its block is surely paired with
 * an editor block (editorMap's locate), and the editor holds exactly those
 * characters there. Null when any of that fails.
 */
function tryPlain(
  map: ReturnType<typeof editorMap>,
  doc: PMNode,
  change: TextChange,
): Op | string {
  if (SYNTAX.test(change.insert))
    return "It puts in Markdown syntax, so its paragraph would be read anew.";
  const { places } = map;
  const start = places.toReading(change.from, 1);
  if (!start) return UNREAD;
  // Its words aren't read as text at all: the nearest read character is
  // past them (a footnote definition, HTML, an address).
  const nearest = places.toMarkdown(start, 1);
  if (nearest === null || nearest >= Math.max(change.to, change.from + 1))
    return UNREAD;
  const r = start.block;
  let i = start.offset;
  let j = i;
  if (change.to > change.from) {
    const end = places.toReading(change.to, -1);
    if (!end || end.block !== r || end.offset <= i)
      return "It reaches past its paragraph or holds no words.";
    j = end.offset;
  }
  // The stretch starts where a character starts and ends where one ends:
  // no syntax at its edges is taken in, such as the spaces of a line
  // break, which the editor doesn't show as text.
  const md = (offset: number, side: -1 | 1) =>
    places.toMarkdown({ block: r, offset }, side);
  if (md(i, 1) !== change.from || (j > i && md(j, -1) !== change.to))
    return "It takes in Markdown syntax at its edges.";
  const at = map.locate(r, i) ?? map.find(r, i, j);
  if (!at) return `Its place in the editor isn't sure: ${map.missed()}.`;
  const b = map.blocks[at.e];
  const words = places.texts[r].slice(i, j);
  // Never across a line break.
  if (/[\r\n]/.test(words)) return "It spans a line break.";
  // The very words, not just ones that read alike.
  if (b.text.slice(at.offset, at.offset + words.length) !== words)
    return "The editor holds other characters there.";
  // At the start of a line in the editor, "1. ", "- " or "# " would make
  // the saved file read a list or heading the editor doesn't show.
  if (at.offset === 0 || b.text[at.offset - 1] === "\n") {
    const rest = b.text.slice(at.offset + words.length).split("\n")[0];
    if (LINE_START_SYNTAX.test(change.insert + rest))
      return "At a line's start it would make a list or heading.";
  }
  const { from, to } = stretch(b, at.offset, at.offset + words.length);
  const marks = marksOf(doc, from, to);
  if (from === undefined || to === undefined || !marks)
    return "Its words don't all have the same formatting, link or comment.";
  return {
    from,
    to,
    insert: change.insert,
    marks: from === to ? undefined : marks,
  };
}

function findPlain(
  map: ReturnType<typeof editorMap>,
  doc: PMNode,
  change: TextChange,
): Op | null {
  const found = tryPlain(map, doc, change);
  return typeof found === "string" ? null : found;
}

/**
 * Where a stretch of a block's text is in the editor: from its first
 * character to just after its last. The spaces before a line break (left
 * out of `text`) are never in it, and an insertion at a line's end goes
 * right after the word, before them.
 */
function stretch(b: EditorBlock, i: number, j: number) {
  const to = endOf(b, j);
  return { from: i === j ? to : b.at[i], to };
}

/** Just after a block's character `k - 1`, or at its start: the end of a
 *  stretch that ends at `k`. */
function endOf(b: EditorBlock, k: number) {
  return k > 0 && b.text[k - 1] !== "\n" ? b.at[k - 1] + 1 : b.at[k];
}

/** The marks every character from `from` to `to` has, or null when they
 *  differ. At a single place (an insertion), the marks on both sides of
 *  it, or null when they differ: at the edge of bold, italic or a link it
 *  can't be told which side the new words belong to. */
function marksOf(
  doc: PMNode,
  from: number,
  to: number,
): readonly Mark[] | null {
  if (from === to) {
    const $at = doc.resolve(from);
    const before = $at.nodeBefore?.isInline ? $at.nodeBefore.marks : Mark.none;
    const after = $at.nodeAfter?.isInline ? $at.nodeAfter.marks : Mark.none;
    return Mark.sameSet(before, after) ? before : null;
  }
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
 * through the block it is surely paired with (findPlain).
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
  const { from, to } = b && edit ? stretch(b, edit.from, edit.to) : {};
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
  /** The changes it makes. */
  ids?: number[];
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
  // The top-level block a change is in: by the table of where each block's
  // own Markdown is.
  const blockOf = (c: TextChange) =>
    map.ranges?.findIndex(
      (x) => x.from < x.to && x.from <= c.from && c.to <= x.to,
    ) ?? -1;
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
  const { scope } = map;
  const parse = (text: string) =>
    (markdownOf(editor).parse(text).content ?? []).map((n) =>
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
  for (const [index, needs] of reread) {
    const range = map.ranges![index];
    const read = () => {
      // Its own top-level block, from the table, read anew: only where its
      // Markdown, read alone, gives back exactly what the editor shows.
      const shown = scope.blocks[index];
      const old = parse(markdown.slice(range.from, range.to));
      // Read anew, the block would lose its comments' marks, and the
      // comments their place: such a change is left out.
      if (old.length !== 1 || hasComment(shown) || !same(shown, old[0]))
        return null;
      let from = scope.from;
      for (let i = 0; i < index; i++) from += scope.blocks[i].nodeSize;
      const to = from + shown.nodeSize;
      // Every change in the block, plain ones too, goes in its new text.
      const inside = changes
        .map((c, i) => ({ c, i }))
        .filter(({ c }) => blockOf(c) === index);
      let text = markdown.slice(range.from, range.to);
      for (const { c } of [...inside].reverse())
        text =
          text.slice(0, c.from - range.from) +
          c.insert +
          text.slice(c.to - range.from);
      const made = parse(text);
      if (!made.length) return null;
      // The first block keeps its id, so what refers to it still finds it.
      const firstId = shown.attrs.id;
      if (firstId && made[0].type === shown.type)
        made[0] = made[0].type.create(
          { ...made[0].attrs, id: firstId },
          made[0].content,
          made[0].marks,
        );
      return { op: { from, to, insert: Fragment.from(made) }, inside };
    };
    const done = read();
    if (!done) continue; // Its plain changes are still typed in place.
    const ids = [...new Set([...done.inside.map(({ i }) => i), ...needs])];
    ops.push({ ...done.op, ids });
    for (const i of ids) {
      plain.delete(i);
      placed[i] = true;
    }
  }
  for (const [i, op] of plain) ops.push({ ...op, ids: [i] });
  ops.sort((a, b) => b.from - a.from);
  // Two places that overlap can't both be right: both are left out, and
  // the others still stand.
  const clash = new Set<Op>();
  for (let i = 1; i < ops.length; i++)
    if (ops[i].to > ops[i - 1].from) {
      clash.add(ops[i]);
      clash.add(ops[i - 1]);
    }
  for (const op of clash) for (const i of op.ids ?? []) placed[i] = false;
  return { ops: ops.filter((op) => !clash.has(op)), placed };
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

/** Why a fix can't be made in the visual editor: for the writer to see,
 *  and send us, without anything being sent anywhere. */
export type PlaceReason = {
  /** Which rule left it out, in words. */
  rule: string;
  /** Around the first difference between its paragraph as the editor
   *  holds it and as the Markdown reads it (about 30 characters each
   *  side), every character but letters, digits, a plain space and
   *  common marks shown by its code point, as `U+00A0`. Null when the two
   *  don't differ, or the paragraph can't be found in the editor. */
  editor: string | null;
  markdown: string | null;
};

/** Shows what can't be seen: odd spaces, invisible marks, line breaks,
 *  each as its code point in brackets, such as `[U+00A0]`. */
const visible = (text: string) =>
  [...text]
    .map((c) =>
      /[\p{L}\p{N} .,;:!?'"()\-–—«»„“”‘’/&*_#%+=@$€]/u.test(c)
        ? c
        : `[U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`,
    )
    .join("");

/** Why `change` (positions in `markdown`) can't be made in the visual
 *  editor now, or null when it can. */
export function whyNotPlaced(
  editor: Editor,
  markdown: string,
  change: TextChange,
): PlaceReason | null {
  if (placeableInEditor(editor, markdown, [change])?.[0]) return null;
  const map = editorMap(editor, markdown);
  const found = tryPlain(map, editor.state.doc, change);
  const rule =
    typeof found !== "string"
      ? "It overlaps another fix's place."
      : SYNTAX.test(change.insert)
        ? "Its stretch holds Markdown formatting marks, so it is made by reading its paragraph anew: refused when the paragraph holds a comment, the editor shows it differently, or it can't be told apart from another."
        : found;
  // The paragraph on both sides, and where they first differ.
  const place = map.places.toReading(change.from, 1);
  if (!place) return { rule, editor: null, markdown: null };
  const read = map.places.texts[place.block];
  // Only the paragraph it is paired with, never one that merely looks
  // like it (a twin).
  const e = map.pairOf(place.block);
  if (e === undefined)
    return {
      rule,
      editor: null,
      markdown: visible(read.slice(0, 60)),
    };
  const shown = e === undefined ? null : map.blocks[e].text;
  if (shown === null || shown === read)
    return { rule, editor: null, markdown: null };
  let d = 0;
  while (d < shown.length && d < read.length && shown[d] === read[d]) d++;
  const around = (text: string) =>
    visible(text.slice(Math.max(0, d - 30), d + 30));
  return { rule, editor: around(shown), markdown: around(read) };
}

/** The caret as the page shows it: a native move (End, Ctrl+Home) can
 *  come before the browser's selectionchange tells the editor. */
function shownHead(editor: Editor): number {
  const { view } = editor;
  const selection = view.dom.ownerDocument.getSelection();
  if (selection?.focusNode && view.dom.contains(selection.focusNode))
    try {
      return view.posAtDOM(selection.focusNode, selection.focusOffset);
    } catch {
      /* A transient DOM selection: the editor's own. */
    }
  return editor.state.selection.head;
}

/** Where the caret is, as an offset in `markdown` (the Markdown the editor
 *  shows: in a Scroll, the caret's file's), by its paragraph and words;
 *  null where that can't be known. For a switch to the Markdown view. */
export function caretInMarkdown(
  editor: Editor,
  markdown: string,
): number | null {
  const pos = shownHead(editor);
  const map = editorMap(editor, markdown);
  const e = map.blocks.findIndex(
    (b) => pos > b.pos && pos <= b.pos + 1 + b.node.content.size,
  );
  if (e < 0) return null;
  const b = map.blocks[e];
  const i = b.at.findIndex((p) => p >= pos);
  const k = i < 0 ? b.text.length : i;
  const place =
    map.align[e] >= 0 ? { block: map.align[e], offset: k } : map.back(e, k);
  return place && map.places.toMarkdown(place);
}

/** The editor position of `offset` in `markdown`, or null: the way back
 *  from the Markdown view. At a paragraph's end there is nothing after it
 *  to find: then by what is before it. */
export function editorPosOf(editor: Editor, markdown: string, offset: number) {
  const map = editorMap(editor, markdown);
  return map.pos(offset, 1) ?? map.pos(offset, -1);
}
