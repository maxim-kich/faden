// The trash: where a deleted file is kept for a while, with its versions and
// comments. It has a store of its own (platform/trash.ts), apart from the
// writing. No React, no screen, no platform.
//
// Two saves are never one, so the order is what keeps a text safe: the copy
// is stored in the trash before the file leaves the writing, and a file brought
// back is stored in the writing before its copy leaves the trash. Whatever
// stops in between leaves the text in both, never in neither. A copy that
// is still in the writing with all it holds is then only hidden (`inWriting`), not
// cleaned up: it may be a deletion another tab is in the middle of.
import { uid } from "../id";
import type { Workspace, WritingDoc } from "../types";
import type { Session } from "./session";

const DAY = 24 * 60 * 60 * 1000;
/** How long a file stays in the trash. */
export const TRASH_DAYS = 30;
/** The most days that count between two looks at the trash: a clock put right
 *  says the same as days away. The files stay as much longer, so that one
 *  such jump never cuts their 30 days short. */
const JUMP_DAYS = 7;
const HOUR = 60 * 60 * 1000;

/** A deleted file as stored. Each deletion has an entry of its own: the same
 *  file may be in the trash twice, with different texts. */
export type TrashEntry = {
  version: 1;
  id: string;
  /** When it was deleted, in milliseconds. */
  deletedAt: number;
  doc: WritingDoc;
};
/** What the list of deleted files needs of an entry. */
export type TrashedFile = {
  id: string;
  deletedAt: number;
  title: string;
  folder: string;
  doc: WritingDoc;
};
export interface Trash {
  /** Stores an entry, replacing one with its id. Done once it is stored. */
  keep(entry: TrashEntry): Promise<void>;
  read(id: string): Promise<TrashEntry | undefined>;
  remove(id: string): Promise<void>;
}

/** Whether `value` is an entry this version can read. One it can't (a later
 *  version's) is left alone: neither listed nor removed. */
export function isTrashEntry(value: unknown): value is TrashEntry {
  const e = value as Partial<TrashEntry> | null | undefined;
  return (
    !!e &&
    e.version === 1 &&
    typeof e.id === "string" &&
    typeof e.deletedAt === "number" &&
    !!e.doc &&
    (["id", "title", "folder", "markdown"] as const).every(
      (key) => typeof e.doc![key] === "string",
    )
  );
}
/** Whether an entry's time in the trash is over. */
export const trashExpired = (deletedAt: number, now: number) =>
  now - deletedAt >= (TRASH_DAYS + JUMP_DAYS) * DAY;
/** How much later the entries count as deleted, when the trash is looked at
 *  `now` and was before at `last`: what a jump of the clock made of the time
 *  between. Null if that was only just, and nothing needs to be noted. */
export function clockJump(last: number, now: number): number | null {
  const passed = now - last;
  if (Math.abs(passed) < HOUR) return null;
  return passed < 0 ? passed : Math.max(0, passed - JUMP_DAYS * DAY);
}
/** Whole days an entry still has, the last one included. */
export const trashDaysLeft = (deletedAt: number, now: number) =>
  Math.min(
    TRASH_DAYS,
    Math.max(1, Math.ceil((deletedAt + TRASH_DAYS * DAY - now) / DAY)),
  );
/** A value as text, whatever the order of its keys. */
const plain = (value: unknown) =>
  JSON.stringify(value, (key, v) =>
    // Where a comment stands is found anew as its file opens.
    key === "anchor"
      ? undefined
      : v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(
            Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)),
          )
        : v,
  );
/** Whether all of `file`, deleted as entry `id`, is in the writing: its text,
 *  title, versions and comments. Then it isn't deleted, or not yet, and the
 *  trash doesn't list it. */
export const inWriting = (
  docs: readonly WritingDoc[],
  { id, doc: file }: Pick<TrashEntry, "id" | "doc">,
) =>
  docs.some((d) => {
    if ((d.id !== file.id && d.id !== id) || d.markdown !== file.markdown)
      return false;
    // Brought back beside a file of its name, it got a number.
    const number = d.title.slice(file.title.length);
    if (!d.title.startsWith(file.title) || !/^( \d+)?$/.test(number))
      return false;
    return (["revisions", "comments", "proposals", "chat"] as const).every(
      (key) => {
        const has = new Set((d[key] ?? []).map(plain));
        // Brought back, it may have a name that it got only later.
        if (key === "revisions")
          for (const v of d.revisions ?? [])
            has.add(plain({ ...v, name: undefined, description: undefined }));
        const all: unknown = file[key] ?? [];
        return Array.isArray(all) && all.every((x) => has.has(plain(x)));
      },
    );
  });

/**
 * Deletes file `id`: keeps it in the trash, and once it is stored there calls
 * `remove`, which takes it out of the writing. A file changed meanwhile is
 * kept again first. False if it is gone, or `asked` says it is no longer
 * wanted. Throws if the copy can't be stored: nothing is deleted then.
 */
export async function moveToTrash(
  id: string,
  {
    session,
    trash,
    flush,
    asked,
    remove,
    now = Date.now(),
  }: {
    session: Session;
    trash: Trash;
    /** Applies typing still held, so the newest text is kept. */
    flush: () => void;
    asked: () => boolean;
    remove: () => void;
    now?: number;
  },
): Promise<boolean> {
  const entry = uid();
  let kept: WritingDoc | undefined;
  const drop = () => trash.remove(entry).catch(() => {});
  for (;;) {
    flush();
    const doc = session.get()?.docs.find((d) => d.id === id);
    if (!doc) return false;
    if (!asked()) {
      if (kept) await drop();
      return false;
    }
    if (doc === kept) break;
    try {
      await trash.keep({ version: 1, id: entry, deletedAt: now, doc });
    } catch (e) {
      if (kept) await drop();
      throw e;
    }
    kept = doc;
  }
  remove();
  return true;
}
