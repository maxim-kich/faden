/**
 * Writing goals: a daily word goal, a word target per document, the
 * words written today and this session, and a streak of days the goal was
 * met. Kept in the workspace (`workspace.goals`), so it is saved where the
 * workspace is (IndexedDB in the browser, the app data folder on desktop)
 * and travels in backups. It is never written into the Markdown files.
 *
 * How words written are counted:
 * - Only edits to the open document count, as the change in its word count
 *   after each edit. Deleting words counts against the day, so the number is
 *   net words added.
 * - A single change of more than `BULK_LIMIT` words either way (a paste, a
 *   cut of a long passage, undoing either) moves text rather than writes it,
 *   and isn't counted.
 * - Documents that are new (created, imported, duplicated) start from the
 *   words they come with. Removing a document takes nothing away.
 * - Restoring a version, a backup or the writing a restore replaced isn't
 *   counted (see `skipCounting` and `restoredGoals`).
 * - Words count toward the local day they were written on, so a new day
 *   starts at zero at local midnight.
 */
import { countWords } from "./wordCount";
import type { Workspace, WritingDoc } from "./types";

export type GoalTarget = {
  /** A document id, or a folder path ("" is not a folder). */
  scope: "doc" | "folder";
  id: string;
  words: number;
  /** Local date, YYYY-MM-DD. */
  deadline?: string;
};
export type GoalDay = {
  words: number;
  /** The daily goal that applied that day, if there was one. */
  goal?: number;
};
export type WritingGoals = {
  daily?: number;
  targets?: GoalTarget[];
  /** Words written per local day, YYYY-MM-DD. */
  days?: Record<string, GoalDay>;
  /** Words written since the app was opened; see `SESSION_ID`. */
  session?: { id: string; words: number };
};

export const BULK_LIMIT = 50;
export const KEEP_DAYS = 400;
export const READING_WPM = 230;
const MAX_WORDS = 100_000_000;
/** Only against damaged data. More than a writer has: what is over it is lost,
 *  and an account has the targets of all devices. */
const MAX_TARGETS = 10_000;

/** One per app launch: a saved session from an earlier launch reads as 0. */
export const SESSION_ID = Math.random().toString(36).slice(2, 10);

const DATE = /^\d{4}-\d{2}-\d{2}$/;
export function dayKey(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
/** The local day `offset` days from `key` (noon avoids DST edges). */
export function addDays(key: string, offset: number): string {
  const [y, m, d] = key.split("-").map(Number);
  return dayKey(new Date(y, m - 1, d + offset, 12));
}
/** Whole days from `from` to `to`, both YYYY-MM-DD. */
export function daysBetween(from: string, to: string): number {
  const at = (key: string) => {
    const [y, m, d] = key.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((at(to) - at(from)) / 86_400_000);
}

// Word counts per document, so a change recounts only that document.
const counts = new Map<string, { markdown: string; words: number }>();
export function docWords(doc: Pick<WritingDoc, "id" | "markdown">): number {
  const cached = counts.get(doc.id);
  if (cached?.markdown === doc.markdown) return cached.words;
  const words = countWords(doc.markdown);
  counts.set(doc.id, { markdown: doc.markdown, words });
  return words;
}

// Text that arrives by restoring rather than writing. Kept small and never
// consumed, so React calling a state update twice sees the same answer.
const restoredText = new Set<string>();
const restoredDocs = new WeakSet<object>();
/** The next change to a document that leaves it with `markdown` isn't counted. */
export function skipCounting(markdown: string) {
  restoredText.add(markdown);
  if (restoredText.size > 20)
    restoredText.delete(restoredText.values().next().value!);
}

const int = (v: unknown, min: number, max: number) =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max
    ? v
    : undefined;
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** Forgiving, like appearance: damaged goals never block opening writing. */
export function sanitizeGoals(value: unknown): WritingGoals | undefined {
  if (!record(value)) return undefined;
  const goals: WritingGoals = {};
  const daily = int(value.daily, 1, 1_000_000);
  if (daily) goals.daily = daily;
  if (Array.isArray(value.targets)) {
    const targets = value.targets
      .filter(
        (t): t is GoalTarget =>
          record(t) &&
          (t.scope === "doc" || t.scope === "folder") &&
          typeof t.id === "string" &&
          !!t.id &&
          !!int(t.words, 1, MAX_WORDS) &&
          (t.deadline === undefined ||
            (typeof t.deadline === "string" && DATE.test(t.deadline))),
      )
      .slice(0, MAX_TARGETS)
      .map(({ scope, id, words, deadline }) => ({
        scope,
        id,
        words,
        ...(deadline ? { deadline } : {}),
      }));
    if (targets.length) goals.targets = targets;
  }
  if (record(value.days)) {
    const days: Record<string, GoalDay> = {};
    for (const key of Object.keys(value.days)
      .filter((k) => DATE.test(k))
      .sort()
      .slice(-KEEP_DAYS)) {
      const day = value.days[key];
      if (!record(day)) continue;
      const words = int(day.words, -MAX_WORDS, MAX_WORDS);
      if (words === undefined) continue;
      const goal = int(day.goal, 1, 1_000_000);
      days[key] = goal ? { words, goal } : { words };
    }
    goals.days = days;
  }
  if (
    record(value.session) &&
    typeof value.session.id === "string" &&
    int(value.session.words, -MAX_WORDS, MAX_WORDS) !== undefined
  )
    goals.session = {
      id: value.session.id,
      words: value.session.words as number,
    };
  return goals;
}

/** Adds `delta` words to the day and the session. */
export function addWords(
  goals: WritingGoals,
  delta: number,
  now: Date,
  session = SESSION_ID,
): WritingGoals {
  const today = dayKey(now);
  const days: Record<string, GoalDay> = {};
  // Old days drop off; KEEP_DAYS is more than any history shown.
  const oldest = addDays(today, -KEEP_DAYS + 1);
  for (const [key, day] of Object.entries(goals.days ?? {}))
    if (key >= oldest) days[key] = day;
  const words = (days[today]?.words ?? 0) + delta;
  days[today] = goals.daily ? { words, goal: goals.daily } : { words };
  return {
    ...goals,
    days,
    session: {
      id: session,
      words: (goals.session?.id === session ? goals.session.words : 0) + delta,
    },
  };
}

/** Sets or clears the daily goal; today is measured against the new one. */
export function setDailyGoal(
  goals: WritingGoals,
  daily: number | undefined,
  now: Date,
): WritingGoals {
  const today = dayKey(now);
  const { daily: _, ...rest } = goals;
  const next: WritingGoals = daily ? { ...rest, daily } : rest;
  const day = goals.days?.[today];
  if (day)
    next.days = {
      ...goals.days,
      [today]: daily ? { words: day.words, goal: daily } : { words: day.words },
    };
  return next;
}

export function sessionWords(goals: WritingGoals | undefined): number {
  return goals?.session?.id === SESSION_ID ? goals.session.words : 0;
}
export function todayWords(goals: WritingGoals | undefined, now: Date) {
  return goals?.days?.[dayKey(now)]?.words ?? 0;
}
const met = (day: GoalDay | undefined) => !!day?.goal && day.words >= day.goal;
/**
 * Consecutive days the daily goal was met, up to today. Today only adds to
 * the streak once met; until then the streak runs to yesterday.
 */
export function streak(goals: WritingGoals | undefined, now: Date): number {
  const days = goals?.days ?? {};
  let key = dayKey(now);
  if (!met(days[key])) key = addDays(key, -1);
  let count = 0;
  while (met(days[key])) {
    count++;
    key = addDays(key, -1);
  }
  return count;
}
/** The last `length` days, oldest first, for a small history. */
export function recentDays(
  goals: WritingGoals | undefined,
  now: Date,
  length = 14,
) {
  const today = dayKey(now);
  return Array.from({ length }, (_, i) => {
    const date = addDays(today, i - length + 1);
    const day = goals?.days?.[date];
    return {
      date,
      words: day?.words ?? 0,
      goal: day?.goal,
      met: met(day),
    };
  });
}

/** Rounded minutes to read `words` at an unhurried pace; 0 for none. */
export function readingMinutes(words: number): number {
  return words <= 0 ? 0 : Math.max(1, Math.round(words / READING_WPM));
}

/** Words in a folder and the folders inside it. */
export function folderWords(docs: WritingDoc[], folder: string): number {
  let words = 0;
  for (const d of docs)
    if (d.folder === folder || d.folder.startsWith(`${folder}/`))
      words += docWords(d);
  return words;
}
export function targetWords(docs: WritingDoc[], target: GoalTarget): number {
  if (target.scope === "folder") return folderWords(docs, target.id);
  const doc = docs.find((d) => d.id === target.id);
  return doc ? docWords(doc) : 0;
}
/**
 * The open document's target. Only documents get targets for now; folder
 * targets saved by an earlier build stay in the data, unused and unchanged.
 */
export function docTarget(
  goals: WritingGoals | undefined,
  doc: Pick<WritingDoc, "id">,
): GoalTarget | undefined {
  return goals?.targets?.find((t) => t.scope === "doc" && t.id === doc.id);
}
export type TargetProgress = {
  words: number;
  remaining: number;
  /** Days left including today, when a deadline is set. */
  daysLeft?: number;
  /** Words a day to reach the target by the deadline; 0 once reached. */
  perDay?: number;
  overdue: boolean;
};
export function targetProgress(
  docs: WritingDoc[],
  target: GoalTarget,
  now: Date,
): TargetProgress {
  const words = targetWords(docs, target);
  const remaining = Math.max(0, target.words - words);
  if (!target.deadline) return { words, remaining, overdue: false };
  const daysLeft = daysBetween(dayKey(now), target.deadline) + 1;
  if (daysLeft <= 0)
    return { words, remaining, daysLeft: 0, overdue: remaining > 0 };
  return {
    words,
    remaining,
    daysLeft,
    perDay: Math.ceil(remaining / daysLeft),
    overdue: false,
  };
}

/** Adds or replaces the target for the same document or folder. */
export function setTarget(
  goals: WritingGoals,
  target: GoalTarget,
): WritingGoals {
  const others = (goals.targets ?? []).filter(
    (t) => t.scope !== target.scope || t.id !== target.id,
  );
  return { ...goals, targets: [...others, target] };
}
export function removeTarget(
  goals: WritingGoals,
  target: Pick<GoalTarget, "scope" | "id">,
): WritingGoals {
  const targets = (goals.targets ?? []).filter(
    (t) => t.scope !== target.scope || t.id !== target.id,
  );
  const { targets: _, ...rest } = goals;
  return targets.length ? { ...rest, targets } : rest;
}

/** Folder targets follow a folder that is renamed or moved. */
function followFolders(
  goals: WritingGoals,
  prev: Workspace,
  next: Workspace,
): WritingGoals {
  if (!goals.targets?.some((t) => t.scope === "folder")) return goals;
  const exists = (w: Workspace, f: string) =>
    w.folders.includes(f) ||
    w.docs.some((d) => d.folder === f || d.folder.startsWith(`${f}/`));
  let changed = false;
  const targets = goals.targets.map((t) => {
    if (t.scope !== "folder" || exists(next, t.id) || !exists(prev, t.id))
      return t;
    // A document anywhere inside the folder shows where it went: its path
    // below the folder stays the same, so what is left is the new name.
    let to: string | undefined;
    for (const d of prev.docs) {
      if (d.folder !== t.id && !d.folder.startsWith(`${t.id}/`)) continue;
      const now = next.docs.find((n) => n.id === d.id)?.folder;
      const below = d.folder.slice(t.id.length);
      if (now === undefined || !now.endsWith(below)) continue;
      const candidate = now.slice(0, now.length - below.length);
      if (candidate && candidate !== t.id) {
        to = candidate;
        break;
      }
    }
    if (to === undefined) {
      // Only empty folders moved: the folder and those inside it are gone
      // and as many are new; the shortest new path is its new name.
      const gone = prev.folders.filter((f) => !next.folders.includes(f));
      const added = next.folders.filter((f) => !prev.folders.includes(f));
      const depth = (f: string) => f.split("/").length;
      if (
        gone.includes(t.id) &&
        gone.every((f) => f === t.id || f.startsWith(`${t.id}/`)) &&
        added.length === gone.length
      )
        to = [...added].sort((a, b) => depth(a) - depth(b))[0];
    }
    if (!to) return t;
    changed = true;
    return { ...t, id: to };
  });
  return changed ? { ...goals, targets } : goals;
}

/**
 * The workspace after a change, with the words it wrote added to the goals.
 * Pure for the same inputs, so it can run inside a React state update.
 */
export function trackWriting(
  prev: Workspace | null,
  next: Workspace | null,
  now = new Date(),
): Workspace | null {
  if (!prev || !next || prev === next) return next;
  let goals = next.goals ?? prev.goals ?? NONE;
  if (prev.folders !== next.folders || prev.docs !== next.docs)
    goals = followFolders(goals, prev, next);
  if (prev.docs !== next.docs && !restoredDocs.has(next.docs)) {
    const doc = next.docs.find((d) => d.id === next.activeId);
    const before = doc && prev.docs.find((d) => d.id === doc.id);
    if (
      doc &&
      before &&
      before.markdown !== doc.markdown &&
      !restoredText.has(doc.markdown)
    ) {
      const delta = docWords(doc) - docWords(before);
      if (delta && Math.abs(delta) <= BULK_LIMIT)
        goals = addWords(goals, delta, now);
    }
  }
  return goals === next.goals || goals === NONE ? next : { ...next, goals };
}
const NONE: WritingGoals = {};

/**
 * A restored workspace keeps the goals and targets it was saved with, and
 * the days written on either side, so a restore never loses a streak. The
 * restore itself isn't counted.
 */
export function restoredGoals(
  next: Workspace,
  current: Workspace | null | undefined,
): Workspace {
  restoredDocs.add(next.docs);
  const mine = current?.goals;
  const theirs = next.goals;
  if (!mine) return next;
  const days: Record<string, GoalDay> = { ...mine.days };
  for (const [key, day] of Object.entries(theirs?.days ?? {}))
    if (!days[key] || day.words > days[key].words) days[key] = day;
  const goals: WritingGoals = {
    ...(theirs ?? { daily: mine.daily, targets: mine.targets }),
    days,
    ...(mine.session ? { session: mine.session } : {}),
  };
  if (!goals.daily) delete goals.daily;
  if (!goals.targets) delete goals.targets;
  return { ...next, goals };
}
