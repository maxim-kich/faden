// What of a file's proofreads is kept on the device, so a reload, a change
// of view or a file opened again doesn't lose it: the suggestions still
// waiting for the writer's decision, nothing else. A running proofread is
// never kept, so nothing is ever sent again because of a reload.
//
// Each suggestion is kept with the exact line (or lines) of text it sits
// in, and its offset there. It goes back only where that line is in the
// text now, whole, exactly once: a line that changed in any way, or that
// is there twice, drops the suggestion. Its place is never guessed.
//
// Kept apart from the writing (src/platform/proofreadStore.ts): never in a
// backup, an export or History. The key is never in it.
import { PROOFREAD_KINDS, type ProofreadEdit } from "./proofread";
import type { TextRange } from "./textChanges";

/** The format of every record. A record of any other is discarded. */
export const KEPT_VERSION = 2;
/** Records older than this are discarded when read. */
export const KEPT_DAYS = 30;

/** One waiting suggestion, as kept. */
export type KeptSuggestion = Omit<ProofreadEdit, "from" | "to"> & {
  id: string;
  /** Its proofread, and whether that was of the whole page. */
  jobId: string;
  whole: boolean;
  /** The line it sits in, by its place in the record's `lines`. */
  line: number;
  /** Where it starts in that line. */
  at: number;
};

/** A file's waiting suggestions. */
export type KeptFile = {
  v: typeof KEPT_VERSION;
  docId: string;
  /** When it was written, in milliseconds. */
  savedAt: number;
  lines: string[];
  suggestions: KeptSuggestion[];
};

/** Where records are kept, one per file. Writes are in the order they are
 *  made. */
export type ProofreadStore = {
  put(docId: string, record: KeptFile): Promise<void>;
  remove(docId: string): Promise<void>;
};

/** A suggestion with its place, as the engine holds it. */
type Placed = ProofreadEdit & { id: string; jobId: string; whole: boolean };

/** The lines of `text` that `range` touches, from the start of the first
 *  to the end of the last. */
function linesAround(text: string, range: TextRange): TextRange {
  const from = text.lastIndexOf("\n", range.from - 1) + 1;
  const end = text.indexOf("\n", range.to);
  return { from, to: end === -1 ? text.length : end };
}

/** The record of `suggestions`, whose places are in `text`. */
export function keepOf(
  docId: string,
  text: string,
  suggestions: readonly Placed[],
  savedAt: number,
): KeptFile {
  const lines: string[] = [];
  const kept = suggestions.map(({ from, to: _to, ...s }) => {
    const around = linesAround(text, { from, to: _to });
    const line = text.slice(around.from, around.to);
    let i = lines.indexOf(line);
    if (i === -1) i = lines.push(line) - 1;
    return { ...s, line: i, at: from - around.from };
  });
  return { v: KEPT_VERSION, docId, savedAt, lines, suggestions: kept };
}

/** Where `line` is in `text` as whole lines, when it is there exactly
 *  once; else null. */
function onlyPlace(text: string, line: string): number | null {
  if (!line) return null;
  let found: number | null = null;
  for (let i = text.indexOf(line); i !== -1; i = text.indexOf(line, i + 1)) {
    const end = i + line.length;
    if (
      (i && text[i - 1] !== "\n") ||
      (end < text.length && text[end] !== "\n")
    )
      continue;
    if (found !== null) return null;
    found = i;
  }
  return found;
}

/** The kept suggestions placed in `text`, and how many couldn't be. */
export function placeKept(
  record: Pick<KeptFile, "lines" | "suggestions">,
  text: string,
): { placed: Placed[]; dropped: number } {
  const starts = record.lines.map((line) => onlyPlace(text, line));
  const placed: Placed[] = [];
  for (const { line, at, ...s } of record.suggestions) {
    const start = starts[line];
    const from = start === null ? -1 : start + at;
    const to = from + s.original.length;
    if (from >= 0 && text.slice(from, to) === s.original)
      placed.push({ ...s, from, to });
  }
  return { placed, dropped: record.suggestions.length - placed.length };
}

const isObject = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === "object" && !Array.isArray(x);
const isCount = (x: unknown): x is number =>
  typeof x === "number" && Number.isInteger(x) && x >= 0;

/**
 * A record as read from storage, or null when it can't be used: another
 * format (any before this one too), older than KEPT_DAYS, or anything in
 * it that doesn't hold up. Such a record is discarded, never shown.
 */
export function readKept(raw: unknown, now: number): KeptFile | null {
  if (!isObject(raw) || raw.v !== KEPT_VERSION) return null;
  const { docId, savedAt, lines, suggestions } = raw;
  if (
    typeof docId !== "string" ||
    typeof savedAt !== "number" ||
    !(now - savedAt < KEPT_DAYS * 24 * 60 * 60 * 1000) ||
    !Array.isArray(lines) ||
    !lines.every((l) => typeof l === "string") ||
    !Array.isArray(suggestions) ||
    !suggestions.every(
      (s) =>
        isObject(s) &&
        typeof s.id === "string" &&
        typeof s.jobId === "string" &&
        typeof s.whole === "boolean" &&
        isCount(s.line) &&
        s.line < lines.length &&
        isCount(s.at) &&
        typeof s.original === "string" &&
        s.at + s.original.length <= (lines[s.line] as string).length &&
        typeof s.replacement === "string" &&
        PROOFREAD_KINDS.includes(s.kind as never) &&
        typeof s.reason === "string" &&
        typeof s.syntax === "boolean",
    )
  )
    return null;
  return raw as KeptFile;
}
