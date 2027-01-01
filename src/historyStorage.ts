/**
 * Where the workspace and its version history are stored.
 *
 * The workspace (text, folders, settings…) is written after every change.
 * Version history is kept out of it: each document's versions are a
 * record of their own, and the saved workspace names that record in the
 * document's `historyRef`. In memory, versions stay on
 * `WritingDoc.revisions`; saving compares each list with the one last
 * written, so typing writes no history at all.
 *
 * Changed versions are never written over the record the saved workspace
 * points to. Each change is a new record under a new ref, committed with
 * the workspace that names it; records the replaced workspace named and the
 * new one doesn't are removed after that. In the browser one IndexedDB
 * transaction does all of it, and each load reads the workspace and its
 * records in one transaction, so another tab's save never lands in
 * between. The desktop app (one at a time, once per data folder) writes
 * the new records, then the workspace, then removes the old ones.
 * Whatever fails or stops part way, the saved workspace and the history it
 * names still belong together.
 *
 * Workspaces from before this split carry versions inline; loading one
 * moves them out the same way, in one commit.
 */
import { createStore } from "idb-keyval";
import type { DesktopBridge } from "./desktop";
import type { Newer } from "./core/session";
import { uid } from "./id";
import type * as Split from "./storage/split";
import type { Revision, Workspace } from "./types";

// Named before the rename to Faden and kept on purpose: the writing stored
// in browsers is found by these names. Never rename them;
// tests/kept-names.test.js pins them.
export const WORKSPACE_KEY = "margin.workspace.v1";
export const HISTORY_PREFIX = "margin.history.v1.";
/**
 * In the browser, a new id with every save, written in the same transaction
 * as the workspace. A tab saves only if the id is still the one it last read
 * or wrote, so a tab that is behind never replaces newer writing. Kept
 * beside the workspace, not in it: the saved format doesn't change, and a
 * workspace saved without one opens as before. Named before the rename to
 * Faden and kept on purpose, like WORKSPACE_KEY.
 */
export const SAVE_ID_KEY = "margin.saveId.v1";
/** What is stored under SAVE_ID_KEY: the id, undefined for none, or DAMAGED
 *  for anything else. A damaged one matches only a tab that read it
 *  damaged, and its next save replaces it. */
export const DAMAGED = Symbol("damaged");
export const saveId = (value: unknown) =>
  value === undefined || typeof value === "string" ? value : DAMAGED;

/** The workspace format this version reads and writes. */
const FORMAT = 1;
/** Whether a saved workspace has a format from a later version of the app. */
export const isNewerFormat = (workspace: unknown) => {
  const version = (workspace as { version?: unknown } | null | undefined)
    ?.version;
  return typeof version === "number" && version > FORMAT;
};
/** Why a save was refused; the writing stays open, unsaved. */
export const NEWER_FORMAT_SAVED =
  "Your latest changes here aren’t saved, because a newer version of Faden has updated the saved writing. Download a backup of what’s open here (Settings → Storage and backup), then reload this page. Nothing saved has been changed.";
/** Why a save was refused: another tab or window saved since this one
 *  opened the writing. The writing here stays open, unsaved. */
export const SAVED_ELSEWHERE =
  "Your latest changes here aren’t saved, because newer writing was saved in another tab or window. Download a backup of what’s open here (Settings → Storage and backup), then reload this page. Nothing saved has been changed.";

/** What is stored for one document's history. */
export type HistoryRecord = {
  version: 1;
  docId: string;
  revisions: Revision[];
};
/** One save: the workspace and the history records that change with it. */
export type Commit = {
  workspace: Workspace;
  /** New records, by ref. */
  put: [string, HistoryRecord][];
  /** Records no longer referenced, removed once the workspace is saved. */
  remove: string[];
  /**
   * Records the workspace still refers to, unchanged. A backend that can be
   * shared (browser tabs) writes one back if another tab removed it, so the
   * saved workspace never names a record that is gone.
   */
  keep: [string, () => HistoryRecord][];
};

/**
 * What is saved, read at one moment: the workspace and every record it
 * names. A record that could not be read is an Error; a missing one is
 * undefined.
 */
export type Snapshot = {
  workspace: unknown;
  history: Map<string, unknown>;
  /**
   * Makes this read the one the tab's saves are checked against (in the
   * browser, its save id). Only a startup load calls it, never a read for
   * a copy or a download.
   */
  accept?: () => void;
};

export interface StorageBackend {
  /**
   * Keeps each document's versions itself, with the rest of the writing
   * (the records store, `store/saved.ts`): a save hands them over inline,
   * and a load takes them as they come.
   */
  inline?: boolean;
  read(): Promise<Snapshot>;
  /** All of it, or (as far as the backend allows) none of it. */
  commit(commit: Commit): Promise<void>;
  /** Whether another tab saved the workspace, or the text of file `doc`,
   *  since this one last read or saved it. Only a backend that can be
   *  shared has one. */
  savedElsewhere?(doc?: string): Promise<boolean>;
  /** What is stored, if another tab saved any of it since this one last
   *  read or saved it; null if none did. Throws if it can't be taken over.
   *  `accept` makes it what this tab's saves are checked against, showing
   *  `w`; until then nothing changes. */
  newer?(): Promise<{
    workspace: unknown;
    accept(w: Workspace): void;
  } | null>;
  /** Whether the batch `id` of sync's is stored (`asBatch`, store/saved.ts).
   *  If not, it never will be: a tab that has it unsaved can't save it any
   *  more, as if another tab had saved. Not to be asked while this tab has.
   *  Throws if another tab saved since this one last read or saved. "newer",
   *  "damaged" or "old-storage" (the writing isn't in records): it can't say,
   *  and no batch can be stored; without an `id` only that is asked. */
  hasBatch?(
    set: string,
    id?: string,
  ): Promise<boolean | "newer" | "damaged" | "old-storage">;
  /** `w` is a restore: its save is checked as one. */
  restoring?(w: Workspace): void;
}

/** The records a saved workspace names, for documents without inline versions. */
export function referencedRefs(workspace: unknown): string[] {
  const docs = (workspace as { docs?: unknown } | null)?.docs;
  if (!Array.isArray(docs)) return [];
  return docs.flatMap((d) =>
    d &&
    typeof d === "object" &&
    typeof d.historyRef === "string" &&
    d.revisions === undefined
      ? [d.historyRef as string]
      : [],
  );
}

export function createStorage(
  backend: StorageBackend,
  validate: (value: unknown) => Workspace,
) {
  /** What the first load that worked returned; undefined until then. */
  let opened: Workspace | null | undefined;
  // One operation at a time, so a load (React runs effects twice in
  // development) or a save never interleaves with another.
  let queue: Promise<unknown> = Promise.resolve();
  const serial =
    <A extends unknown[], T>(fn: (...args: A) => Promise<T>) =>
    (...args: A): Promise<T> => {
      const run = queue.then(
        () => fn(...args),
        () => fn(...args),
      );
      queue = run.catch(() => {});
      return run;
    };
  // Versions in records of their own, named by `historyRef`: loaded only
  // for a backend that keeps them so. A load that fails is tried again.
  let splitting: Promise<ReturnType<typeof Split.split>> | undefined;
  const split = () => {
    const p = (splitting ??= import("./storage/split").then((m) =>
      m.split(backend),
    ));
    p.catch(() => {
      if (splitting === p) splitting = undefined;
    });
    return p;
  };

  /** Saves the workspace. Throws when the commit fails; the next save then
   *  tries everything again. */
  async function save(w: Workspace): Promise<void> {
    if (backend.inline)
      return backend.commit({ workspace: w, put: [], remove: [], keep: [] });
    return (await split()).save(w);
  }

  /** Loads the workspace with every document's versions on it, or null
   *  when nothing is saved yet. */
  async function load(): Promise<Workspace | null> {
    // The app shows the first load that works. A later one (React runs the
    // load twice in development) returns the same, without reading again,
    // so what this tab remembers (its versions, and in the browser the save
    // id) always belongs to the writing it shows.
    if (opened !== undefined) return opened;
    const { workspace: raw, history, accept } = await backend.read();
    // What the tab shows next comes from this read: the writing, or the
    // recovery screen if it can't be opened. A restore from there is checked
    // against this read too.
    accept?.();
    if (raw === undefined || raw === null) return (opened = null);
    const w = validate(raw);
    if (!backend.inline || w.docs.some((d) => d.historyRef !== undefined))
      await (await split()).load(w, history);
    else
      for (const d of w.docs)
        if (d.revisions && !d.revisions.length) delete d.revisions;
    return (opened = w);
  }

  /** The writing another tab saved since this one last read or saved, checked
   *  as when it is opened, for the session to take over (`Session.adopt`);
   *  null if there is none. */
  async function newer(): Promise<Newer | null> {
    const found = await backend.newer?.();
    if (!found) return null;
    const w = validate(found.workspace);
    for (const d of w.docs)
      if (d.revisions && !d.revisions.length) delete d.revisions;
    return (shown) => {
      // This tab's own: the file it shows, while it is there, and the words
      // written since it opened.
      if (w.docs.some((d) => d.id === shown.activeId))
        w.activeId = shown.activeId;
      if (shown.goals?.session)
        w.goals = { ...w.goals, session: shown.goals.session };
      found.accept(w);
      return (opened = w);
    };
  }

  /** What is saved, as one file with every version inline, without
   *  validating the workspace: the copy to download when it can't be
   *  opened. */
  async function recoveryCopy(): Promise<unknown> {
    const { workspace: raw, history } = await backend.read();
    const w = raw as Workspace | null | undefined;
    if (!w || !Array.isArray(w.docs)) return w ?? null;
    if (!referencedRefs(w).length) return w;
    return (await import("./storage/split")).recoveryCopy(w, history);
  }

  return {
    load: serial(load),
    save: serial(save),
    recoveryCopy: serial(recoveryCopy),
    newer: serial(newer),
    savedElsewhere: serial(
      async (doc?: string) => (await backend.savedElsewhere?.(doc)) ?? false,
    ),
    hasBatch: serial(
      async (set: string, id?: string) =>
        (await backend.hasBatch?.(set, id)) ?? false,
    ),
    restoring: (w: Workspace) => backend.restoring?.(w),
  };
}

// The same database and store idb-keyval uses by default, opened on first
// use, and again if the browser closes it or it can't be used any more: the
// next save or read works then, without a reload.
let opened: Promise<IDBDatabase> | undefined;
function open() {
  const opening = createStore("keyval-store", "keyval")("readonly", (s) => {
    const { db } = s.transaction;
    db.addEventListener("close", forget);
    return db;
  });
  const forget = () => {
    if (opened === opening) opened = undefined;
  };
  opening.catch(forget);
  return (opened = opening);
}
/**
 * Runs `body` in one IndexedDB transaction and resolves with what it hands
 * to `done` once the transaction completes. `all` waits for requests; a
 * throw anywhere aborts the whole transaction.
 *
 * `strict`: it completes only once the browser says that what it wrote is on
 * the disk. Without it, Chromium keeps a large text in a file of its own and
 * takes the old one away before the new one is on the disk. A browser that
 * doesn't know the option leaves it aside.
 */
export const transaction = <T>(
  mode: IDBTransactionMode,
  body: (
    s: IDBObjectStore,
    done: (value: T) => void,
    all: (requests: IDBRequest[], then: (results: unknown[]) => void) => void,
  ) => void,
) => {
  const using = opened ?? open();
  return using.then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        let tx: IDBTransaction;
        try {
          tx = db.transaction("keyval", mode, { durability: "strict" });
        } catch (error) {
          // Safari may close a database without saying so.
          if (opened === using) opened = undefined;
          throw error;
        }
        const s = tx.objectStore("keyval");
        let value: T;
        let thrown: unknown;
        tx.oncomplete = () => resolve(value);
        // A failed request aborts the transaction; report it once the
        // rollback is done, with the most specific error there is.
        tx.onabort = () =>
          reject(
            thrown ??
              tx.error ??
              new Error("Your writing couldn’t be saved in this browser."),
          );
        const guarded = (fn: () => void) => () => {
          try {
            fn();
          } catch (e) {
            thrown ??= e;
            try {
              tx.abort();
            } catch {}
          }
        };
        const all = (
          requests: IDBRequest[],
          then: (results: unknown[]) => void,
        ) => {
          const finish = guarded(() => then(requests.map((r) => r.result)));
          let left = requests.length;
          if (!left) return finish();
          for (const r of requests)
            r.onsuccess = () => {
              if (!--left) finish();
            };
        };
        guarded(() => body(s, (v) => (value = v), all))();
      }),
  );
};

/**
 * Copies of the workspace a restore replaced, kept in the app itself
 * (beside the version history, never inside the saved workspace), so the
 * writing a backup replaced can be brought back even when the browser
 * blocked the safety download. A restore goes ahead only once its copy is
 * saved. Each copy has the workspace with every version inline, the same
 * as a backup file.
 *
 * A copy starts out pending: saved, but its restore hasn't taken effect.
 * Its tab marks it kept once a save that includes the restored workspace
 * succeeds, then prunes; it discards the copy instead if the restore fails
 * or is overtaken. A pending copy isn't listed, counted or removed, by any
 * tab. Nothing removes one automatically: one still pending after
 * RESTORE_PENDING_MS (its tab closed, was suspended, or couldn't mark it)
 * is listed and counted like a kept one from then on. Pruning removes only
 * counted copies beyond the newest RESTORE_COPIES_KEPT, so a restore that
 * never takes effect can't push out a copy that is still needed, and a
 * copy is never removed for being pending.
 */
// Named before the rename to Faden and kept on purpose: the writing stored
// in browsers is found by these names. Never rename them;
// tests/kept-names.test.js pins them.
export const RESTORE_COPY_PREFIX = "margin.beforeRestore.v1.";
export const RESTORE_PENDING_PREFIX = "margin.beforeRestorePending.v1.";
export const RESTORE_COPIES_KEPT = 3;
/** Fired on window when the list of copies may have changed. */
export const RESTORE_COPIES_CHANGED = "faden:restore-copies";
/** After this, a copy still pending is listed and counted as kept. */
export const RESTORE_PENDING_MS = 60 * 60_000;
export type RestoreCopy = {
  version: 1;
  id: string;
  /** When the copy was last written (just before the restore). */
  savedAt: string;
  workspace: unknown;
};
export type RestoreCopyInfo = {
  id: string;
  savedAt: string;
  /** The titles of the files in the copy. */
  titles: string[];
};
export interface RestoreCopies {
  /** Saves the copy as pending, replacing one with its id. */
  keep(copy: RestoreCopy): Promise<void>;
  /** Its restore went ahead: the copy is listed and counts from now on. */
  markKept(id: string): Promise<void>;
  /** Removes one copy: that of a restore that didn't go ahead. */
  discard(id: string): Promise<void>;
  /** Removes the oldest counted copies beyond RESTORE_COPIES_KEPT. */
  prune(): Promise<void>;
  /** Counted copies (kept, or pending past RESTORE_PENDING_MS), newest
   *  first. */
  list(): Promise<RestoreCopyInfo[]>;
  read(id: string): Promise<RestoreCopy | undefined>;
}
/** Sorts by when the copy was first made, then unique. */
export const newRestoreCopyId = () =>
  `${Date.now().toString(36).padStart(9, "0")}-${uid()}`;
export function restoreCopyInfo(copy: RestoreCopy): RestoreCopyInfo {
  const docs = (copy.workspace as { docs?: unknown } | null)?.docs;
  return {
    id: copy.id,
    savedAt: copy.savedAt,
    titles: Array.isArray(docs)
      ? docs.map((d) => String((d as { title?: unknown })?.title ?? ""))
      : [],
  };
}
const validCopy = (value: unknown): value is RestoreCopy =>
  !!value &&
  typeof value === "object" &&
  (value as RestoreCopy).version === 1 &&
  typeof (value as RestoreCopy).id === "string" &&
  typeof (value as RestoreCopy).savedAt === "string";

/**
 * IndexedDB: the copy under RESTORE_COPY_PREFIX + id and, while it is
 * pending, a small marker (when it was saved) under RESTORE_PENDING_PREFIX
 * + id, written and removed in the same transactions as the copy.
 */
export function browserRestoreCopies(): RestoreCopies {
  const key = (id: string) => RESTORE_COPY_PREFIX + id;
  const marker = (id: string) => RESTORE_PENDING_PREFIX + id;
  const range = (prefix: string) =>
    IDBKeyRange.bound(prefix, prefix + "\uffff");
  const idOf = (k: IDBValidKey, prefix: string) =>
    String(k).slice(prefix.length);
  /** Ids of copies pending for less than RESTORE_PENDING_MS. */
  const recent = (keys: unknown, times: unknown) =>
    new Set(
      (keys as IDBValidKey[])
        .filter((_, i) => {
          const at = (times as unknown[])[i];
          return typeof at === "number" && Date.now() - at < RESTORE_PENDING_MS;
        })
        .map((k) => idOf(k, RESTORE_PENDING_PREFIX)),
    );
  return {
    keep: (copy) =>
      transaction<void>("readwrite", (s) => {
        s.put(copy, key(copy.id));
        s.put(Date.now(), marker(copy.id));
      }),
    markKept: (id) =>
      transaction<void>("readwrite", (s) => {
        s.delete(marker(id));
      }),
    discard: (id) =>
      transaction<void>("readwrite", (s) => {
        s.delete(key(id));
        s.delete(marker(id));
      }),
    prune: () =>
      transaction<void>("readwrite", (s, _done, all) => {
        const markerKeys = s.getAllKeys(range(RESTORE_PENDING_PREFIX));
        const markerTimes = s.getAll(range(RESTORE_PENDING_PREFIX));
        all(
          [s.getAllKeys(range(RESTORE_COPY_PREFIX)), markerKeys, markerTimes],
          ([copyKeys, pendingKeys, times]) => {
            const pending = recent(pendingKeys, times);
            // Oldest first: ids sort by when they were made.
            const counted = (copyKeys as IDBValidKey[])
              .map((k) => idOf(k, RESTORE_COPY_PREFIX))
              .filter((id) => !pending.has(id));
            for (const id of counted.slice(
              0,
              Math.max(0, counted.length - RESTORE_COPIES_KEPT),
            )) {
              s.delete(key(id));
              s.delete(marker(id));
            }
          },
        );
      }),
    list: () =>
      transaction<RestoreCopyInfo[]>("readonly", (s, done, all) =>
        all(
          [
            s.getAll(range(RESTORE_COPY_PREFIX)),
            s.getAllKeys(range(RESTORE_PENDING_PREFIX)),
            s.getAll(range(RESTORE_PENDING_PREFIX)),
          ],
          ([copies, pendingKeys, times]) => {
            const pending = recent(pendingKeys, times);
            done(
              (copies as unknown[])
                .filter(validCopy)
                .filter((c) => !pending.has(c.id))
                .reverse()
                .map(restoreCopyInfo),
            );
          },
        ),
      ),
    read: (id) =>
      transaction<RestoreCopy | undefined>("readonly", (s, done, all) =>
        all([s.get(key(id))], ([copy]) =>
          done(validCopy(copy) ? copy : undefined),
        ),
      ),
  };
}

/** The desktop app: one file per copy in the data folder. */
export const desktopRestoreCopies = (bridge: DesktopBridge): RestoreCopies => ({
  keep: (copy) => bridge.keepRestoreCopy(copy),
  markKept: (id) => bridge.markRestoreCopyKept(id),
  discard: (id) => bridge.discardRestoreCopy(id),
  prune: () => bridge.pruneRestoreCopies(),
  list: () => bridge.listRestoreCopies(),
  read: async (id) => {
    const copy = await bridge.readRestoreCopy(id);
    return validCopy(copy) ? copy : undefined;
  },
});
