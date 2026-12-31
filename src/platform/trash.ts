// Where deleted files are kept (core/trash.ts says how): a database of their
// own in this browser or the desktop app. The writing's store holds only what
// every version of the app would write there; a record more, and one that
// doesn't know it shows the recovery screen. So the trash is in no backup.
import { createStore } from "idb-keyval";
import {
  clockJump,
  trashExpired,
  isTrashEntry,
  type Trash,
  type TrashEntry,
  type TrashedFile,
} from "../core/trash";
import { uid } from "../id";
import type { WritingDoc } from "../types";

// New names: see tests/kept-names.test.js.
export const TRASH_DATABASE = "faden-trash";
export const TRASH_STORE = "files";

const store = createStore(TRASH_DATABASE, TRASH_STORE);
/** Runs `body` in one transaction. Done once the browser says that what it
 *  wrote is on the disk, not only on its way there: the writing's own save,
 *  which takes the file away, comes after. */
const transaction = <T>(
  mode: IDBTransactionMode,
  body: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> =>
  store(
    "readonly",
    (s) =>
      new Promise<T>((resolve, reject) => {
        const tx = s.transaction.db.transaction(TRASH_STORE, mode, {
          durability: "strict",
        });
        const request = body(tx.objectStore(TRASH_STORE));
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error ?? request.error);
      }),
  );

/** Tells the other tabs that the trash changed. Opened when first needed. */
let channel: BroadcastChannel | undefined;
const otherTabs = () => (channel ??= new BroadcastChannel(TRASH_DATABASE));
const changed = () => {
  void refreshTrash();
  otherTabs().postMessage(null);
};

/** Beside the entries: when the trash was last looked at. */
const LOOKED = "looked";
/** Notes that the trash is looked at now. If the clock has jumped since the
 *  last time, the files' times move with it (`clockJump`): none is removed
 *  on the strength of a wrong clock. */
const look = async () =>
  transaction("readwrite", (s) => {
    const now = Date.now();
    const looked = s.get(LOOKED);
    looked.onsuccess = () => {
      const jump = clockJump(Number(looked.result ?? 0), now);
      if (jump === null) return;
      s.put(now, LOOKED);
      if (!jump || looked.result === undefined) return;
      const all = s.openCursor();
      all.onsuccess = () => {
        const at = all.result;
        if (!at) return;
        if (isTrashEntry(at.value))
          at.update({ ...at.value, deletedAt: at.value.deletedAt + jump });
        at.continue();
      };
    };
    return looked;
  });

export const trash: Trash = {
  keep: async (entry) => {
    // If this fails, storing the file says why.
    await look().catch(() => {});
    await transaction("readwrite", (s) => s.put(entry, entry.id));
    changed();
  },
  read: async (id) => {
    const entry = await transaction<unknown>("readonly", (s) => s.get(id));
    return isTrashEntry(entry) ? entry : undefined;
  },
  remove: async (id) => {
    await transaction("readwrite", (s) => s.delete(id));
    changed();
  },
};

/** Keeps all of these or, if it fails, none, with what was there as it was.
 *  Gives the ids that were new. */
export async function keepAll(entries: readonly TrashEntry[]) {
  await look().catch(() => {});
  const had = await transaction("readwrite", (s) => {
    const ids = s.getAllKeys();
    ids.onsuccess = () => {
      for (const entry of entries) s.put(entry, entry.id);
    };
    return ids;
  });
  changed();
  return entries.flatMap(({ id }) => (had.includes(id) ? [] : [id]));
}

/** What an entry leaves behind once it is deleted for good, or null for
 *  nothing: sync has to tell the server (core/trashTrace.ts). */
let traces = async (): Promise<((e: TrashEntry) => unknown) | null> => null;
export const leaveTraces = (leave: typeof traces) => {
  traces = leave;
};
/** Deletes a file for good. `is`: only if the entry is one of these by now. */
export async function removeForGood(
  id: string,
  is: (entry: TrashEntry) => boolean = () => true,
) {
  const trace = await traces();
  await transaction("readwrite", (s) => {
    const entry = s.get(id);
    entry.onsuccess = () => {
      const isEntry = isTrashEntry(entry.result);
      if (isEntry && !is(entry.result)) return;
      if (trace && isEntry) s.put(trace(entry.result), id);
      else s.delete(id);
    };
    return entry;
  });
  changed();
}

/** Removes what is stored as `id` if it is still what it was taken for (`is`):
 *  something else may have its id by now. */
export async function removeOnly(id: string, is: (stored: unknown) => boolean) {
  await transaction("readwrite", (s) => {
    const stored = s.get(id);
    stored.onsuccess = () => {
      if (is(stored.result)) s.delete(id);
    };
    return stored;
  });
}

/** Notes that `doc` was deleted without the trash, which couldn't take it. Once
 *  that is saved: before, a round could find the file still there, and forget
 *  the note. Without one, sync takes the file for lost and brings it back. */
export async function leaveTrace(doc: WritingDoc, saved: Promise<boolean>) {
  const trace = await traces().catch(() => null);
  if (!trace || !(await saved)) return;
  const entry: TrashEntry = {
    version: 1,
    id: uid(),
    deletedAt: Date.now(),
    doc,
  };
  await transaction("readwrite", (s) => s.put(trace(entry), entry.id)).catch(
    () => {},
  );
}

/** Everything stored in the trash, for its size. */
export const storedInTrash = () =>
  transaction<unknown[]>("readonly", (s) => s.getAll());
const entries = async () => (await storedInTrash()).filter(isTrashEntry);

/** The deleted files, newest first, whether or not they are in the writing
 *  too (`inWriting`). */
async function listTrash(): Promise<TrashedFile[]> {
  const now = Date.now();
  return (await entries())
    .filter((e) => !trashExpired(e.deletedAt, now))
    .sort((a, b) => b.deletedAt - a.deletedAt)
    .map(({ id, deletedAt, doc }) => ({
      id,
      deletedAt,
      title: doc.title,
      folder: doc.folder,
      doc,
    }));
}

/** The list as last read, for the screen: "error" if the trash can't be
 *  opened, null before the first read. Read again after each change, here
 *  or in another tab, and as the writer comes back to the tab. */
let shown: TrashedFile[] | "error" | null = null;
let reads = 0;
const listeners = new Set<() => void>();
export const trashShown = () => shown;
export async function refreshTrash() {
  const read = ++reads;
  // Without room to note it, the list is still there.
  await look().catch(() => {});
  const next = await listTrash().catch(() => "error" as const);
  if (read !== reads) return;
  shown = next;
  for (const tell of [...listeners]) tell();
}
/** Back in this tab: a file's 30 days may be over. */
const lookedAt = () => {
  if (document.visibilityState === "visible") void refreshTrash();
};
export function onTrashChange(tell: () => void) {
  if (!listeners.size) {
    void refreshTrash();
    otherTabs().onmessage = refreshTrash;
    window.addEventListener("focus", lookedAt);
    document.addEventListener("visibilitychange", lookedAt);
  }
  listeners.add(tell);
  return () => {
    listeners.delete(tell);
    if (listeners.size) return;
    window.removeEventListener("focus", lookedAt);
    document.removeEventListener("visibilitychange", lookedAt);
  };
}

/** Removes the files whose time is over, and nothing else. Best effort: the
 *  next start tries again, and the list leaves them out. */
export async function emptyExpired() {
  try {
    await look();
    const now = Date.now();
    const isOver = (e: TrashEntry) => trashExpired(e.deletedAt, now);
    // One may be replaced meanwhile by a file that was deleted just now.
    for (const e of (await entries()).filter(isOver))
      await removeForGood(e.id, isOver);
  } catch {
    // The writing doesn't depend on the trash.
  }
}
