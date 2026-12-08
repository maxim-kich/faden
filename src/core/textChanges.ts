// Changes to a text, and how places in it follow them. Proofreading keeps
// running jobs and waiting suggestions on stretches of a document's Markdown
// while the writer goes on writing: each new version of the Markdown is
// compared with the one before, and every stretch is carried across the
// change. Works the same for the visual editor, the source view and a
// document changed while closed (Replace in all files), because all of them
// end in a new Markdown string.
import { diffChars } from "diff";

/** Replace `from`–`to` of the old text with `insert`. */
export type TextChange = { from: number; to: number; insert: string };
/** A stretch of a text, `from` inclusive, `to` exclusive. */
export type TextRange = { from: number; to: number };

/** Edits this far apart or more are compared as one change, which costs
 *  little to compute and only makes more stretches go stale. */
const MAX_EDIT = 2000;
/** Changes with fewer unchanged characters than this between them are
 *  taken as one. */
const JOIN_GAP = 40;

/**
 * The changes that turn `before` into `after`: sorted, not overlapping,
 * positions in `before`. Where a change could sit in more than one place
 * (an "s" typed next to another "s" could be either), it covers every
 * place it could be, so whatever it might have touched counts as touched.
 */
export function changesBetween(before: string, after: string): TextChange[] {
  if (before === after) return [];
  const most = Math.min(before.length, after.length);
  let start = 0;
  while (start < most && before[start] === after[start]) start++;
  let end = 0;
  while (
    end < most - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end++;
  const oldTo = before.length - end;
  const newTo = after.length - end;
  // Each change with its place in both texts.
  let spans: Span[] = [];
  const parts =
    start < oldTo && start < newTo
      ? diffChars(before.slice(start, oldTo), after.slice(start, newTo), {
          maxEditLength: MAX_EDIT,
        })
      : null;
  if (!parts) spans = [{ from: start, to: oldTo, newFrom: start, newTo }];
  else {
    let at = start;
    let atNew = start;
    for (const part of parts) {
      const n = part.value.length;
      if (!part.added && !part.removed) {
        at += n;
        atNew += n;
        continue;
      }
      // Changes with little unchanged text between them are one: "b " →
      // "c c" is one edit, not "b" → "c" with the space kept and a "c"
      // typed after it. Only far-apart changes (Replace in all files)
      // stay apart.
      const last = spans[spans.length - 1];
      if (last && at - last.to < JOIN_GAP) {
        last.to = at;
        last.newTo = atNew;
      }
      const span =
        last && last.to === at && last.newTo === atNew
          ? last
          : { from: at, to: at, newFrom: atNew, newTo: atNew };
      if (span !== last) spans.push(span);
      if (part.removed) {
        span.to += n;
        at += n;
      } else {
        span.newTo += n;
        atNew += n;
      }
    }
  }
  // Widen each pure insertion or deletion over the run it could slide
  // along, then join any that now meet.
  const joined: Span[] = [];
  for (const span of spans.map((x) => widened(before, after, x))) {
    const last = joined[joined.length - 1];
    if (last && span.from <= last.to) {
      last.to = Math.max(last.to, span.to);
      last.newTo = Math.max(last.newTo, span.newTo);
    } else joined.push({ ...span });
  }
  return joined.map((x) => ({
    from: x.from,
    to: x.to,
    insert: after.slice(x.newFrom, x.newTo),
  }));
}

type Span = { from: number; to: number; newFrom: number; newTo: number };

/** A pure insertion or deletion stretched over every place it could sit:
 *  where the text it adds or removes repeats what is beside it. */
function widened(before: string, after: string, x: Span): Span {
  const inserted = x.newTo - x.newFrom;
  const removed = x.to - x.from;
  if (inserted && removed) return x;
  const text = removed ? before : after;
  const lo = removed ? x.from : x.newFrom;
  const hi = removed ? x.to : x.newTo;
  let left = 0;
  while (lo - left > 0 && text[lo - left - 1] === text[hi - left - 1]) left++;
  let right = 0;
  while (hi + right < text.length && text[hi + right] === text[lo + right])
    right++;
  return {
    from: x.from - left,
    to: x.to + right,
    newFrom: x.newFrom - left,
    newTo: x.newTo + right,
  };
}

/** The text with `changes` (sorted, positions in `text`) made. */
export function applyChanges(text: string, changes: readonly TextChange[]) {
  let result = "";
  let at = 0;
  for (const c of changes) {
    result += text.slice(at, c.from) + c.insert;
    at = c.to;
  }
  return result + text.slice(at);
}

/**
 * Where `pos` is after `changes`. A position inside replaced text goes to
 * the change's start (`side` -1) or end (`side` 1); at an insertion it
 * stays before the inserted text (-1) or moves past it (1).
 */
export function mapPos(
  changes: readonly TextChange[],
  pos: number,
  side: -1 | 1,
): number {
  let shift = 0;
  for (const c of changes) {
    const growth = c.insert.length - (c.to - c.from);
    // Wholly before `pos`, or a replacement that ends at it.
    if (c.to < pos || (c.to === pos && c.from < pos)) {
      shift += growth;
      continue;
    }
    if (c.from > pos) break;
    if (c.from === pos && c.to === pos) {
      // An insertion at `pos`.
      if (side < 0) break;
      shift += growth;
      continue;
    }
    // A replacement that starts at `pos` leaves it before the change.
    if (c.from === pos) break;
    // Inside replaced text.
    return c.from + shift + (side < 0 ? 0 : c.insert.length);
  }
  return pos + shift;
}

/**
 * A stretch of text that grows with edits inside it and shrinks with
 * deletions, such as the text a proofread covers. Typing just before or
 * just after it stays outside. Null once all of it is deleted.
 */
export function mapGrowing(
  changes: readonly TextChange[],
  range: TextRange,
): TextRange | null {
  const from = mapPos(changes, range.from, 1);
  const to = Math.max(from, mapPos(changes, range.to, -1));
  return to > from ? { from, to } : null;
}

/** Whether a change reaches into `range`: replaces any of it, or inserts
 *  inside it. Text typed right before or after it doesn't. */
function touches(c: TextChange, range: TextRange) {
  return c.from === c.to
    ? c.from > range.from && c.from < range.to
    : c.from < range.to && c.to > range.from;
}

/**
 * A stretch of text that must stay exactly as it is, such as a
 * suggestion's original words, or null once a change touches it. Changes
 * beside it only move it.
 */
export function mapExact(
  changes: readonly TextChange[],
  range: TextRange,
): TextRange | null {
  if (changes.some((c) => touches(c, range))) return null;
  return {
    from: mapPos(changes, range.from, 1),
    to: mapPos(changes, range.to, -1),
  };
}

/** Whether two stretches share any text. Touching ones don't. */
export const overlaps = (a: TextRange, b: TextRange) =>
  a.from < b.to && b.from < a.to;
