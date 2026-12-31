// The newest workspace and its saving, held outside React. No React, no
// screen, no platform.
import type { Workspace } from "../types";

export type SessionPorts = {
  /** Counts words written; applied to every change. */
  track(before: Workspace | null, after: Workspace | null): Workspace | null;
  /** Writes the workspace to storage. Today: `saveWorkspace`. */
  save(w: Workspace): Promise<void>;
  /** Resolves "slow" once finishing has waited long enough. Today: a timer
   *  of `SAVE_WAIT` in App.tsx, started when finishing is asked for. */
  slow(): Promise<"slow">;
};

/** What a save tells, in this order: "saving" in the call, once it is
 *  queued (not for writing already stored); then "saved" (once stored) or
 *  "failed" (only while its writing is still the newest and not stored by an
 *  earlier save). */
export type SaveEvent =
  | { kind: "saving" }
  | { kind: "saved"; count: number }
  | { kind: "failed"; error: Error };

/** Newer writing found in storage. Called, it becomes what storage's next
 *  saves are checked against, and is given back as the writing to show in
 *  place of `shown`: at once, with nothing left to wait for. */
export type Newer = (shown: Workspace) => Workspace;
/** How taking over newer writing went: "later" if something here was unsaved
 *  or in the way, "current" if there was nothing newer. */
export type Adopted = "adopted" | "current" | "later";

/** Shows writing taken over in place of `before`: tells the listeners with
 *  `tell`, before it returns. */
export type Show = (
  tell: () => void,
  before: Workspace,
  after: Workspace,
) => void;

export interface Session {
  get(): Workspace | null;
  set(
    next: Workspace | null | ((w: Workspace | null) => Workspace | null),
  ): void;
  subscribe(listener: () => void): () => void;

  /** Holds an edit not made yet: typing that waits for a pause. `apply`
   *  makes it, with `set`. Until then the writing counts as unsaved; it is
   *  applied before any other change (`set`), by `flush`, and before every
   *  pass of finishing. Returns how to withdraw it once its owner applied
   *  it. */
  hold(apply: () => void): () => void;
  /** Applies every held edit now, for what reads the writing next. */
  flush(): void;
  /** Applies every held edit and runs the `beforeFinish` functions, for a
   *  last save as the page goes. False if one threw. */
  flushAll(): boolean;
  /** Whether something waits to be saved that isn't in the writing yet: a
   *  held edit, or what a `beforeFinish` function says it holds back. */
  waiting(): boolean;

  save(): Promise<boolean>;
  /**
   * Takes over newer writing stored by someone else (another tab), in place
   * of the writing here, once the saves before it are done. Only while
   * nothing here is unsaved (but for an `exchange` that wasn't saved), held or
   * waiting, and `ready` agrees: checked
   * before `read`, and again in the same step as the exchange, so nothing
   * typed meanwhile is lost. It isn't counted as words written. `show` tells
   * the listeners (`tell`), and must do so before it returns. Rejects, with
   * nothing changed, if the newer writing can't be read.
   */
  adopt(
    read: () => Promise<Newer | null>,
    ready?: () => boolean,
    show?: Show,
  ): Promise<Adopted>;
  /**
   * Puts `after`, worked out from `before` by something other than the
   * writer, in its place, and saves it. All in this call, so what is typed
   * next builds on it. Null, with nothing changed, unless `before` is still
   * the newest writing itself, stored, with nothing held or waiting, and
   * `ready` agrees. It isn't counted as words written.
   *
   * Resolves to whether it was saved. False doesn't mean that nothing of it is
   * stored: a save may leave out only the files another tab saved, and a later
   * one may have worked. It stays on the page as unsaved writing, told like
   * any failed save: going back could take away what was typed meanwhile. Until
   * it is saved, every further exchange is null; `adopt` may replace it as long
   * as nothing was typed since.
   *
   * The files changed in `after` are made from those in `before` (`{...d}`):
   * storage knows by them what this tab has read.
   */
  exchange(
    before: Workspace,
    after: Workspace,
    ready: () => boolean,
    show: Show,
  ): Promise<boolean> | null;
  /** The writing last saved. Any newer writing isn't saved yet. */
  stored(): Workspace | null;
  /** Whether the newest writing, or an edit held for it, isn't saved. */
  unsaved(): boolean;
  /** The end of the save queue: the newest save asked for. */
  saveQueue(): Promise<unknown>;
  /** How many saves have been asked for. */
  saveCount(): number;
  /** The message of the last failure told. */
  saveFailure(): string;
  onSave(listener: (event: SaveEvent) => void): () => void;

  /** Keeps track of a save to a file on disk until it ends. `saving`
   *  resolves to false if it failed. */
  trackFileSave(saving: Promise<boolean>, handle?: string): void;
  /** Saves to files on disk under way, each with the file's handle if it
   *  has one yet. */
  fileSaves(): ReadonlyMap<Promise<void>, string | undefined>;
  /** How many saves to files on disk have failed. */
  fileFailures(): number;
  /** Runs `flush` at the start of every pass of finishing. If it throws,
   *  that finishing is false. `waiting` says whether it holds something
   *  back now. */
  beforeFinish(flush: () => void, waiting?: () => boolean): () => void;
  /** Before the window closes or reloads: true once nothing is left to
   *  save; false if a save failed; "slow" once `ports.slow` answers first. */
  finishSaves(failures?: number): Promise<boolean | "slow">;
}

export function createSession(ports: SessionPorts): Session {
  let latest: Workspace | null = null;
  const listeners = new Set<() => void>();
  const tellChange = () => {
    for (const listener of [...listeners]) listener();
  };
  let saveQueue: Promise<unknown> = Promise.resolve();
  let stored: Workspace | null = null;
  /** Edits not made yet (`hold`). */
  const held = new Set<() => void>();
  const unsaved = () => latest !== stored || held.size > 0;
  /** Put in place by `exchange`: nothing in it is the writer's own. */
  let exchanged: Workspace | null = null;
  let saveFailure = "";
  // Each save is numbered as it is asked for (see `saved` in App.tsx).
  let saveCount = 0;
  const saveListeners = new Set<(event: SaveEvent) => void>();
  // A listener that throws never enters the save queue: the others are
  // still told, the save's result is storage's alone, and the error is
  // thrown again on its own, where the page's error handling sees it.
  const tell = (event: SaveEvent) => {
    for (const listener of [...saveListeners])
      try {
        listener(event);
      } catch (error) {
        queueMicrotask(() => {
          throw error;
        });
      }
  };
  /** Saves to files on disk that are under way, each with the file's handle
   *  if it has one yet. Only to wait for them before closing: each runs, and
   *  shows its own problem, by itself. `saving` resolves to false if it
   *  failed. */
  const fileSaves = new Map<Promise<void>, string | undefined>();
  let fileFailures = 0;
  const finishers = new Map<() => void, (() => boolean) | undefined>();
  /** Makes every held edit, each once. As in `tell`, one that throws doesn't
   *  stop the others, and is thrown again on its own. False if one threw. */
  const applyHeld = () => {
    let ok = true;
    for (const apply of [...held]) {
      held.delete(apply);
      try {
        apply();
      } catch (error) {
        ok = false;
        queueMicrotask(() => {
          throw error;
        });
      }
    }
    return ok;
  };
  let flushing = false;
  /** Makes the held edits and runs the functions registered with
   *  `beforeFinish`. False if one threw:
   *  what it was to store may not be stored, so that finishing fails. As in
   *  `tell`, the others still run and the error is thrown again on its own,
   *  outside the save queue. A function that finishes saves itself doesn't
   *  run them again: the run under way covers that pass. */
  const flush = () => {
    if (flushing) return true;
    flushing = true;
    let ok = applyHeld();
    try {
      for (const finisher of [...finishers.keys()])
        try {
          finisher();
        } catch (error) {
          ok = false;
          queueMicrotask(() => {
            throw error;
          });
        }
    } finally {
      flushing = false;
    }
    return ok;
  };
  /** Finishes every save, also of what is written meanwhile: first in the
   *  app, then of files on disk. False if one failed, which is shown. */
  async function saveAll(failures = fileFailures) {
    for (;;) {
      if (!flush()) return false;
      if (fileFailures !== failures) return false;
      if (unsaved()) {
        const saves = saveQueue;
        await saves;
        if (!unsaved() || saveQueue !== saves) continue;
        const tried = latest;
        // Failed with nothing newer, typing held meanwhile included: that
        // finishing fails. Newer writing goes on to a pass of its own.
        if (!(await session.save()) && latest === tried && !held.size)
          return false;
      } else if (!fileSaves.size) return true;
      else await Promise.all(fileSaves.keys());
    }
  }
  const session: Session = {
    get: () => latest,
    // Every change is made here, at once and only once, then told: what saves
    // or checks the writing sees a change before the page has rendered it.
    set(next) {
      // A held edit is older than this change: made first, so this one
      // builds on it.
      applyHeld();
      latest = ports.track(
        latest,
        typeof next === "function" ? next(latest) : next,
      );
      tellChange();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /**
     * Saves the newest writing once the saves before it are done, so an older
     * save never lands last. Resolves to whether it worked. A newer change has
     * a save of its own, which shows how it went.
     */
    hold(apply) {
      held.add(apply);
      return () => {
        held.delete(apply);
      };
    },
    flush: () => {
      applyHeld();
    },
    flushAll: () => flush(),
    waiting: () =>
      held.size > 0 || [...finishers.values()].some((waiting) => waiting?.()),
    save(): Promise<boolean> {
      const snapshot = latest;
      if (!snapshot) return Promise.resolve(true);
      const count = ++saveCount;
      const done = saveQueue
        .then(() => ports.save(snapshot))
        .then(
          () => {
            stored = snapshot;
            tell({ kind: "saved", count });
            return true;
          },
          (e: Error) => {
            // An earlier save of this same writing may have stored it.
            // Typing held meanwhile is newer writing, with a save of its own.
            if (latest === snapshot && !held.size && unsaved()) {
              saveFailure = e.message;
              tell({ kind: "failed", error: e });
            }
            return false;
          },
        );
      saveQueue = done;
      // Told once queued, so a save asked for by a listener queues after it.
      // Writing already stored isn't told: if this save fails, nothing is.
      if (snapshot !== stored) tell({ kind: "saving" });
      return done;
    },
    adopt(read, ready = () => true, show = (tell) => tell()) {
      // A save asked for since holds the writing from before: it goes first.
      const count = saveCount;
      const free = () =>
        ready() &&
        latest !== null &&
        (!unsaved() || latest === exchanged) &&
        !session.waiting() &&
        saveCount === count;
      const done = saveQueue.then(async (): Promise<Adopted> => {
        if (!free()) return "later";
        const newer = await read();
        if (!newer) return "current";
        if (!free()) return "later";
        const before = latest!;
        const failed = before !== stored;
        const after = (latest = stored = newer(before));
        show(tellChange, before, after);
        // What wasn't saved is gone, and nothing is unsaved any more.
        if (failed) tell({ kind: "saved", count });
        return "adopted";
      });
      saveQueue = done.catch(() => {});
      return done;
    },
    exchange(before, after, ready, show) {
      if (!ready() || latest !== before || unsaved() || session.waiting())
        return null;
      latest = exchanged = after;
      // Queued first: whatever `show` does, this writing is saved.
      const saved = session.save();
      show(tellChange, before, after);
      return saved;
    },
    stored: () => stored,
    unsaved,
    saveQueue: () => saveQueue,
    saveCount: () => saveCount,
    saveFailure: () => saveFailure,
    onSave(listener) {
      saveListeners.add(listener);
      return () => {
        saveListeners.delete(listener);
      };
    },
    trackFileSave(saving, handle) {
      const done = saving
        .catch(() => false)
        .then((worked) => {
          if (!worked) fileFailures++;
          fileSaves.delete(done);
        });
      fileSaves.set(done, handle);
    },
    fileSaves: () => fileSaves,
    fileFailures: () => fileFailures,
    beforeFinish(finisher, waiting) {
      finishers.set(finisher, waiting);
      return () => {
        finishers.delete(finisher);
      };
    },
    /**
     * Before the window closes or reloads: true once nothing is left to save,
     * checked as it resolves; false if a save failed. A save may never finish
     * (a network drive that stopped answering), so this gives up waiting with
     * "slow". The saves themselves go on.
     */
    finishSaves: (failures) => Promise.race([saveAll(failures), ports.slow()]),
  };
  return session;
}
