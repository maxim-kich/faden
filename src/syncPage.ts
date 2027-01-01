// How sync changes the writing on the page: as when another tab's is taken over,
// and saved by the app's own save. It knows nothing of sync itself
// (`Taking` there says what is expected of it).
import type { Newer, Session } from "./core/session";
import type { Page } from "./platform/otherTabs";
import type { Workspace } from "./types";
import { asBatch, type BatchId } from "./workspace";

/** For how long nothing was typed before the writing may change, in ms, and how
 *  long it waits for that. */
const PAUSE = 3000;
const LONGEST = 20_000;

type Shown = NonNullable<Parameters<Session["adopt"]>[2]>;
type Around = {
  session: Session;
  page(): Page | null;
  /** The writing another tab saved, if there is newer. */
  newer(): Promise<Newer | null>;
  pause?: number;
};
export function changesPage(around: Around) {
  const { session, page, newer, pause = PAUSE } = around;
  let typed = -Infinity;
  let isOurs = false;
  let isStopped = false;
  const now = () => performance.now();
  const unsubscribe = session.subscribe(() => {
    if (!isOurs) typed = now();
  });

  const stop = () => {
    isStopped = true;
    unsubscribe();
  };

  const quiet = async () => {
    const start = now();
    while (!isStopped) {
      const left = typed + pause - now();
      if (left <= 0 && !session.waiting()) return true;
      if (now() - start >= LONGEST) return false;
      await new Promise((done) => setTimeout(done, Math.max(left, 200)));
    }
    return false;
  };

  /** What is on the page isn't all stored, or not on the page yet. */
  const isUnsaved = () => session.unsaved() || session.waiting();

  const write = async (
    before: Workspace,
    after: Workspace,
    /** Which batch it is: its id is stored with `after`, all of it or nothing,
     *  also if that is saved later, with what was typed meanwhile. */
    batch: BatchId,
    /** The files another device deleted, and in words where. */
    deletedOn?: ReadonlyMap<string, string>,
  ): Promise<"stored" | "busy" | "behind" | "no-room"> => {
    const here = page();
    if (!here) return "busy";
    await here.prepare();
    // Signed out meanwhile, or the page is gone.
    if (isStopped || page() !== here) return "busy";
    const show = (...change: Parameters<Shown>) => {
      isOurs = true;
      try {
        here.show(...change, deletedOn);
      } finally {
        isOurs = false;
      }
    };
    const next = asBatch(after, batch);
    const saved = session.exchange(before, next, here.ready, show);
    if (!saved) return "busy";
    if (await saved) return "stored";
    // Back to what is stored: another tab's writing, or what was here.
    let isBehind = false;
    const back = await session
      .adopt(
        async () => {
          const theirs = await newer();
          isBehind = !!theirs;
          if (theirs) return theirs;
          return session.stored() === before ? () => before : null;
        },
        here.ready,
        show,
      )
      .catch(() => "later" as const);
    // "current": another save of it went through, or another tab's writing was
    // taken over already. "later": typed in meanwhile, it stays on the page. The
    // notes go on expecting it, and the next round finds out what was saved.
    return isBehind || back !== "adopted" ? "behind" : "no-room";
  };
  return { quiet, isUnsaved, write, stop };
}
