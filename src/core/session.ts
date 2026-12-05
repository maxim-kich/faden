// The newest workspace and its saving, held outside React. No React, no
// screen, no platform.
import type { Workspace } from "../types";

export type SessionPorts = {
  /** Counts words written; applied to every change. */
  track(before: Workspace | null, after: Workspace | null): Workspace | null;
  /** Writes the workspace to storage. Today: `saveWorkspace`. */
  save(w: Workspace): Promise<void>;
};

/** What a save tells, in this order: "saving" in the call, once it is
 *  queued; then "saved" (once stored) or "failed" (only while its writing is
 *  still the newest). */
export type SaveEvent =
  | { kind: "saving" }
  | { kind: "saved"; count: number }
  | { kind: "failed"; error: Error };

export interface Session {
  get(): Workspace | null;
  set(
    next: Workspace | null | ((w: Workspace | null) => Workspace | null),
  ): void;
  subscribe(listener: () => void): () => void;

  save(): Promise<boolean>;
  /** The writing last saved. Any newer writing isn't saved yet. */
  stored(): Workspace | null;
  unsaved(): boolean;
  /** The end of the save queue: the newest save asked for. */
  saveQueue(): Promise<unknown>;
  /** How many saves have been asked for. */
  saveCount(): number;
  /** The message of the last failure told. */
  saveFailure(): string;
  onSave(listener: (event: SaveEvent) => void): () => void;
}

export function createSession(ports: SessionPorts): Session {
  let latest: Workspace | null = null;
  const listeners = new Set<() => void>();
  let saveQueue: Promise<unknown> = Promise.resolve();
  let stored: Workspace | null = null;
  const unsaved = () => latest !== stored;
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
  return {
    get: () => latest,
    // Every change is made here, at once and only once, then told: what saves
    // or checks the writing sees a change before the page has rendered it.
    set(next) {
      latest = ports.track(
        latest,
        typeof next === "function" ? next(latest) : next,
      );
      for (const listener of [...listeners]) listener();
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
            if (latest === snapshot) {
              saveFailure = e.message;
              tell({ kind: "failed", error: e });
            }
            return false;
          },
        );
      saveQueue = done;
      // Told once queued, so a save asked for by a listener queues after it.
      tell({ kind: "saving" });
      return done;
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
  };
}
