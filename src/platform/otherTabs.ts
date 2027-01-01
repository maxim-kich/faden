// Keeps this tab up with what another tab or window saves: once nothing here
// is unsaved, it takes that writing over, without a reload.
import { afterPause } from "../core/pause";
import type { Adopted, Newer, Session } from "../core/session";
import { savedElsewhere } from "./storage";

/** Tells the other tabs that this one saved. A tab running an older version
 *  tells nothing: what it saved is found on coming back to this tab. */
const CHANNEL = "faden-saved";
/** For what stores a new save id without a save (`hasBatch`, storage.ts). This
 *  tab hears it too, and finds nothing newer. */
export function tellOtherTabs() {
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage(null);
  channel.close();
}
const clock = {
  now: () => performance.now(),
  set: (run: () => void, ms: number) => setTimeout(run, ms),
  clear: (timer: unknown) => clearTimeout(timer as number),
};
/** How long after the last save of another tab one without the focus takes
 *  it over, in ms: reading everything after each pause in typing there would
 *  be work nobody sees. */
const QUIET = 2000;

type Adopt = Parameters<Session["adopt"]>;
type Options = {
  /** Loads what `show` needs, before any save has to wait for it. */
  prepare: () => Promise<void>;
  read: () => Promise<Newer | null>;
  ready: NonNullable<Adopt[1]>;
  /** `deletedOn`: of the files that go, where that was if not in a tab here. */
  show: (
    ...change: [
      ...Parameters<NonNullable<Adopt[2]>>,
      deletedOn?: ReadonlyMap<string, string>,
    ]
  ) => void;
  /** Newer writing is stored that this tab can't take over (saved by a newer
   *  version, or damaged), while it has nothing unsaved itself. */
  behind: () => void;
};

/** The page in this tab: what else changes the writing shows it the same way
 *  (sync, src/syncWriting.ts). */
let page: Page | null = null;
export type Page = Pick<Options, "prepare" | "ready" | "show">;
export const pageHere = () => page;
/** Done each time after newer writing was read and before it is taken over. */
const readers = new Set<() => Promise<void>>();
export function onRead(run: () => Promise<void>) {
  readers.add(run);
  return () => void readers.delete(run);
}

/** Watches for writing saved by other tabs. Returns how to stop. */
export function watchOtherTabs(session: Session, options: Options) {
  const { prepare, ready, show, behind } = options;
  page = options;
  const read = async () => {
    const newer = await options.read();
    if (newer) await Promise.all([...readers].map((run) => run()));
    return newer;
  };
  const channel = new BroadcastChannel(CHANNEL);
  /** The writing the other tabs know of: told to them, or taken from them. */
  let told: unknown = null;
  /** Something here was in the way of taking over. */
  let waiting = false;
  let stopped = false;

  async function takeOver() {
    await prepare();
    const result: Adopted | "failed" = await session
      .adopt(read, ready, show)
      .catch(() => "failed" as const);
    if (stopped) return;
    if (result === "adopted") told = session.stored();
    waiting = result === "later";
    // Unsaved writing keeps it waiting until it is saved (below); anything
    // else in the way (an open dialog, say) goes without a word.
    if (waiting && !session.unsaved()) again.changed();
    if (result !== "failed" || document.visibilityState !== "visible") return;
    const shown = session.get()?.activeId;
    if ((await savedElsewhere(shown).catch(() => false)) && !session.unsaved())
      behind();
  }
  const again = afterPause(takeOver, clock);
  const quiet = afterPause(takeOver, clock, {
    pause: QUIET,
    longest: Infinity,
  });
  const back = () => {
    if (document.visibilityState === "visible") takeOver();
  };
  channel.onmessage = () => {
    // The tab the writer is in may be typed in next: at once.
    if (document.visibilityState === "visible" && document.hasFocus())
      takeOver();
    else quiet.changed();
  };
  const stopSaves = session.onSave((event) => {
    if (event.kind !== "saved") return;
    if (session.stored() !== told) {
      told = session.stored();
      channel.postMessage(null);
    }
    if (waiting && !session.unsaved()) takeOver();
  });
  document.addEventListener("visibilitychange", back);
  window.addEventListener("focus", back);
  // Saved there before this was listening.
  void read()
    .catch(() => null)
    .then((newer) => (newer ? takeOver() : undefined));
  return () => {
    stopped = true;
    page = null;
    again.cancel();
    quiet.cancel();
    stopSaves();
    channel.close();
    document.removeEventListener("visibilitychange", back);
    window.removeEventListener("focus", back);
  };
}
