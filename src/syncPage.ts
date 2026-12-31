// How sync changes the writing on the page: as when another tab's is taken over,
// and saved by the app's own save. It knows nothing of sync itself
// (`Taking` there says what is expected of it).
import type { Newer, Session } from "./core/session";
import type { Workspace } from "./types";
import { workspaceSave } from "./workspace";

/** For how long nothing was typed before the writing may change, in ms, and how
 *  long it waits for that. */
const PAUSE = 3000;
const LONGEST = 20_000;

/** The page, as platform/otherTabs.ts has it. */
type Page = {
  prepare(): Promise<void>;
  ready: NonNullable<Parameters<Session["adopt"]>[1]>;
  show: NonNullable<Parameters<Session["adopt"]>[2]>;
};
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
  const now = () => performance.now();
  const stop = session.subscribe(() => {
    if (!isOurs) typed = now();
  });

  const quiet = async () => {
    const start = now();
    for (;;) {
      const left = typed + pause - now();
      if (left <= 0 && !session.waiting()) return true;
      if (now() - start >= LONGEST) return false;
      await new Promise((done) => setTimeout(done, Math.max(left, 200)));
    }
  };

  const write = async (
    before: Workspace,
    after: Workspace,
  ): Promise<"stored" | "busy" | "behind" | "no-room"> => {
    const here = page();
    if (!here) return "busy";
    await here.prepare();
    const show: Page["show"] = (...change) => {
      isOurs = true;
      try {
        here.show(...change);
      } finally {
        isOurs = false;
      }
    };
    // All of it is stored or nothing: by one file of a batch that is there, the
    // notes would take the others for stored too.
    const was = new Set(before.docs);
    const docs = after.docs.map((doc) =>
      was.has(doc) ? doc : workspaceSave({ ...doc }),
    );
    const next: Workspace = { ...after, docs };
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
    // Another save of it went through.
    if (back === "current") return "stored";
    // Typed in meanwhile, it stays on the page, and the notes go on expecting
    // it: whether it was saved is found out by the next round.
    return isBehind || back === "later" ? "behind" : "no-room";
  };
  return { quiet, write, stop };
}
