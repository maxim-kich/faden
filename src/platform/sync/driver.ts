// Keeps sending while Faden is open: starts the rounds (round.ts) when there is
// something new, one at a time and only while this tab is seen, and says how
// it stands. What it needs of the writing it is given, and it writes none.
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
import { forgetEarlier, onNotesChange, sparedHere } from "./notes";
import { alone, begin, sendRound, type Here, type Sender } from "./round";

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

/** How often it is told how far a round is, in ms. */
const TELLS = 1000;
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
  const here: Here = {
    ...around,
    spare,
    device: deviceName(navigator.userAgent, navigator.maxTouchPoints),
  };
  const when = whenToSend();
  let memory = begin();
  let running = false;
  let over = false;
  let timer: unknown = null;
  let due: number | null = null;
  /** The writing the server has all of. */
  let sent: Workspace | null = null;
  let lookedBack = false;
  /** What changed during a round besides the writing: see `other`. */
  let switched: boolean | null = null;

  /** A round at `at`, or before if one is due before. */
  const plan = (at: number | null) => {
    if (at !== null) due = Math.min(due ?? Infinity, at);
    if (timer !== null) clear(timer);
    timer = null;
    // Hidden, it waits: the next opening sends the same.
    if (
      over ||
      running ||
      due === null ||
      document.visibilityState !== "visible"
    )
      return;
    timer = set(() => void round(), Math.max(0, due - now()));
  };
  const tell = (is: Sending["is"], by?: Sender) => {
    shown = { is, by, left: memory.left.all() };
    for (const listener of [...listeners]) listener();
  };

  async function round() {
    due = timer = null;
    const writing = stored();
    if (!writing || (writing === sent && !around.taking)) return;
    running = true;
    when.began(now());
    // Another sign-in begins another one.
    const mine = memory;
    let beat: unknown;
    /** How far it is, and again while the server lacks files. */
    const tellOn = () => {
      if (over) return;
      const { notes, left, by } = mine;
      const docs = stored()?.docs ?? [];
      const count = notes && countSent(docs, notes.progress, left.all());
      if (count || beat === undefined) tell({ is: "sending", ...count }, by);
      beat = set(tellOn, TELLS);
    };
    // Only asking what is new needn't be told.
    if (writing !== sent) tellOn();
    // What a round doesn't expect is no reason to hammer at it.
    const end: End = await sendRound(here, mine).catch(
      () => ({ is: "not-available" }) as const,
    );
    clear(beat);
    if (over) return;
    if (end.is === "done") {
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
    const next = when.ended(end, now(), !!around.taking);
    // What came during the round waits as long as the round says.
    if (due !== null) due = when.saved(now());
    tell(end, mine.by);
    plan(next);
    if (switched !== null) other(switched);
    switched = null;
  }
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
    () => plan(when.saved(now())),
    { now, set, clear },
    AFTER_SAVE,
  );
  const front = () => {
    if (document.visibilityState === "visible") plan(when.back(now(), false));
    else plan(null);
  };
  const online = () => plan(when.back(now(), true));
  /** Sending was switched on or off, or the sign-in or its keys changed. */
  const other = (isSwitch: boolean) => {
    // Another account has room of its own.
    if (!isSwitch) memory = begin();
    if (running) return void (switched = isSwitch || !!switched);
    sent = null;
    plan(when.changed(now(), isSwitch));
  };
  atOnce = () => {
    // There may be room again.
    memory.taken.until = 0;
    other(true);
  };
  const stops = [
    around.onSaved(saves.changed),
    onKeptChange(() => other(false)),
    onNotesChange(() => other(true)),
  ];
  document.addEventListener("visibilitychange", front);
  window.addEventListener("online", online);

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
  plan(now());
  return () => {
    over = true;
    atOnce = null;
    saves.cancel();
    plan(null);
    stopLooking();
    stops.forEach((stop) => stop());
    document.removeEventListener("visibilitychange", front);
    window.removeEventListener("online", online);
  };
}
