import { useSyncExternalStore } from "react";
import { traceOf } from "./core/trashTrace";
import { flagOn } from "./flags";
import { offerCommands } from "./keybindings";
import { loadWithStyles, sayMissing } from "./lazyPart";
import {
  accountsOn,
  onAccountsUsed,
  signInOffered,
} from "./platform/account/on";
import { signedInHere } from "./platform/account/start";
import { dictationOn, subscribeDictationOn } from "./platform/dictationSwitch";
import { hasNotes, usesNotes } from "./platform/syncHere";
import { leaveTraces } from "./platform/trash";
import { loadVoice } from "./platform/voice";

/**
 * Parts of the app behind a flag that its first render needs, so they can't
 * wait for `lazy`. The page requests them just before it, and only when
 * their flag is on. The published web app's service worker still downloads
 * them in the background on the first visit, whatever the flags: it keeps
 * every built file, so all of the app works offline.
 *
 * Comments never change once the app has rendered, so a hook from them may be
 * called only when they are there. Accounts may still come, and then stay: read
 * them with `useAccounts`. Dictation comes and goes with its switch in Settings:
 * read it through `dictationPart`. Of these two, use only the components.
 */
export const flagged: {
  comments?: typeof import("./Comments");
  accounts?: typeof import("./ui/account/accounts");
  /** Loaded once its switch was on and there was something to listen with.
   *  It stays loaded when the switch goes off. */
  dictation?: typeof import("./ui/dictationScreen");
} = {};

const listeners = new Set<() => void>();
/** Calls `notify` when dictation comes or goes, or accounts come. */
export function subscribeDictationPart(notify: () => void) {
  listeners.add(notify);
  return () => void listeners.delete(notify);
}
/** Dictation, while it is turned on and there is something to listen with. */
export const dictationPart = () =>
  dictationOn() ? flagged.dictation : undefined;
let lookedForVoice = false;
/** Turned on, but there is nothing to listen with. */
export const dictationMissing = () => lookedForVoice && !flagged.dictation;

/** Follows the switch: loads dictation when it is on. */
async function followSwitch() {
  offerCommands("dictation", dictationOn());
  lookedForVoice = false;
  try {
    if (dictationOn() && !flagged.dictation && (await loadVoice()))
      flagged.dictation = await import("./ui/dictationScreen");
  } finally {
    lookedForVoice = dictationOn();
    listeners.forEach((notify) => notify());
  }
}

const inTime = <T>(work: Promise<T>, ms: number) =>
  Promise.race([
    work,
    new Promise<never>((_, late) => setTimeout(late, ms, new Error("Late."))),
  ]);
/** Before a restore replaces the writing: sync is off from then on
 *  (`forgetSync`). Rejects if that can't be stored, or not soon. The flag may be
 *  on in another tab only, so the notes are looked for without it too. Where it
 *  is off and nobody can tell if there are any, the restore goes ahead. */
export async function stopSync() {
  const notes = inTime(hasNotes(accountsOn), 1000).catch(() => accountsOn);
  if (!(await notes)) return;
  const forget = async () =>
    (await import("./platform/sync/notes")).forgetSync();
  await inTime(forget(), 5000);
}

let loadingAccounts: Promise<void> | undefined;
const loadAccounts = () =>
  (loadingAccounts ??= loadWithStyles(
    () => import("./ui/account/accounts"),
  ).then(
    async (part) => {
      await part.spareFirst();
      flagged.accounts = part;
      listeners.forEach((notify) => notify());
    },
    (error) => {
      loadingAccounts = undefined;
      throw error;
    },
  ));
/** For a press of "Sign in" where they aren't loaded yet; undefined where it
 *  isn't offered. */
export const openSignIn = signInOffered
  ? () =>
      void loadAccounts().then(() => flagged.accounts!.openSignIn(), sayMissing)
  : undefined;
export const useAccounts = () =>
  useSyncExternalStore(subscribeDictationPart, () => flagged.accounts);

/** Loads them. Null when there is nothing to wait for. */
export function loadFlagged(): Promise<void> | null {
  const parts = [
    flagOn("comments") &&
      import("./Comments").then((part) => {
        flagged.comments = part;
      }),
    accountsOn && loadAccounts(),
    flagOn("dictation") && followSwitch(),
  ].filter((part) => !!part);
  onAccountsUsed(usesNotes, () => void loadAccounts().catch(console.error));
  // Also where accounts are hidden: sync may go on one day.
  leaveTraces(async () => {
    const unsure = !!loadingAccounts || signedInHere();
    // No deletion waits for a browser that doesn't answer.
    const notes = inTime(hasNotes(unsure), 1000).catch(() => unsure);
    return (await notes) ? traceOf : null;
  });
  if (flagOn("dictation"))
    subscribeDictationOn(() => void followSwitch().catch(console.error));
  if (!parts.length) return null;
  // Writing matters more than a flagged part: start without it.
  return Promise.all(
    parts.map((part) => part.catch((error) => console.error(error))),
  ).then(() => {});
}
