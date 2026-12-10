// Closing the desktop app's window: every save is finished first, and the
// writer is asked whether to close anyway if one takes too long.
import { desktop } from "../desktop";
import type { Session } from "../core/session";
import type { Workspace } from "../types";

/** What the page knows about closing, kept for leaving.ts as well. */
type Closing = {
  /** What the writer agreed to leave unfinished by closing anyway: kept
   *  only once the page agrees to close, until it is asked to close again. */
  leaving: {
    workspace: Workspace | null;
    files: Set<Promise<void>>;
  } | null;
  /** The failed saves to files on disk when the page agreed to close: one
   *  more before the window unloads keeps it open. */
  closedAt: number | null;
};
const states = new WeakMap<Session, Closing>();
const closingOf = (session: Session) => {
  let state = states.get(session);
  if (!state) states.set(session, (state = { leaving: null, closedAt: null }));
  return state;
};

/** Whether leaving the page now would lose what the writer didn't agree to
 *  leave unsaved, or a save to a file on disk failed since the page agreed
 *  to close: `beforeunload` then asks to stay. Typing that waits for a pause,
 *  or a Settings edit held back, is unsaved too. */
export function leavingLoses(session: Session) {
  const { leaving: left, closedAt } = closingOf(session);
  return (
    session.waiting() ||
    (closedAt !== null && session.fileFailures() !== closedAt) ||
    (session.unsaved() && session.get() !== left?.workspace) ||
    [...session.fileSaves().keys()].some((f) => !left?.files.has(f))
  );
}

/**
 * Finishes every save when the desktop app asks to close its window, then
 * lets it close or keeps it open. `backups` is the desktop app's automatic
 * backups, which make one more as it closes. Returns how to stop.
 */
export function watchClose(
  session: Session,
  backups: Promise<void | { now(): Promise<void> }> | null,
) {
  const state = closingOf(session);
  let closing = false;
  async function closeWindow() {
    if (closing) return;
    closing = true;
    // Closing again once the window didn't unload: a save that failed since
    // the page agreed keeps it open.
    const since = state.closedAt ?? undefined;
    state.closedAt = state.leaving = null;
    /** What the writer was last asked to leave unsaved. */
    let left: Closing["leaving"] = null;
    /** Whether the writer chooses to close with saves unfinished. */
    const askToClose = () => {
      left = {
        workspace: session.get(),
        files: new Set(session.fileSaves().keys()),
      };
      return desktop!.askToClose(session.unsaved(), [
        ...session.fileSaves().values(),
      ]);
    };
    try {
      let done = await session.finishSaves(since);
      /** The writer chose to close with saves unfinished. */
      let anyway = done === "slow" && (await askToClose());
      let close = false;
      if (done === true || anyway) {
        // Never in the way of closing: it waits a few seconds at most. Then
        // the last word: what was begun meanwhile is saved first (unless the
        // writer chose to leave saves unfinished), and a save that failed
        // since keeps the window open.
        const failures = session.fileFailures();
        await (await backups)?.now();
        if (!anyway) {
          done = await session.finishSaves(failures);
          anyway = done === "slow" && (await askToClose());
        }
        close = anyway ? session.fileFailures() === failures : done === true;
      }
      if (close) {
        // Asked only when the writer then chose to close anyway.
        state.leaving = left;
        state.closedAt = session.fileFailures();
        desktop!.confirmClose();
      } else desktop!.stayOpen();
    } finally {
      closing = false;
    }
  }
  return desktop?.onBeforeClose(closeWindow);
}
