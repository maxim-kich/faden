/**
 * Version history for a document: when to record a version, which versions
 * to keep, how to group them for the history panel, and how a restore works.
 *
 * A version is a snapshot of text the document *used to* have (or, for a
 * named version, the text it had when the writer saved it). The live text is
 * always "Current version" and is never stored here.
 */
import { diffLines, diffWordsWithSpace } from "diff";
import { uid } from "./id";
import type { Revision } from "./types";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
/** Typing records at most one automatic version per this interval. */
export const AUTOSAVE_INTERVAL = 30_000;
/** Unnamed versions older than this are removed, unless the writer chose
 *  another period (Settings → Storage and backup → Keep automatic versions). */
export const RETENTION_DAYS = 30;
/** The periods the writer can choose, in days. */
export const KEEP_VERSIONS_DAYS = [7, 30, 90, 365] as const;
/** A period the writer can choose, or null. */
export function validKeepDays(value: unknown): number | null {
  return (KEEP_VERSIONS_DAYS as readonly unknown[]).includes(value)
    ? (value as number)
    : null;
}
let keepDays: number = RETENTION_DAYS;
/**
 * The period automatic pruning follows from now on: the open workspace's
 * setting, set by the app before it handles the next edit. Missing or
 * unknown values mean {@link RETENTION_DAYS}.
 */
export function setVersionRetention(days: unknown) {
  keepDays = validKeepDays(days) ?? RETENTION_DAYS;
}
export const versionRetention = () => keepDays;
let spared: ReadonlySet<string> | null = new Set();
/**
 * The ids of versions that stay whole though they have no name: the writer
 * cleared it a while ago (`sparedVersions`, sync/progress.ts). To be set
 * before the next edit is handled, like the period. None without sync; "all"
 * until they are known.
 */
export function setSparedVersions(ids: Iterable<string> | "all") {
  spared = ids === "all" ? null : new Set(ids);
}
/** Whether a version is never thinned out nor dropped for lack of room. */
const staysWhole = (r: Revision) => !!r.name || !spared || spared.has(r.id);

/** Reserved for the text a file had when Faden first opened it. */
export const ORIGINAL_ID = "original";

const time = (r: Pick<Revision, "at">) => Date.parse(r.at);
/**
 * When the snapshot was taken. Retention and autosave cadence count from
 * here, not from `at` (when its text was last edited), so text that sat
 * untouched for months is not pruned the moment it becomes a version.
 */
const captured = (r: Revision) => Date.parse(r.captured ?? r.at);
const byTime = (a: Revision, b: Revision) => time(a) - time(b);

/**
 * Tiered retention, applied whenever a version is recorded:
 * - every version from the last hour,
 * - the newest version of each clock hour for the last day,
 * - the newest version of each (UTC) day for the last `days` days (30
 *   unless the writer chose another period),
 * - named versions forever, and spared ones for as long as they are.
 * Versions dated in the future (a clock moved back) count as recent.
 * The result is sorted oldest first, like the stored list.
 */
export function pruneRevisions(
  revisions: readonly Revision[],
  now = Date.now(),
  days = keepDays,
): Revision[] {
  const kept = new Set<Revision>();
  const newestInBucket = new Map<string, Revision>();
  for (const revision of revisions) {
    const at = captured(revision);
    const age = now - at;
    if (staysWhole(revision) || age < HOUR) {
      kept.add(revision);
      continue;
    }
    let bucket: string;
    if (age < DAY) bucket = `h${Math.floor(at / HOUR)}`;
    else if (age < days * DAY) bucket = `d${Math.floor(at / DAY)}`;
    else continue;
    const previous = newestInBucket.get(bucket);
    if (!previous || at >= captured(previous))
      newestInBucket.set(bucket, revision);
  }
  for (const revision of newestInBucket.values()) kept.add(revision);
  return revisions.filter((r) => kept.has(r)).sort(byTime);
}

/**
 * Appends a snapshot. An automatic snapshot is skipped when the newest
 * version already has that text and stays; a named one then names that
 * version if it has no name yet, and otherwise becomes a version of its own.
 */
export function recordRevision(
  revisions: readonly Revision[] | undefined,
  snapshot: {
    markdown: string;
    at: string;
    name?: string;
    description?: string;
  },
  now = Date.now(),
): Revision[] {
  const list = [...(revisions || [])].sort(byTime);
  const latest = list.at(-1);
  if (
    latest?.markdown === snapshot.markdown &&
    (snapshot.name ? !latest.name : pruneRevisions(list, now).includes(latest))
  ) {
    if (snapshot.name)
      list[list.length - 1] = {
        ...latest,
        name: snapshot.name,
        ...(snapshot.description ? { description: snapshot.description } : {}),
      };
    return pruneRevisions(list, now);
  }
  list.push({
    id: uid(),
    markdown: snapshot.markdown,
    at: snapshot.at,
    captured: new Date(now).toISOString(),
    ...(snapshot.name ? { name: snapshot.name } : {}),
    ...(snapshot.description ? { description: snapshot.description } : {}),
  });
  return pruneRevisions(list, now);
}

/**
 * While typing, the text before an edit becomes a version when the last
 * version was taken more than {@link AUTOSAVE_INTERVAL} ago (or the clock
 * moved back since). Returns the same array when nothing is recorded.
 */
export function autosaveRevisions(
  old: { markdown: string; updated: string; revisions?: Revision[] },
  markdown: string,
  now = Date.now(),
): Revision[] | undefined {
  // Blank text (a new file) is not worth a version, and neither is each
  // stage of a first draft being typed: until a file has a version, adding
  // to text that was just edited records nothing. Changing existing text,
  // or adding to text left alone for a while, records the text before it.
  if (
    markdown === old.markdown ||
    !old.markdown.trim() ||
    (!old.revisions?.length &&
      markdown.startsWith(old.markdown) &&
      now - Date.parse(old.updated) <= AUTOSAVE_INTERVAL)
  )
    return old.revisions;
  // Versions dated after now (the clock moved back) don't set the pace;
  // once one is taken at the current time, the interval applies again.
  const taken = (old.revisions || []).map(captured).filter((t) => t <= now);
  if (taken.length && now - Math.max(...taken) <= AUTOSAVE_INTERVAL)
    return old.revisions;
  return recordRevision(
    old.revisions,
    { markdown: old.markdown, at: old.updated },
    now,
  );
}

/** "Save version…": the current text, named, kept forever. */
export function saveNamedVersion(
  doc: { markdown: string; revisions?: Revision[] },
  name: string,
  description = "",
  now = Date.now(),
): Revision[] {
  return recordRevision(
    doc.revisions,
    {
      markdown: doc.markdown,
      at: new Date(now).toISOString(),
      name: name.trim() || "Untitled version",
      description: description.trim(),
    },
    now,
  );
}

/** Renames a version; an empty name removes it (the version becomes automatic). */
export function renameVersion(
  revisions: readonly Revision[],
  id: string,
  name: string,
  description = "",
  now = Date.now(),
): Revision[] {
  const updated = revisions.map((r) => {
    if (r.id !== id) return r;
    const { name: _name, description: _description, ...rest } = r;
    return name.trim()
      ? {
          ...rest,
          name: name.trim(),
          ...(description.trim() ? { description: description.trim() } : {}),
        }
      : rest;
  });
  return pruneRevisions(updated, now);
}

/**
 * Restoring replaces the text and first saves the current text as a named
 * version, so the restore itself can always be undone from history. Text
 * that a named version already holds needs no second copy.
 */
export function restoreVersion(
  doc: { markdown: string; revisions?: Revision[] },
  markdown: string,
  label: string,
  now = Date.now(),
): {
  markdown: string;
  revisions: Revision[];
  updated: string;
  /** The name of the version that now holds the replaced text. */
  savedAs: string | null;
} {
  const at = new Date(now).toISOString();
  const revisions = [...(doc.revisions || [])];
  if (doc.markdown === markdown)
    return { markdown, revisions, updated: at, savedAs: null };
  const named = revisions
    .filter((r) => r.name && r.markdown === doc.markdown)
    .at(-1);
  if (named) return { markdown, revisions, updated: at, savedAs: named.name! };
  return {
    markdown,
    updated: at,
    savedAs: "Before restore",
    revisions: recordRevision(
      revisions,
      {
        markdown: doc.markdown,
        at,
        name: "Before restore",
        description: `Text before restoring ${label}.`,
      },
      now,
    ),
  };
}

/**
 * The history a fork starts with: every version up to the one forked from.
 * The forked version keeps its place only when it has a name; otherwise
 * its text is simply the fork's current text. Later versions stay with the
 * original file. Forking the original text (no stored version) starts fresh.
 */
export function forkHistory(
  revisions: readonly Revision[] | undefined,
  from: { id: string; at?: string },
): Revision[] {
  const stored = revisions?.find((r) => r.id === from.id);
  if (!stored) return [];
  const until = time(stored);
  return (revisions || [])
    .filter((r) => time(r) <= until && (r !== stored || !!r.name))
    .map((r) => ({ ...r, id: uid() }))
    .sort(byTime);
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
/** Accepts versions saved by any Faden release, including `{ markdown, at }`. */
export function validRevisions(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (r) =>
        record(r) &&
        typeof r.markdown === "string" &&
        typeof r.at === "string" &&
        Number.isFinite(Date.parse(r.at)) &&
        ["id", "name", "description", "captured"].every(
          (key) => r[key] === undefined || typeof r[key] === "string",
        ) &&
        (r.captured === undefined ||
          Number.isFinite(Date.parse(String(r.captured)))),
    )
  );
}
/** Older workspaces stored versions without ids; give each a stable one. */
export function migrateRevisions(revisions: Revision[]): Revision[] {
  const seen = new Set<string>([ORIGINAL_ID]);
  return revisions
    .map((r) => {
      const id = r.id && !seen.has(r.id) ? r.id : uid();
      seen.add(id);
      return id === r.id ? r : { ...r, id };
    })
    .sort(byTime);
}

export type HistoryItem =
  | { kind: "named"; revision: Revision }
  | { kind: "auto"; revisions: Revision[] };
/**
 * Newest first. Named versions stand alone; each run of automatic versions
 * between them becomes one group, which the panel collapses when it has
 * more than one version.
 */
export function groupVersions(revisions: readonly Revision[]): HistoryItem[] {
  const items: HistoryItem[] = [];
  for (const revision of [...revisions].sort(byTime).reverse()) {
    const last = items.at(-1);
    if (revision.name) items.push({ kind: "named", revision });
    else if (last?.kind === "auto") last.revisions.push(revision);
    else items.push({ kind: "auto", revisions: [revision] });
  }
  return items;
}

export type ChangePart = { value: string; added?: boolean; removed?: boolean };
/**
 * Changes from `older` to `newer`: word by word when that is quick, else
 * by changed lines, else (very different long texts) the whole old text
 * against the whole new one. Each attempt is time-limited so the preview
 * never stalls the editor.
 */
export function compareText(
  older: string,
  newer: string,
  timeout = 400,
): { parts: ChangePart[]; detail: "words" | "lines" | "whole" } {
  const tidy = (changes: ChangePart[]) =>
    changes
      .filter((c) => c.value)
      .map((c) => ({
        value: c.value,
        ...(c.added ? { added: true } : {}),
        ...(c.removed ? { removed: true } : {}),
      }));
  const words =
    older.length + newer.length < 400_000
      ? diffWordsWithSpace(older, newer, { timeout })
      : undefined;
  if (words) return { parts: tidy(words), detail: "words" };
  const lines = diffLines(older, newer, { timeout });
  if (lines) return { parts: tidy(lines), detail: "lines" };
  return {
    parts: tidy([
      { value: older, removed: true },
      { value: newer, added: true },
    ]),
    detail: "whole",
  };
}
/** Words added and removed between two texts, for a short summary. */
export function changeCounts(parts: ChangePart[]) {
  const count = (text: string) => text.match(/\S+/g)?.length || 0;
  return {
    added: parts.reduce((n, p) => n + (p.added ? count(p.value) : 0), 0),
    removed: parts.reduce((n, p) => n + (p.removed ? count(p.value) : 0), 0),
  };
}

/** "Today, 14:32", "Yesterday, 09:05" or "12 Nov 2026, 18:40". */
export function versionDate(at: string, now = new Date()): string {
  const date = new Date(at);
  const clock = date.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
  const startOfDay = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOfDay(now) - startOfDay(date)) / DAY);
  if (days === 0) return `Today, ${clock}`;
  if (days === 1) return `Yesterday, ${clock}`;
  return `${date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  })}, ${clock}`;
}
/** A file-name-safe stamp such as "2026-11-19 14.32". */
export function fileStamp(at: string): string {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}`;
}

/**
 * Each document's versions are stored on their own (see historyStorage.ts),
 * so they no longer weigh on every save. Retention bounds how many there
 * are, but not their size: a very long document keeps up to ~170 copies
 * of itself. As a safety net, after a version is added, automatic versions
 * are dropped, oldest first, until that document's history fits in this
 * many bytes; the desktop app refuses a history over 64 MB. Named versions
 * are never dropped.
 */
export const HISTORY_TARGET = 40_000_000;
const sizes = new WeakMap<object, number>();
/** Bytes of a string in UTF-8. */
function utf8Size(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c < 0xdc00) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}
/** Bytes a value takes in the saved (JSON, UTF-8) workspace. */
export function storedSize(value: unknown): number {
  return utf8Size(JSON.stringify(value) ?? "");
}
function revisionSize(r: Revision) {
  let size = sizes.get(r);
  if (size === undefined) sizes.set(r, (size = storedSize(r) + 1));
  return size;
}
/** A document's versions within `target` bytes, or the same list when they fit. */
export function limitRevisions(
  revisions: Revision[],
  target = HISTORY_TARGET,
): Revision[] {
  let total = revisions.reduce((n, r) => n + revisionSize(r), 0);
  if (total <= target) return revisions;
  const dropped = new Set<Revision>();
  for (const r of revisions
    .filter((r) => !staysWhole(r))
    .sort((a, b) => captured(a) - captured(b))) {
    if (total <= target) break;
    dropped.add(r);
    total -= revisionSize(r);
  }
  return revisions.filter((r) => !dropped.has(r));
}
/** Applies {@link limitRevisions} to every document; unchanged ones stay as they are. */
export function limitHistory<W extends { docs: { revisions?: Revision[] }[] }>(
  workspace: W,
  target = HISTORY_TARGET,
): W {
  let changed = false;
  const docs = workspace.docs.map((d) => {
    if (!d.revisions) return d;
    const revisions = limitRevisions(d.revisions, target);
    if (revisions === d.revisions) return d;
    changed = true;
    return { ...d, revisions };
  });
  return changed ? { ...workspace, docs } : workspace;
}

/**
 * "Remove automatic versions older than…": drops unnamed versions taken
 * `days` days ago or earlier. Named versions stay, and so does the file's
 * newest version, whatever its age. Returns the same list when nothing
 * goes.
 */
export function removeOlderVersions(
  revisions: Revision[],
  days: number,
  now = Date.now(),
): Revision[] {
  const newest = [...revisions].sort(byTime).at(-1);
  const cutoff = now - days * DAY;
  const kept = revisions.filter(
    (r) => r.name || r === newest || captured(r) > cutoff,
  );
  return kept.length === revisions.length ? revisions : kept;
}
/** Bytes a document's versions take when saved. */
export function historySize(revisions: readonly Revision[] | undefined) {
  return (revisions || []).reduce((n, r) => n + revisionSize(r), 0);
}
export type Cleanup<W> = {
  workspace: W;
  /** Versions removed, and the bytes that frees. */
  removed: number;
  freed: number;
};
/**
 * {@link removeOlderVersions} for one document (`docId`) or all of them.
 * Pure: the result says what would go, so the same call previews a cleanup
 * and does it. Unchanged documents stay as they are.
 */
export function cleanUpHistory<
  W extends { docs: { id: string; revisions?: Revision[] }[] },
>(workspace: W, days: number, docId?: string, now = Date.now()): Cleanup<W> {
  let removed = 0;
  let freed = 0;
  const docs = workspace.docs.map((d) => {
    if (!d.revisions || (docId !== undefined && d.id !== docId)) return d;
    const revisions = removeOlderVersions(d.revisions, days, now);
    if (revisions === d.revisions) return d;
    removed += d.revisions.length - revisions.length;
    freed += historySize(d.revisions) - historySize(revisions);
    return { ...d, revisions };
  });
  return removed
    ? { workspace: { ...workspace, docs }, removed, freed }
    : { workspace, removed, freed };
}
