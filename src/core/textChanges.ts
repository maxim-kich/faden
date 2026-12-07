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

/**
 * The changes that turn `before` into `after`: sorted, not overlapping,
 * positions in `before`. Where a change could sit in more than one place
 * (typing "s" next to another "s"), it is put where it touches none of
 * `keep` inside, so a word typed beside a stretch doesn't spoil it.
 */
export function changesBetween(
  before: string,
  after: string,
  keep: readonly TextRange[] = [],
): TextChange[] {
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
  if (start === oldTo || start === newTo)
    return [slid(before, after, start, oldTo, newTo, keep)];
  const parts = diffChars(
    before.slice(start, oldTo),
    after.slice(start, newTo),
    {
      maxEditLength: MAX_EDIT,
    },
  );
  if (!parts)
    return [{ from: start, to: oldTo, insert: after.slice(start, newTo) }];
  const changes: TextChange[] = [];
  let at = start;
  for (const part of parts) {
    if (!part.added && !part.removed) {
      at += part.value.length;
      continue;
    }
    const last = changes[changes.length - 1];
    const change =
      last && last.to === at ? last : { from: at, to: at, insert: "" };
    if (change !== last) changes.push(change);
    if (part.removed) {
      change.to += part.value.length;
      at += part.value.length;
    } else change.insert += part.value;
  }
  return changes;
}

/** A pure insertion or deletion at `start`, slid along a run of repeated
 *  text to a place that spoils none of `keep`. */
function slid(
  before: string,
  after: string,
  start: number,
  oldTo: number,
  newTo: number,
  keep: readonly TextRange[],
): TextChange {
  const removed = oldTo - start;
  const length = Math.max(removed, newTo - start);
  const at = (k: number): TextChange =>
    removed
      ? { from: k, to: k + removed, insert: "" }
      : { from: k, to: k, insert: after.slice(k, k + length) };
  const spoils = (c: TextChange) => keep.some((r) => touches(c, r));
  const first = at(start);
  if (!keep.length || !spoils(first)) return first;
  // The same change fits anywhere from `lowest` to `start`: the text it
  // adds or removes repeats what lies before it.
  const longer = removed ? before : after;
  let lowest = start;
  while (lowest > 0 && longer[lowest - 1] === longer[lowest - 1 + length])
    lowest--;
  const places = [
    lowest,
    ...keep.flatMap((r) => [r.from, r.to, r.from - length, r.to - length]),
  ].filter((k) => k >= lowest && k <= start);
  for (const k of places) {
    const change = at(k);
    if (!spoils(change)) return change;
  }
  return first;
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
