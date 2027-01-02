// Keeps what the screens are told of sync up to date, and takes their answers
// (core/sync/news.ts). It loads with the driver, which starts a round after each
// answer.
import type { End } from "../../core/sync/sending";
import {
  newsOf,
  questionOf,
  says,
  type Answers,
  type Kept,
  type SyncNews,
} from "../../core/sync/news";
import { isUndecided } from "../../core/sync/notes";
import { roundAfter, type Round } from "../../core/sync/rounds";
import { forSync } from "../../core/account/kept";
import type { Workspace } from "../../types";
import { signedInHere } from "../account/start";
import { onKeptChange, readStore } from "../account/store";
import { checkNow, onChecked } from "../account/watch";
import { onSending, sending, sendNow, type Sending } from "./driver";
import {
  answerDeletions,
  answerJoin,
  closeJoined,
  forgetLater,
  leaveOff,
  onNotesChange,
  openNews,
  putOff,
  startSending,
  switchSending,
} from "./notes";

export type Around = {
  /** The writing as it was last saved. */
  stored(): Workspace | null;
  /** Calls `tell` after each save of the writing here. */
  onSaved(tell: () => void): () => void;
  now(): number;
  /** An id for the copy of the writing from before joining. */
  newCopyId(): string;
};
/** Calls `tell` each time the news are others. Null: nobody is signed in with
 *  keys that work, or nothing is known yet. */
export function keepTelling(
  { stored, onSaved, now: time, newCopyId }: Around,
  tell: (news: SyncNews | null) => void,
) {
  type Who = { set: string; account: string; device: string };
  let who: Who | null = null;
  let kept: Kept | null = null;
  let end: End | null = null;
  /** The last round that said something. Its end counts from the next look on,
   *  if it is about who is signed in then. */
  let last: (Pick<Sending, "by"> & { end: End }) | null = null;
  /** The same of all rounds, for how it goes: what has to be asked or helped is
   *  `last`. `round`: how they went so far; `now`: the one under way. */
  let went: {
    round: Round | null;
    now?: Round;
    is?: End["is"];
    by?: Sending["by"];
    left: Sending["left"];
  } | null = null;
  const isBy = (by: Sending["by"], who: Omit<Who, "account"> | null) =>
    by?.set === who?.set && by?.device === who?.device;
  let told = "null";
  /** The question that the writer sees. An answer is to that one, also if
   *  another one is about to be told. */
  let asked: ReturnType<typeof questionOf> = null;
  const show = () => {
    const docs = stored()?.docs ?? [];
    const news =
      who &&
      kept &&
      newsOf(kept, who.device, end, docs, went?.now ?? went?.round, went?.left);
    asked = who && kept && questionOf(kept, who.device, end);
    const now = JSON.stringify(news);
    if (now === told) return;
    told = now;
    tell(news);
  };

  /** The sign-in and keys the server was asked about: whoever watches the keys
   *  asks it again. */
  let checked = "";
  let turn = 0;
  let isOver = false;
  let looking: Promise<void>;
  const look = (isEnd = false) => (looking = lookNow(++turn, isEnd));
  /** `isEnd`: because a round has just ended here. */
  async function lookNow(mine: number, isEnd: boolean): Promise<void> {
    // Signing out may have deleted the database: reading would make it anew.
    const all = signedInHere() ? await readStore() : null;
    const isRead = typeof all === "object" && all !== null;
    const session = isRead ? all.session : null;
    const keys = isRead ? forSync(all) : null;
    const now =
      session && keys?.is === "ok"
        ? { set: keys.set, account: keys.account, device: session.device }
        : null;
    const found = now && (await openNews(now.set, now.account));
    if (mine !== turn) return isOver ? undefined : looking;
    const isOn = typeof found?.about === "object" && found.about.on;
    // That was said of something else.
    if (!isBy(last?.by, now) || !isOn) last = null;
    if (!isOn || (went?.by && !isBy(went.by, now))) went = null;
    end = last?.end ?? null;
    who = now;
    kept = found;
    show();
    // `onChecked` has the answer.
    const these = `${who?.device} ${who?.set}`;
    if (who && found && isUndecided(found) && these !== checked) {
      checked = these;
      void checkNow();
    }
    // The question is over. The same one another day is a new one. Not by an
    // end from before: another tab may have asked since.
    const isDone = end?.is === "done" || end?.is === "full";
    if (isEnd && who && kept?.later && isDone) await forgetLater(who.set);
  }
  // What can't be read now is read after the next change.
  const again = () => void look().catch(() => {});

  /** Stores an answer, if there is still somebody to give it. */
  const answer = async (store: (who: Who) => Promise<boolean>) => {
    const isStored = !!who && (await store(who));
    await look().catch(() => {});
    return isStored;
  };
  const switchTo = (on: boolean) => () =>
    answer(
      async ({ set, account }) =>
        typeof (await switchSending(set, account, on)) === "object",
    );
  const answers: Answers = {
    join: () =>
      answer(
        async ({ set }) => asked?.is === "join" && answerJoin(set, newCopyId()),
      ),
    deletions: (is) =>
      answer(async ({ set }) => {
        if (asked?.is !== "many-deleted") return false;
        const { upTo, restored } = asked;
        return answerDeletions(set, { upTo, restored, is });
      }),
    later: () =>
      answer(async ({ set, device }) => {
        return !!asked && putOff(set, { question: asked, device });
      }),
    closeJoined: () => answer(({ set }) => closeJoined(set)),
    leaveOff: () => answer(({ account }) => leaveOff(account)),
    switchOn: switchTo(true),
    switchOff: switchTo(false),
    tryAgain: sendNow,
  };

  const stops = [
    onSaved(show),
    onNotesChange(again),
    onKeptChange(again),
    // Sync goes on by itself once the keys are ready, and only on the server's
    // word: an account that was just deleted may have keys here still.
    onChecked((found) => {
      if (!who || !kept || !isUndecided(kept)) return;
      if (found.is === "ok" && found.keys === "ready")
        void startSending(who.set, who.account).catch(() => {});
    }),
    onSending(() => {
      const said = sending();
      if (!said) return;
      const { is, by, left } = said;
      if (is.is === "sending") {
        went = { round: null, ...went, now: is, by, left };
        return again();
      }
      const round = roundAfter(went?.round ?? null, is, went?.is, time());
      went =
        round === "same"
          ? { round: null, ...went, is: is.is, by, left }
          : { round, is: is.is, by, left };
      if (says(is)) last = { end: is, by };
      look(says(is)).catch(() => {});
    }),
  ];
  again();
  return {
    answers,
    stop() {
      isOver = true;
      turn++;
      stops.forEach((stop) => stop());
    },
  };
}
