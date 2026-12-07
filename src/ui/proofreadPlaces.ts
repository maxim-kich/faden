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
import { LINE_START_SYNTAX } from "../core/proofread";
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

/** What the Markdown reads as the start of a list item, heading or quote,
 *  and leaves out of the text. */
const MARKER = /^[ \t]*(?:\d{1,9}[.)]|[-+*]|#{1,6}|>)[ \t]+$/;

// The same editor text and Markdown are asked about many times while a
// proofread is drawn and made.
let lastMap: {
  doc: PMNode;
  markdown: string;
  map: ReturnType<typeof makeMap>;
} | null = null;

/** The ways between the Markdown and the editor's positions now. */
export function editorMap(editor: Editor, markdown: string) {
  const doc = editor.state.doc;
  if (lastMap?.doc !== doc || lastMap.markdown !== markdown)
    lastMap = { doc, markdown, map: makeMap(editor, markdown) };
  return lastMap.map;
}

function makeMap(editor: Editor, markdown: string) {
  const places = placesOf(markdown);
  const blocks = editorBlocks(editor.state.doc);
  const shown = blocks.map((b) => loose(b.text));
  const read = places.texts.map(loose);
  const lined = alignBlocks(
    places.texts,
    blocks.map((b) => b.text),
  );
  // When every block lines up, in order and one to one, order alone says
  // which is which, repeated paragraphs too. Otherwise a block is only
  // sure where its text can't be another's: it reads so in exactly one
  // reading block and exactly one editor block.
  const whole = blocks.length === read.length && lined.every((r, e) => r === e);
  const count = (texts: string[]) => {
    const n = new Map<string, number>();
    for (const t of texts) n.set(t, (n.get(t) ?? 0) + 1);
    return n;
  };
  const readCount = count(read);
  const shownCount = count(shown);
  const align = lined.map((r, e) =>
    r >= 0 &&
    (whole || (readCount.get(read[r]) === 1 && shownCount.get(shown[e]) === 1))
      ? r
      : -1,
  );
  // And in step: between it and the sure pairs before and after it, as
  // many paragraphs with text are left over on each side. A pair the diff
  // made by shifting one paragraph onto its neighbour's twin is never in
  // step on both sides.
  if (!whole)
    for (let changed = true; changed;) {
      changed = false;
      const pairs: [number, number][] = [];
      align.forEach((r, e) => {
        if (r >= 0) pairs.push([r, e]);
      });
      const left = (from: [number, number], to: [number, number]) => {
        let reads = 0;
        let shows = 0;
        for (let r = from[0] + 1; r < to[0]; r++) if (read[r].trim()) reads++;
        for (let e = from[1] + 1; e < to[1]; e++) if (shown[e].trim()) shows++;
        return reads === shows;
      };
      const ends: [[number, number], [number, number]] = [
        [-1, -1],
        [read.length, blocks.length],
      ];
      pairs.forEach((pair, q) => {
        const before = q > 0 ? pairs[q - 1] : ends[0];
        const after = q + 1 < pairs.length ? pairs[q + 1] : ends[1];
        if (!left(before, pair) || !left(pair, after)) {
          align[pair[1]] = -1;
          changed = true;
        }
      });
    }
  const byReading = new Map<number, number>();
  align.forEach((r, e) => {
    if (r >= 0) byReading.set(r, e);
  });
  // A paragraph the editor shows with a line-start marker the Markdown
  // reads as syntax ("1984. …" pasted, read as a list item): its reading
  // text, unique on its side, must be exactly the editor block's text after
  // that marker, in exactly one editor block, left over too.
  const paired = new Map<number, { e: number; base: number }>();
  if (!whole)
    read.forEach((text, r) => {
      if (byReading.has(r) || !text.trim() || readCount.get(text) !== 1) return;
      const holders = shown.flatMap((t, e) =>
        lined[e] < 0 &&
        t.endsWith(text) &&
        MARKER.test(t.slice(0, t.length - text.length))
          ? [e]
          : [],
      );
      if (holders.length === 1)
        paired.set(r, {
          e: holders[0],
          base: shown[holders[0]].length - text.length,
        });
    });
  // Each paragraph's readable text, every run of white space of any kind
  // as one space, with where each of its characters came from.
  const loosen = (t: string) => {
    let text = "";
    const from: number[] = [];
    const index: number[] = [];
    let space = false;
    for (let offset = 0; offset <= t.length; offset++) {
      if (offset === t.length) {
        index.push(text.length);
        break;
      }
      // A line break reads as an object character on one side and a
      // newline on the other: both are white space here, as an image is.
      const blank = /[\s\u00a0\u202f\u2028\u2029￼]/u.test(t[offset]);
      if (blank && space) {
        index.push(text.length - 1);
        continue;
      }
      index.push(text.length);
      text += blank ? " " : t[offset];
      from.push(offset);
      space = blank;
    }
    return { text, from, index };
  };
  const evened = { read: new Map(), shown: new Map() } as {
    read: Map<number, ReturnType<typeof loosen>>;
    shown: Map<number, ReturnType<typeof loosen>>;
  };
  const readLoose = (r: number) => {
    if (!evened.read.has(r)) evened.read.set(r, loosen(places.texts[r]));
    return evened.read.get(r)!;
  };
  const shownLoose = (e: number) => {
    if (!evened.shown.has(e)) evened.shown.set(e, loosen(blocks[e].text));
    return evened.shown.get(e)!;
  };
  // Between two paragraphs that surely line up, those left over on each
  // side are paired in order, when there are as many with text on each
  // side. Built when first needed.
  let gaps: Map<number, number> | null = null;
  function pairGaps() {
    const pairs = new Map<number, number>();
    const sure = [...byReading.entries()].sort((x, y) => x[0] - y[0]);
    for (let g = 0; g <= sure.length; g++) {
      const [r0, e0] = g > 0 ? sure[g - 1] : [-1, -1];
      const [r1, e1] = g < sure.length ? sure[g] : [read.length, blocks.length];
      const rs: number[] = [];
      const es: number[] = [];
      for (let r = r0 + 1; r < r1; r++) if (read[r].trim()) rs.push(r);
      for (let e = e0 + 1; e < e1; e++) if (shown[e].trim()) es.push(e);
      if (rs.length === es.length) rs.forEach((r, q) => pairs.set(r, es[q]));
    }
    return pairs;
  }
  const all = (text: string, part: string) => {
    const at: number[] = [];
    for (let i = text.indexOf(part); i >= 0; i = text.indexOf(part, i + 1))
      at.push(i);
    return at;
  };
  /** Why the last `find` found nothing, in a few words. */
  let missed = "";
  /**
   * Where reading block `r`'s stretch from `i` to `j` is in the editor,
   * for a paragraph that doesn't line up exactly: only inside the editor
   * paragraph it is paired with (surely, or in order between sure ones),
   * found by the stretch with a little of its paragraph around it, white
   * space evened out, occurring as often in both and taken at the
   * same-numbered place. More of the paragraph is taken while the counts
   * differ; null when they never agree.
   */
  function find(r: number, i: number, j: number) {
    missed = "";
    gaps ??= pairGaps();
    const e = byReading.get(r) ?? paired.get(r)?.e ?? gaps.get(r);
    if (e === undefined) {
      missed =
        "its paragraph can't be paired with one in the editor: the paragraphs around it differ in number";
      return null;
    }
    const R = readLoose(r);
    const S = shownLoose(e);
    const ci = R.index[i];
    const cj = R.index[j];
    if (ci === undefined || cj === undefined) return null;
    for (const reach of [16, 32, 64, Infinity]) {
      const a = Math.max(0, ci - reach);
      const z = Math.min(R.text.length, cj + reach);
      const part = R.text.slice(a, z);
      if (!part.trim()) continue;
      const inRead = all(R.text, part);
      const inShown = all(S.text, part);
      const k = inRead.indexOf(a);
      missed = `in its paragraph, its words with ${part.length} characters around them occur ${inRead.length} ${inRead.length === 1 ? "time" : "times"} as the Markdown reads them and ${inShown.length} as the editor shows them`;
      if (k >= 0 && inRead.length === inShown.length) {
        const at = inShown[k] + (ci - a);
        const offset = at < S.from.length ? S.from[at] : blocks[e].text.length;
        return { e, offset };
      }
      if (a === 0 && z === R.text.length) break;
    }
    return null;
  }
  /** Where reading block `r`'s character `k` is in the editor, or null
   *  where that isn't sure. */
  function locate(r: number, k: number): { e: number; offset: number } | null {
    const e = byReading.get(r);
    if (e !== undefined) return { e, offset: k };
    const p = paired.get(r);
    return p ? { e: p.e, offset: p.base + k } : null;
  }

  return {
    places,
    blocks,
    align,
    byReading,
    locate,
    find,
    /** The editor paragraph reading block `r` is paired with, if any. */
    pairOf: (r: number) => {
      gaps ??= pairGaps();
      return byReading.get(r) ?? paired.get(r)?.e ?? gaps.get(r);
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

/** Text with every kind of space as a plain one, character for character:
 *  what reads the same whatever space the editor or the Markdown has. */
const loose = (text: string) => text.replace(/[\s\u00a0\u202f￼]/gu, " ");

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
  for (const [index, needs] of reread) {
    const block = source[index];
    const read = () => {
      // The editor's top-level nodes that show this block: found only as
      // every other place is, through the paragraphs its reading is surely
      // paired with (editorMap), never by what they look like.
      const old = parse(block.text.trimEnd());
      if (!old.length) return null;
      const readHere = map.places.texts
        .map((_, r) => r)
        .filter((r) => {
          const at = map.places.toMarkdown({ block: r, offset: 0 });
          return at !== null && at >= block.pos && at < block.pos + block.size;
        });
      const located = readHere.map((r) => map.locate(r, 0)?.e);
      if (!located.length || located.some((e) => e === undefined)) return null;
      const tops = located.map((e) => doc.resolve(map.blocks[e!].pos).index(0));
      const first = Math.min(...tops);
      if (Math.max(...tops) - first + 1 !== old.length) return null;
      // And every paragraph in those nodes is one of them: one to one.
      let start = 0;
      for (let i = 0; i < first; i++) start += doc.child(i).nodeSize;
      let end = start;
      for (let i = 0; i < old.length; i++) end += doc.child(first + i).nodeSize;
      const paired = new Set(located);
      if (
        map.blocks.some(
          (b, e) =>
            b.pos >= start && b.pos < end && b.text.trim() && !paired.has(e),
        )
      )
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
        ? "It changes Markdown formatting, which is made by reading its paragraph anew: refused when the paragraph holds a comment, the editor shows it differently, or it can't be told apart from another."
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
