// What of a proofread is kept on the device, so a reload or a closed tab
// doesn't lose it: a running proofread's answered pieces, waiting
// suggestions, and the closing items the writer hasn't dismissed. Each
// record keeps the document's Markdown its positions are in; when it is
// read back, the engine carries it over every change between that text and
// the document's now with the same checks as for the writer's own edits,
// so a suggestion whose words changed meanwhile is never shown or made.
//
// Kept apart from the writing (src/platform/proofreadStore.ts): never in a
// backup, an export or History. The key is never in it.
import { PROOFREAD_KINDS, type ProofreadEdit } from "./proofread";
import type { TextRange } from "./textChanges";

/** The format of every record. A record of any other is discarded. */
export const KEPT_VERSION = 1;
/** Records older than this are discarded when read. */
export const KEPT_DAYS = 30;
/** How often a running proofread may go on after a reload. */
export const MOST_RESUMES = 3;

/** Where records are kept. Writes are in the order they are made. */
export type ProofreadStore = {
  put(id: string, record: KeptRecord): Promise<void>;
  remove(id: string): Promise<void>;
};

/** A part of a proofread whose request failed, as kept. */
export type KeptFailure = TextRange & { kind: string; message: string };

type Base = {
  v: typeof KEPT_VERSION;
  id: string;
  docId: string;
  /** When it was written, in milliseconds. */
  savedAt: number;
  /** The document's Markdown that every position in it is in. */
  markdown: string;
  whole: boolean;
  range: TextRange;
};

/** Which text a proofread followed: the visual editor's writing of the
 *  file, or the stored text (the source view, or the file closed). The
 *  two differ for a file from elsewhere not yet rewritten; a record is
 *  never carried from one to the other. */
export type KeptForm = "editor" | "stored";

/** A proofread whose suggestions wait for the writer. */
export type KeptReady = Base & {
  kind: "ready";
  form: KeptForm;
  suggestions: (ProofreadEdit & { id: string })[];
  count: number;
  stale: number;
  failed: { parts: number; message: string } | null;
  /** The screen's own (the review's tally so far). */
  extra: unknown;
};

/** A proofread still running: `markdown` is the text it asks about. */
export type KeptRunning = Base & {
  kind: "running";
  form: KeptForm;
  /** The most requests it may make, as allowed when it started (6 a
   *  piece in a record kept before pieces were read twice, which has
   *  none). */
  most: number;
  pieces: number;
  /** The pieces done, answered or failed, by their place in the list. */
  done: number[];
  /** What the pieces done found, in `markdown`. */
  edits: ProofreadEdit[];
  failures: KeptFailure[];
  answered: number;
  /** Requests made, counted before each is sent. */
  requests: number;
  resumes: number;
  /** The provider it asks, by its id in Settings → AI (AiProvider.id); not
   *  in records from before there were several. */
  provider?: string;
  /** Where that provider's requests went: its address and model. It goes
   *  on only while they are what they were. */
  providerTarget?: string;
};

/** A closing item beside the text (the screen's). Only its place is
 *  kept, not the text: `length` is the document's length then. Where the
 *  length is the same after a reload, the item is put back at its place;
 *  otherwise it is shown for the whole file. */
export type KeptNotice = Omit<Base, "markdown"> & {
  kind: "notice";
  length: number;
  notice: unknown;
};

export type KeptRecord = KeptReady | KeptRunning | KeptNotice;

/** Where a text ends before the line breaks and spaces at its very end,
 *  which one form of a file writes and the other doesn't. */
export const keptTextEnd = (text: string) =>
  text.replace(/[ \t\r\n]+$/, "").length;

/** Whether a kept record's text is the text now: the same up to the line
 *  breaks and spaces at the very end, so every place before those is
 *  where it was. The same test as for a change of view
 *  (proofreadScreen.tsx, sameText). */
export const sameKeptText = (kept: string, now: string) =>
  kept === now ||
  (keptTextEnd(kept) === keptTextEnd(now) &&
    kept.startsWith(now.slice(0, keptTextEnd(now))));

const isObject = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === "object" && !Array.isArray(x);
const isCount = (x: unknown): x is number =>
  typeof x === "number" && Number.isInteger(x) && x >= 0;
const isRange = (
  x: unknown,
  length: number,
): x is TextRange & Record<string, unknown> =>
  isObject(x) &&
  isCount(x.from) &&
  isCount(x.to) &&
  x.from <= x.to &&
  x.to <= length;
const isEdit = (
  x: unknown,
  text: string,
): x is ProofreadEdit & Record<string, unknown> =>
  isRange(x, text.length) &&
  typeof x.original === "string" &&
  text.slice(x.from, x.to) === x.original &&
  typeof x.replacement === "string" &&
  PROOFREAD_KINDS.includes(x.kind as never) &&
  typeof x.reason === "string" &&
  typeof x.syntax === "boolean";

/**
 * A record as read from storage, or null when it can't be used: another
 * format, older than KEPT_DAYS, or anything in it that doesn't hold up (an
 * edit whose words aren't at its place in its own text, say). Such a
 * record is discarded, never shown.
 */
export function readKept(raw: unknown, now: number): KeptRecord | null {
  // The format before records said their form was never released.
  if (!isObject(raw) || raw.v !== KEPT_VERSION || "writtenFrom" in raw)
    return null;
  const { id, docId, savedAt, markdown, whole, range } = raw;
  if (
    typeof id !== "string" ||
    typeof docId !== "string" ||
    typeof savedAt !== "number" ||
    !(now - savedAt < KEPT_DAYS * 24 * 60 * 60 * 1000) ||
    typeof whole !== "boolean"
  )
    return null;
  if (raw.kind === "notice")
    return isCount(raw.length) && isRange(range, raw.length)
      ? (raw as KeptNotice)
      : null;
  if (
    typeof markdown !== "string" ||
    !isRange(range, markdown.length) ||
    (raw.form !== "editor" && raw.form !== "stored")
  )
    return null;
  if (raw.kind === "ready") {
    const { suggestions, count, stale, failed } = raw;
    if (
      !Array.isArray(suggestions) ||
      !suggestions.every(
        (s) => isEdit(s, markdown) && typeof s.id === "string",
      ) ||
      !isCount(count) ||
      !isCount(stale) ||
      !(
        failed === null ||
        (isObject(failed) &&
          isCount(failed.parts) &&
          typeof failed.message === "string")
      )
    )
      return null;
    return raw as KeptReady;
  }
  if (raw.kind === "running") {
    const { pieces, done, edits, failures, answered, requests, resumes } = raw;
    // Kept before a piece was read twice, it was allowed 6 requests a
    // piece: never more after a reload.
    if (raw.most === undefined && isCount(pieces)) raw.most = pieces * 6;
    if (
      !isCount(raw.most) ||
      !isCount(pieces) ||
      !Array.isArray(done) ||
      !done.every((i) => isCount(i) && i < pieces) ||
      !Array.isArray(edits) ||
      !edits.every((e) => isEdit(e, markdown)) ||
      !Array.isArray(failures) ||
      !failures.every(
        (f) =>
          isRange(f, markdown.length) &&
          typeof f.kind === "string" &&
          typeof f.message === "string",
      ) ||
      !isCount(answered) ||
      !isCount(requests) ||
      !isCount(resumes) ||
      !(raw.provider === undefined || typeof raw.provider === "string") ||
      !(
        raw.providerTarget === undefined ||
        typeof raw.providerTarget === "string"
      )
    )
      return null;
    return raw as KeptRunning;
  }
  return null;
}
