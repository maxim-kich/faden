// Keeps sending while Faden is open: starts the rounds (round.ts) when there is
// something new, one at a time, and says how it stands. While this tab isn't
// seen it only sends what it has, and asks for nothing. What it needs of the
// writing it is given, and it writes none.
//
// It loads only once somebody signed in here (src/syncWriting.ts). Without
// sending switched on, a round ends before anything is asked or stored.
import { afterPause, type Clock } from "../../core/pause";
import type { End, Why } from "../../core/sync/sending";
import { countSent } from "../../core/sync/rounds";
import { AFTER_SAVE, whenToSend } from "../../core/sync/when";
import { deviceName } from "../../core/account/answers";
import type { Workspace } from "../../types";
import { onKeptChange } from "../account/store";
import { checkNow } from "../account/watch";
import { askOnly } from "./ask";
import { forgetEarlier, onNotesChange, sparedHere } from "./notes";
import {
  alone,
  begin,
  nobodySends,
  sendRound,
  type Here,
  type Sender,
} from "./round";

export type Sending = {
  /** How the last round ended, or that one is under way. */
  is: End | { is: "sending"; sent?: number; of?: number };
  /** Who was signed in in that round. Somebody else may be by now. */
  by?: Sender;
  /** Files and versions that don't go for now, by the keys of the rules. */
  left: ReadonlyMap<string, Why>;
};
let shown: Sending | null = null;
const listeners = new Set<() => void>();
/** Null before the first round. */
export const sending = () => shown;
export function onSending(tell: () => void) {
  listeners.add(tell);
  return () => void listeners.delete(tell);
}

export type Around = Omit<Here, "device" | "spare"> & {
  /** These versions stay whole from now on, by their ids; "all" while that
   *  isn't known. */
  spare(ids: readonly string[] | "all"): void;
  /** Calls `tell` after each save of the writing here. */
  onSaved(tell: () => void): () => void;
  /** How many days this device keeps automatic versions. */
  days(): number;
  /** Calls `look` before this tab takes over what another one saved: it may
   *  bring versions that have to stay whole. */
  onRead(look: () => Promise<void>): () => void;
};
let atOnce: (() => void) | null = null;
/** A round at once, for the writer who asks for it. */
export const sendNow = () => atOnce?.();

/** How often it is told how far a round is, in ms. One that is over before is
 *  not told of, unless new files go. */
const TELLS = 1000;
/** How often it is told that all is as it was, or that it is another tab's
 *  turn. */
const SAME = 60_000;
/** After this tab was left, what is still saved is sent at once for so long. */
const LEAVING = 10_000;
/** Two tabs that are seen take turns at least so far apart. */
const TURNS = 3000;
/** Out of sight, it waits no longer than that for another try. */
const TRIES = 60_000;
/** So often everything is looked through, though nothing is new. */
const LOOKS = 5 * 60_000;
/** For how long it is looked up which versions stay whole, in ms. */
const LOOK_LASTS = 3000;
const timers: Omit<Clock, "now"> = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (timer) => clearTimeout(timer as number),
};

/** Sends until it is stopped. */
export function keepSending(around: Around, { set, clear } = timers) {
  const { now, stored } = around;
  /** All that stay whole: more come while Faden is open, and none goes. */
  const whole = new Set<string>();
  let isKnown = false;
  const spare = (ids: readonly string[]) => {
    for (const id of ids) whole.add(id);
    if (isKnown) around.spare([...whole]);
  };
  const isSeen = () => document.visibilityState === "visible";
  const when = whenToSend();
  const { taking } = around;
  const here: Here = {
    ...around,
    spare,
    taking: taking && {
      ...taking,
      // Nobody types where nobody looks, and there may be little time.
      quiet: async () => (!isSeen() && !taking.isUnsaved()) || taking.quiet(),
      async write(...change) {
        isTaking = true;
        const how = await taking
          .write(...change)
          .finally(() => (isTaking = false));
        // More may follow: somebody writes on the other device.
        if (how === "stored") when.cameIn(now());
        return how;
      },
    },
    device: deviceName(navigator.userAgent, navigator.maxTouchPoints),
  };
  let memory = begin();
  /** What comes in is being saved. */
  let isTaking = false;
  let running = false;
  let over = false;
  let timer: unknown = null;
  let due: number | null = null;
  /** The writing the server has all of. */
  let sent: Workspace | null = null;
  const isUnsent = () => stored() !== sent;
  /** The next round sends whatever isn't sent. Else one that comes for asking
   *  leaves what was just written to its own time. */
  let isAll = true;
  /** When all was last looked through with nothing to do. Since then it is
   *  enough to ask. */
  let looked: number | null = null;
  /** When this tab was left. Null if it is seen, or never was. */
  let leftAt: number | null = null;
  let wasSeen = isSeen();
  const isLeaving = () => {
    const ago = leftAt === null ? Infinity : now() - leftAt;
    return ago >= 0 && ago < LEAVING;
  };
  /** Faden came to the front or online during a round. */
  let isBack = false;
  let toldAt = -Infinity;
  /** Since when it is another tab's turn. */
  let othersSince: number | null = null;
  /** Waits for the other tab to end its round. */
  let turn: AbortController | null = null;
  let lookedBack = false;
  /** What changed during a round besides the writing: see `other`. */
  let switched: boolean | null = null;

  /** A round at `at`, or before if one is due before. */
  const plan = (at: number | null) => {
    if (at !== null) due = Math.min(due ?? Infinity, at);
    if (timer !== null) clear(timer);
    timer = null;
    if (over || running || due === null) return;
    // Out of sight only what isn't sent goes. The rest comes once it is seen.
    if (!isSeen() && !(wasSeen && isUnsent() && due <= now() + TRIES)) return;
    timer = set(() => void round(), Math.max(0, due - now()));
  };
  const tell = (is: Sending["is"], by?: Sender) => {
    shown = { is, by, left: memory.left.all() };
    toldAt = now();
    for (const listener of [...listeners]) listener();
  };

  async function round() {
    if (timer !== null) clear(timer);
    due = timer = null;
    const writing = stored();
    const isNew = writing !== sent;
    if (!writing || (!isNew && !taking)) return;
    const holds = isNew && !isAll && saves.waiting();
    const sends = isNew && !holds;
    isAll = false;
    running = true;
    isBack = false;
    when.began(now());
    // Another sign-in begins another one.
    const mine = memory;
    let beat: unknown;
    /** How far it is, and again while the server lacks files. */
    const tellOn = (isFirst = false) => {
      if (over) return;
      const { notes, left, by } = mine;
      const docs = stored()?.docs ?? [];
      const count = notes && countSent(docs, notes.progress, left.all());
      // Changes are on the server before anybody has read that they go.
      const isLong = isFirst
        ? !sent && othersSince === null
        : shown?.is.is !== "sending";
      if (count || isLong) tell({ is: "sending", ...count }, by);
      beat = set(tellOn, TELLS);
    };
    // Only asking what is new needn't be told.
    if (sends) tellOn(true);
    const isLate = looked === null || Math.abs(now() - looked) >= LOOKS;
    let end: End | null = sends || isLate ? null : await askOnly(mine);
    if (!end) {
      const { notes } = mine;
      // What a round doesn't expect is no reason to hammer at it.
      end = await sendRound({ ...here, holds }, mine).catch(
        () => ({ is: "not-available" }) as const,
      );
      // If it stored something, more may be to note: what was just sent is on
      // the list, too.
      const isSame = !!notes && mine.notes === notes;
      looked = end.is === "done" && isSame ? now() : null;
    }
    clear(beat);
    if (over) return;
    if (end.is === "done" && !holds) {
      sent = writing;
      // Before the next round, which would find the lock held.
      if (!lookedBack) await forget(writing).catch(() => {});
      lookedBack = true;
    }
    // What that one sent may get its name cleared here.
    if (end.is === "elsewhere") void lookUp();
    running = false;
    if (over) return;
    // Which keys are right is found out there; it tells if any changed.
    if (end.is === "other-keys" || end.is === "unconfirmed") void checkNow();
    let next = when.ended(end, now(), !!taking);
    // It may have failed for what is over by now: a phone breaks off what is
    // under way as it is put away.
    const isOver =
      isBack && isSeen() && /^(no-answer|not-available)$/.test(end.is);
    if (isOver) next = when.back(now(), true);
    // What came during the round waits as long as the round says.
    const isMore = isUnsent() && due !== null;
    // What is due has waited as long as it may, also if the saves go on.
    isAll ||= isMore || end.is === "again";
    due = isMore ? when.toSend(now()) : null;
    const wasOthers = othersSince !== null;
    if (isNews(end, sends) && !isOver) tell(end, mine.by);
    plan(next);
    if (end.is === "elsewhere") void afterOthers(wasOthers);
    if (isLeaving() && (isMore || end.is === "again")) leave();
    if (switched !== null) other(switched);
    switched = null;
  }
  /** Whether it says more than what was told last. */
  const isNews = (end: End, sends: boolean) => {
    const isOthers = end.is === "elsewhere";
    const before = othersSince;
    othersSince = isOthers ? (before ?? now()) : null;
    // For a moment it is often another tab's turn.
    if (isOthers && before !== null && shown?.is.is !== "sending")
      return now() - before >= SAME;
    const isSame = end.is === "done" && !sends && shown?.is.is === "done";
    return !isSame || Math.abs(now() - toldAt) >= SAME;
  };
  /** A round once the other tab has ended its own. `isAgain`: it was that
   *  one's turn the last time, too. */
  async function afterOthers(isAgain: boolean) {
    // Out of sight the other one sends the same.
    if (turn || !isSeen()) return;
    const mine = (turn = new AbortController());
    const at = now() + (isAgain ? TURNS : 0);
    const isFree = await nobodySends(mine.signal).catch(() => false);
    if (turn === mine) turn = null;
    if (isFree && !over && !running && othersSince !== null)
      plan(Math.max(now(), at));
  }
  const endTurn = () => {
    turn?.abort();
    turn = null;
  };
  /** The notes of earlier keys. What is in Trash counts as here. */
  const forget = async ({ docs }: Workspace) => {
    const trash = await around.trash();
    const ids = new Set(docs.map((doc) => doc.id));
    const gone = trash
      .flatMap((one) => (one.trace === undefined ? [one.doc] : []))
      .filter(({ id }) => !ids.has(id));
    await alone(() => forgetEarlier([...gone, ...docs]));
  };

  const saves = afterPause(
    () => plan(when.toSend(now())),
    { now, set, clear },
    AFTER_SAVE,
  );
  /** What isn't sent goes at once: the browser may stop this page any time.
   *  Wherever that is, the next round finds out what arrived. */
  const leave = () => {
    if (!wasSeen) return;
    leftAt ??= now();
    endTurn();
    const at = when.toSend(now());
    if (over || at === null || !isUnsent()) return;
    if (!running && at > now()) return;
    saves.cancel();
    if (running) due = at;
    else void round();
  };
  /** Who only opens another file saves, too, and writes nothing. */
  let docs = stored()?.docs;
  /** As this tab is left, its last words are only just being saved. */
  const saved = () => {
    const were = docs;
    docs = stored()?.docs;
    if (docs !== were && !isTaking) when.wrote();
    if (isLeaving()) leave();
    else saves.changed();
  };
  const front = () => {
    if (!isSeen()) {
      plan(null);
      return leave();
    }
    wasSeen = true;
    leftAt = null;
    isAll = isBack = true;
    plan(when.back(now(), false));
  };
  const online = () => {
    isAll = isBack = true;
    plan(when.back(now(), true));
  };
  const inUse = () => {
    // Another tab's writing comes here without a save.
    docs = stored()?.docs;
    const at = when.used(now());
    if (at !== null && !running) plan(at);
  };
  /** Sending was switched on or off, or the sign-in or its keys changed. */
  const other = (isSwitch: boolean) => {
    // Another account has room of its own.
    if (!isSwitch) memory = begin();
    if (running) return void (switched = isSwitch || !!switched);
    sent = looked = null;
    isAll = true;
    plan(when.changed(now(), isSwitch));
  };
  atOnce = () => {
    // There may be room again.
    memory.taken.until = 0;
    other(true);
  };
  const stops = [
    around.onSaved(saved),
    onKeptChange(() => other(false)),
    onNotesChange(() => other(true)),
  ];
  document.addEventListener("visibilitychange", front);
  // Without `capture`, or each field that gets the focus would count.
  const events = { focus: front, pagehide: leave, online };
  for (const [name, does] of Object.entries(events))
    window.addEventListener(name, does);
  const uses = ["keydown", "pointerdown"];
  const first = { capture: true };
  for (const name of uses) window.addEventListener(name, inUse, first);

  // Also where nobody is signed in any more: the notes stay. Until then, and
  // if they can't be read, all versions stay whole. A round adds what it sends;
  // one that takes something in has to do this again between storing its notes
  // and saving the writing.
  const lookUp = () =>
    new Promise<void>((done) => {
      const unknown = () => {
        isKnown = false;
        around.spare("all");
        done();
      };
      // Another tab's writing, and every save after it, waits for this.
      const timer = set(unknown, LOOK_LASTS);
      sparedHere(now(), around.days())
        .then((ids) => {
          isKnown = true;
          spare(ids);
          done();
        }, unknown)
        .finally(() => clear(timer));
    });
  const stopLooking = around.onRead(lookUp);
  void lookUp();
  when.used(now());
  plan(now());
  return () => {
    over = true;
    atOnce = null;
    endTurn();
    saves.cancel();
    plan(null);
    stopLooking();
    stops.forEach((stop) => stop());
    document.removeEventListener("visibilitychange", front);
    for (const [name, does] of Object.entries(events))
      window.removeEventListener(name, does);
    for (const name of uses) window.removeEventListener(name, inUse, first);
  };
}
