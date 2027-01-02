// Who signed in here, for the screens: read again after each change, also by
// another tab.
import { useSyncExternalStore } from "react";
import { sameAddress } from "../../core/account/typed";
import type { Problem } from "../../core/account/answers";
import type { Standing } from "../../platform/account/keys";
import { onKeptChange } from "../../platform/account/store";
import { whoIsHere, type Who } from "../../platform/account/who";
import { joinedWaitlist } from "../../platform/waitlist";
import { onSyncNews, syncNews, type Round } from "../../syncNews";
import type { Offline } from "./states";

/** Undefined until it was looked up; null for nobody, or if it can't be read. */
let who: Who | null | undefined;
/** How the account's keys stood when the server was last asked (Watch.tsx).
 *  Null until then. */
let standing: Standing | Problem | null = null;
let turn = 0;
const listeners = new Set<() => void>();

/** Of what a newer Faden keeps here, only the address is looked at. */
const NEWER: Who = {
  email: "",
  device: "",
  signedOut: false,
  waiting: null,
  notice: null,
  state: "newer",
  newer: true,
};
/** The name given to the waitlist in this browser, if it is the same person. */
function nameOf(email: string): Who["name"] {
  const joined = joinedWaitlist();
  if (!joined || !sameAddress(joined.email, email)) return;
  const { firstName, lastName } = joined;
  return { firstName, lastName };
}
let looking: Promise<Who | null | undefined>;
/** Gives what is kept now: if it changed while looking, what is kept since. */
export const lookAgain = () => (looking = lookFor(++turn));
async function lookFor(mine: number) {
  const found = await whoIsHere();
  if (mine !== turn) return looking;
  const before = who?.device;
  if (found.is === "ok" && found.who && found.who.device === ended)
    found.who.signedOut = true;
  who =
    found.is === "ok"
      ? found.who
      : found.is === "newer"
        ? { ...NEWER, email: found.email ?? "" }
        : null;
  if (who) who.name ??= nameOf(who.email);
  if (who?.device !== before) standing = null;
  listeners.forEach((tell) => tell());
  return who;
}

/** The sign-in of an account that is deleted, if it couldn't be removed here:
 *  it counts as signed out, so that the menu offers to forget it. */
let ended: string | undefined;
export function countAsSignedOut() {
  ended = who?.device;
  void lookAgain();
}

/** Looks only once somebody wants to know. */
const subscribe = (tell: () => void) => {
  listeners.add(tell);
  const forget = onKeptChange(() => void lookAgain());
  void lookAgain();
  return () => {
    forget();
    listeners.delete(tell);
  };
};
export const useWho = () => useSyncExternalStore(subscribe, () => who);
export const useStanding = () =>
  useSyncExternalStore(subscribe, () => standing);
/** What sync has to say. */
export const useNews = () => useSyncExternalStore(onSyncNews, syncNews);

/** How sync's rounds go, as it is shown: one that sends is over in a moment most
 *  of the time, and until it isn't, what was said before it stays. */
let round: Round | undefined;
const LASTS = 2000;
let soon: ReturnType<typeof setTimeout> | undefined;
const roundListeners = new Set<() => void>();
function showRound() {
  clearTimeout(soon);
  soon = undefined;
  round = syncNews()?.round;
  roundListeners.forEach((tell) => tell());
}
onSyncNews(() => {
  if (syncNews()?.round?.is !== "sending" || round?.is === "sending")
    showRound();
  else soon ??= setTimeout(showRound, LASTS);
});
function onRound(tell: () => void) {
  roundListeners.add(tell);
  window.addEventListener("online", tell);
  window.addEventListener("offline", tell);
  return () => {
    roundListeners.delete(tell);
    window.removeEventListener("online", tell);
    window.removeEventListener("offline", tell);
  };
}
const OFFLINE: Offline = { is: "offline" };
/** Offline is for what goes on by itself once there is a connection again. */
const shownRound = () =>
  navigator.onLine ||
  (round &&
    (/^(full|not-kept|no-crypto|newer|damaged)$/.test(round.is) ||
      (round.is === "done" && syncNews()?.left)))
    ? round
    : OFFLINE;
export const useRound = () => useSyncExternalStore(onRound, shownRound);

export function setStanding(found: Standing | Problem) {
  // Keys that don't fit together still don't when the server can't be asked.
  const stopped = standing?.is === "ok" && standing.keys === "unsure";
  if (stopped && found.is !== "ok") return;
  standing = found;
  listeners.forEach((tell) => tell());
}
/** Whether the writer knows that a recovery key they saved isn't confirmed yet:
 *  only then they are told once it is. */
export const wasToldOfWaiting = { current: false };
export const waitingWasTold = () => void (wasToldOfWaiting.current = true);
/** The recovery key that nothing more is said of: that it works was just said,
 *  or a newer one was shown since, which "the new one" would mean now. */
export const saidEnough = { of: undefined as string | undefined };
