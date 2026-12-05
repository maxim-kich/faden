// The newest workspace, held outside React. No React, no screen, no platform.
import type { Workspace } from "../types";

export type SessionPorts = {
  /** Counts words written; applied to every change. */
  track(before: Workspace | null, after: Workspace | null): Workspace | null;
};

export interface Session {
  get(): Workspace | null;
  set(
    next: Workspace | null | ((w: Workspace | null) => Workspace | null),
  ): void;
  subscribe(listener: () => void): () => void;
}

export function createSession(ports: SessionPorts): Session {
  let latest: Workspace | null = null;
  const listeners = new Set<() => void>();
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
  };
}
