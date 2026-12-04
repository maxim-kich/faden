import type { Comment, CommentAnchor } from "./types";
import { uid } from "./id";

/**
 * Comments point at a passage of the document's plain text. The editor keeps
 * the live position with a mark (commentMark.ts); this module is the
 * fallback that finds the passage again from its words and the text around
 * them, after the Markdown changed outside the visual editor (source view,
 * an older version restored, a file read from disk).
 *
 * Nothing here touches the Markdown: comments live with the workspace.
 */

/** Characters of context kept on each side of a passage. */
export const CONTEXT = 40;
/** A comment's note, kept short enough to stay a note. */
export const COMMENT_MAX = 5000;

export function anchorAt(
  text: string,
  from: number,
  to: number,
): CommentAnchor {
  return {
    text: text.slice(from, to),
    prefix: text.slice(Math.max(0, from - CONTEXT), from),
    suffix: text.slice(to, to + CONTEXT),
    offset: from,
  };
}

/** How many characters `a` ends with that `b` also ends with. */
function sharedEnd(a: string, b: string) {
  let n = 0;
  while (
    n < a.length &&
    n < b.length &&
    a[a.length - 1 - n] === b[b.length - 1 - n]
  )
    n++;
  return n;
}
function sharedStart(a: string, b: string) {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

/**
 * Where the anchored passage is in `text` now, or null when it is gone.
 *
 * Every exact occurrence of the passage is scored by how much of the
 * surrounding context still matches and how close it is to where it was;
 * the best one wins. When the passage itself was edited, it is found
 * between its unchanged context instead (`strict` turns this off, for
 * comments whose passage was already deleted once).
 */
export function findAnchor(
  text: string,
  anchor: CommentAnchor,
  strict = false,
): { from: number; to: number } | null {
  const needle = anchor.text;
  if (!needle.trim()) return null;
  let best: { from: number; score: number } | null = null;
  for (
    let at = text.indexOf(needle), seen = 0;
    at !== -1 && seen < 2000;
    at = text.indexOf(needle, at + 1), seen++
  ) {
    const before = text.slice(Math.max(0, at - CONTEXT), at);
    const after = text.slice(at + needle.length, at + needle.length + CONTEXT);
    const context =
      sharedEnd(before, anchor.prefix) + sharedStart(after, anchor.suffix);
    const distance = Math.abs(at - anchor.offset) / Math.max(1, text.length);
    const score = context - distance;
    if (!best || score > best.score) best = { from: at, score };
  }
  if (best) return { from: best.from, to: best.from + needle.length };
  if (strict) return null;
  // The words changed: look for the context on both sides, still close
  // together, and anchor to what lies between.
  const prefix = anchor.prefix.slice(-24);
  const suffix = anchor.suffix.slice(0, 24);
  const limit = needle.length * 2 + 80;
  const starts = prefix.length >= 8 ? occurrences(text, prefix) : [];
  const ends = suffix.length >= 8 ? occurrences(text, suffix) : [];
  for (const at of starts) {
    const from = at + prefix.length;
    const end = ends.find((e) => e > from);
    if (
      end !== undefined &&
      end - from <= limit &&
      text.slice(from, end).trim()
    )
      return { from, to: end };
  }
  // Only one side of the context is left: take the stretch next to it that
  // reads most like the passage, if it reads enough like it.
  let guess: { from: number; to: number; score: number } | null = null;
  const lengths = [0.8, 0.9, 1, 1.1, 1.25].map((f) =>
    Math.max(1, Math.round(needle.length * f)),
  );
  for (const at of starts.slice(0, 50))
    for (const n of lengths) {
      const from = at + prefix.length;
      const score = similarity(text.slice(from, from + n), needle);
      if (!guess || score > guess.score) guess = { from, to: from + n, score };
    }
  for (const end of ends.slice(0, 50))
    for (const n of lengths) {
      const from = Math.max(0, end - n);
      const score = similarity(text.slice(from, end), needle);
      if (!guess || score > guess.score) guess = { from, to: end, score };
    }
  return guess && guess.score >= 0.6
    ? { from: guess.from, to: guess.to }
    : null;
}
function occurrences(text: string, part: string) {
  const found: number[] = [];
  for (
    let at = text.indexOf(part);
    at !== -1 && found.length < 2000;
    at = text.indexOf(part, at + 1)
  )
    found.push(at);
  return found;
}
/** Dice similarity of two strings' letter pairs, 0 to 1. */
function similarity(a: string, b: string) {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const pairs = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const p = a.slice(i, i + 2);
    pairs.set(p, (pairs.get(p) ?? 0) + 1);
  }
  let shared = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const p = b.slice(i, i + 2);
    const n = pairs.get(p);
    if (n) {
      shared++;
      pairs.set(p, n - 1);
    }
  }
  return (2 * shared) / (a.length + b.length - 2);
}

export function newComment(quote: string, anchor: CommentAnchor): Comment {
  const now = new Date().toISOString();
  return {
    id: uid(),
    quote,
    text: "",
    author: "You",
    resolved: false,
    replies: [],
    created: now,
    updated: now,
    anchor,
  };
}

/** Comments in the order their passages appear; detached ones last. */
export function inTextOrder(comments: Comment[]): Comment[] {
  return [...comments].sort((a, b) => {
    const ao = a.orphaned || !a.anchor ? Infinity : a.anchor.offset;
    const bo = b.orphaned || !b.anchor ? Infinity : b.anchor.offset;
    return ao - bo || a.created.localeCompare(b.created);
  });
}

export const openComments = (comments: Comment[]) =>
  comments.filter((c) => !c.resolved);

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function validAnchor(value: unknown): value is CommentAnchor {
  return (
    record(value) &&
    ["text", "prefix", "suffix"].every((k) => typeof value[k] === "string") &&
    Number.isSafeInteger(value.offset) &&
    (value.offset as number) >= 0
  );
}
/** A stored comment, or one from before passages were anchored. */
export function validComment(value: unknown): boolean {
  return (
    record(value) &&
    ["id", "quote", "text"].every((k) => typeof value[k] === "string") &&
    !!value.id &&
    ["You", "AI"].includes(String(value.author)) &&
    typeof value.resolved === "boolean" &&
    Array.isArray(value.replies) &&
    value.replies.every(
      (r) =>
        record(r) &&
        typeof r.author === "string" &&
        typeof r.text === "string" &&
        (r.id === undefined || typeof r.id === "string") &&
        (r.created === undefined || typeof r.created === "string"),
    ) &&
    (value.blockId === undefined || typeof value.blockId === "string") &&
    (value.anchor === undefined || validAnchor(value.anchor)) &&
    (value.orphaned === undefined || typeof value.orphaned === "boolean") &&
    ["created", "updated"].every(
      (k) =>
        value[k] === undefined ||
        (typeof value[k] === "string" &&
          Number.isFinite(Date.parse(value[k] as string))),
    )
  );
}
/** Fills in what older comments lack: a date, an anchor from the quote,
 *  and ids for replies stored before threads were shown. */
export function migrateComment(value: Comment & { blockId?: string }): Comment {
  const { blockId: _blockId, ...c } = value;
  const created = c.created ?? new Date(0).toISOString();
  return {
    ...c,
    created,
    updated: c.updated ?? created,
    anchor: c.anchor ?? { text: c.quote, prefix: "", suffix: "", offset: 0 },
    replies: c.replies.map((r, i) =>
      r.id ? r : { ...r, id: `${c.id}-reply-${i}` },
    ),
  };
}

/**
 * Comments for a file opened again from disk (desktop). Faden doesn't watch
 * files: one changed by another program, or moved or renamed outside Faden,
 * comes in as a new document beside the one already here. When it is the
 * same file (same path, or exactly the text Faden last saved or read
 * there), the new document gets copies of the comments; they find their
 * passages when it opens, and any that can't show as "Text deleted". The
 * original document keeps its own.
 */
export function carriedComments(
  docs: { fileHandle?: string; fileHash?: string; comments: Comment[] }[],
  file: { handle: string; hash: string },
): Comment[] {
  const from =
    docs.find((d) => d.fileHandle === file.handle && d.comments.length) ??
    docs.find((d) => d.fileHash === file.hash && d.comments.length);
  // Ids follow from the file, so building the import twice agrees.
  return (from?.comments ?? []).map(({ orphaned: _orphaned, ...c }) => ({
    ...c,
    id: `${c.id.split(":")[0]}:${file.hash.slice(0, 12)}`,
  }));
}

/** When a note was written, as chat messages show it: the time today,
 *  "Yesterday", then a short date (with the year once it isn't this one). */
export function messageTime(iso: string, now = new Date()): string {
  const date = new Date(iso);
  const day = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(date)) / 86_400_000);
  if (days === 0)
    return date.toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
  if (days === 1) return "Yesterday";
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

/** The same, short enough for the narrow column beside a grouped reply:
 *  the time of day today without AM/PM, otherwise a short date. */
export function shortMessageTime(iso: string, now = new Date()): string {
  const date = new Date(iso);
  const today = date.toDateString() === now.toDateString();
  if (!today)
    return date.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  })
    .formatToParts(date)
    .filter((p) => p.type !== "dayPeriod")
    .map((p) => p.value)
    .join("")
    .trim();
}

/** The full date and time, for a tooltip. */
export function fullMessageTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/**
 * The passage inside its sentence, from the context its anchor keeps: the
 * text before it back to the last sentence end (or line break), and after
 * it up to the next one. Where the kept context ends mid-sentence, it is
 * cut at a word and marked with "…".
 */
export function quoteInSentence(anchor: CommentAnchor): {
  before: string;
  passage: string;
  after: string;
} {
  const { prefix, suffix, text } = anchor;
  let before = prefix;
  const ends = [...prefix.matchAll(/[.!?…]["”’)\]]*\s+|\n/g)];
  const last = ends[ends.length - 1];
  if (last) before = prefix.slice(last.index! + last[0].length);
  else if (prefix.length >= CONTEXT) {
    const space = before.indexOf(" ");
    before = "…" + (space >= 0 ? before.slice(space + 1) : before);
  }
  let after = suffix;
  const end = suffix.match(/[.!?…]["”’)\]]*(?=\s|$)|\n/);
  if (end)
    after = suffix.slice(0, end.index! + (end[0] === "\n" ? 0 : end[0].length));
  else if (suffix.length >= CONTEXT) {
    const space = after.lastIndexOf(" ");
    after = (space > 0 ? after.slice(0, space) : after) + "…";
  }
  return { before, passage: text, after };
}
