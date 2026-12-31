// Who signed in here, for the screens: read again after each change, also by
// another tab.
import { useSyncExternalStore } from "react";
import { whoIsHere, type Who } from "../../platform/account/account";
import { onKeptChange } from "../../platform/account/store";

/** Undefined until it was looked up; null for nobody, or if it can't be read. */
let who: Who | null | undefined;
let turn = 0;
const listeners = new Set<() => void>();

export async function lookAgain() {
  const mine = ++turn;
  const found = await whoIsHere();
  if (mine !== turn) return;
  who = found.is === "ok" ? found.who : null;
  listeners.forEach((tell) => tell());
}
onKeptChange(() => void lookAgain());
void lookAgain();

const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};
export const useWho = () => useSyncExternalStore(subscribe, () => who);
