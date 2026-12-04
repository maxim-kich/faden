// The desktop app's automatic backups (desktop/backups.js): the writing as
// one ordinary backup, the same as Back up downloads, in the data folder, so
// it can be restored without the app's database. Written every so often while
// the writing changes, and as the window closes. A backup that fails never
// gets in the way of saving; one that keeps failing is shown in Settings →
// Storage and backup.
import { useSyncExternalStore } from "react";
import { desktop } from "../desktop";

const EVERY = 10 * 60 * 1000;
/** Failures in a row before Settings says so. */
const SHOWN_AFTER = 3;
/** Why none is written in a session that saves the old way: shown at once. */
const SAVED_AS_BEFORE =
  "your writing couldn’t be moved to Faden’s new storage, so this session saves it the old way";
/** Closing waits this long for a backup at most; the backup goes on. */
const CLOSE_WAIT = 5000;

/** Why backups keep failing, until one is written again; for Settings. */
let failing: string | null = null;
const listeners = new Set<() => void>();
function noteAutomaticBackup(error: string | null) {
  if (failing === error) return;
  failing = error;
  listeners.forEach((notify) => notify());
}
export const useAutomaticBackupProblem = () =>
  useSyncExternalStore(
    (notify) => (listeners.add(notify), () => void listeners.delete(notify)),
    () => failing,
  );

export function automaticBackups(
  current: () => object | null,
  {
    bridge = desktop,
    every = EVERY,
    closeWait = CLOSE_WAIT,
    note = noteAutomaticBackup,
  } = {},
) {
  if (!bridge) return { now: async () => {}, stop: () => {} };
  /** The writing last backed up. The first backup of a session is written
   *  only if it differs from the newest one there (desktop/backups.js). */
  let last: object | null = null;
  let failures = 0;
  let running: Promise<void> | null = null;
  const backup = async () => {
    const w = current();
    if (!w || w === last) return;
    try {
      if (
        (await bridge.writeBackup(JSON.stringify(w, null, 2))) ===
        "saved the old way"
      )
        return note(SAVED_AS_BEFORE);
      last = w;
      failures = 0;
      note(null);
    } catch (e) {
      if (++failures >= SHOWN_AFTER)
        note(e instanceof Error ? e.message : String(e));
    }
  };
  const run = () => (running ??= backup().finally(() => (running = null)));
  const timer = setInterval(run, every);
  return {
    /** A backup now, if the writing changed; resolves within CLOSE_WAIT. */
    now: () =>
      Promise.race([
        running ? running.then(run) : run(),
        new Promise<void>((resolve) => setTimeout(resolve, closeWait)),
      ]),
    stop: () => clearInterval(timer),
  };
}
