// Where the writing is kept. The storage is created once, when this module
// first loads; src/App.tsx imports it early enough that this is the moment
// it was created when this code was part of src/workspace.ts.
import { initialWorkspace, validateWorkspace } from "../workspace";
import { desktop } from "../desktop";
import type { Workspace } from "../types";
import { browserTransact, recordsBackend } from "../store/saved";
import {
  browserRestoreCopies,
  createStorage,
  desktopRestoreCopies,
  newRestoreCopyId,
  RESTORE_COPIES_CHANGED,
  type RestoreCopy,
  type RestoreCopyInfo,
  type StorageBackend,
} from "../historyStorage";
import { noteSaved, noteSaveFailed } from "../storage/storageStatus";
/** The storage from before records, loaded when it is needed: only if
 *  there is writing to move, or the move can't be made. */
function before(): StorageBackend {
  let backend: Promise<StorageBackend> | undefined;
  // A load that failed is tried again the next time, never remembered.
  const get = () =>
    (backend ??= import("../storage/before").then(
      (m) =>
        desktop
          ? m.desktopBackend(desktop, validateWorkspace)
          : m.browserBackend(),
      (e) => {
        backend = undefined;
        throw e;
      },
    ));
  return {
    read: () => get().then((b) => b.read()),
    commit: (c) => get().then((b) => b.commit(c)),
    savedElsewhere: () => get().then((b) => b.savedElsewhere?.() ?? false),
  };
}
// The desktop app too: its page has an address of its own (desktop/page.js),
// so its database is found again; what it stored before is in its files.
const storage = createStorage(
  recordsBackend(browserTransact, validateWorkspace, before(), !!desktop),
  validateWorkspace,
);
/** The saved workspace with every document's versions, or a new one. */
export async function loadWorkspace(): Promise<Workspace> {
  return (await storage.load()) ?? initialWorkspace(!!desktop);
}
/** Whether another tab or window saved since this one opened the writing
 *  or last saved it. */
export const savedElsewhere = (doc?: string) => storage.savedElsewhere(doc);
/** The writing another tab saved since, for the session to take over
 *  (`Session.adopt`); null if there is none. */
export const newerSaved = () => storage.newer();
/** Whether a batch of sync's is stored; if not, it never will be. */
export const hasBatch = (set: string, id?: string) => storage.hasBatch(set, id);
/** `w` is a restore: once it is saved, what other tabs typed before it is
 *  refused. */
export const restoring = (w: Workspace) => storage.restoring(w);
/** What is saved, versions inline, for a recovery download. Not validated. */
export function getStoredWorkspace(): Promise<unknown> {
  return storage.recoveryCopy();
}
const restoreCopies = desktop
  ? desktopRestoreCopies(desktop)
  : browserRestoreCopies();
export type { RestoreCopy, RestoreCopyInfo };
export { newRestoreCopyId };
/**
 * Keeps a copy of the workspace a restore is about to replace (every
 * version inline, like a backup). Throws if it can't be saved; the restore
 * must then not go ahead.
 */
export function keepRestoreCopy(id: string, workspace: unknown) {
  return restoreCopies.keep({
    version: 1,
    id,
    savedAt: new Date().toISOString(),
    workspace,
  });
}
/** The copies kept from earlier restores, newest first. */
export const listRestoreCopies = () => restoreCopies.list();
export const readRestoreCopy = (id: string) => restoreCopies.read(id);
/** Removes the copy of a restore that didn't go ahead. Best effort. */
export const discardRestoreCopy = (id: string) =>
  restoreCopies
    .discard(id)
    .catch(() => {})
    .finally(copiesChanged);
/** Its restored workspace is saved: the copy is listed and counts. Best
 *  effort: one that stays pending is still never removed for it. */
export const markRestoreCopyKept = (id: string) =>
  restoreCopies
    .markKept(id)
    .catch(() => {})
    .finally(copiesChanged);
/** Keeps the newest counted copies, once a restored workspace is saved.
 *  Best effort. */
export const pruneRestoreCopies = () =>
  restoreCopies
    .prune()
    .catch(() => {})
    .finally(copiesChanged);
function copiesChanged() {
  window.dispatchEvent(new Event(RESTORE_COPIES_CHANGED));
}
export const OUT_OF_SPACE =
  "This browser has no more room for Faden, so your latest changes aren’t saved. Download a backup now (Settings → Storage and backup), then free up space on this device.";
export const outOfSpace = (e: unknown) =>
  !!e &&
  typeof e === "object" &&
  ((e as { name?: string }).name === "QuotaExceededError" ||
    /quota/i.test(String((e as { message?: string }).message)));
/** Why a deleted file couldn't be kept in the trash (platform/trash.ts). */
export const trashProblem = (e: unknown, title: string) =>
  outOfSpace(e)
    ? `There is no room for “${title}” in Trash.`
    : `Trash can’t be opened, so “${title}” can’t be kept there.`;
/** Stores the workspace. */
let store = (w: Workspace) => storage.save(w);
/** Where something else is stored that gives way to the writing: `around` adds
 *  to each save what makes room (`syncWriting.ts`, which loads on demand). */
export const saveWith = (around: (save: typeof store) => typeof store) => {
  store = around((w) => storage.save(w));
};
/** Saves the workspace; each document's versions only when they changed. */
export function saveWorkspace(w: Workspace): Promise<void> {
  return store(w).then(
    () => noteSaved(w),
    (e) => {
      const error = outOfSpace(e)
        ? new Error(OUT_OF_SPACE)
        : e instanceof Error
          ? e
          : new Error(String(e));
      noteSaveFailed(error.message, w);
      throw error;
    },
  );
}
