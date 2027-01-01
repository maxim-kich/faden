// When the app asks how the account's keys stand: as it starts, after signing
// in, once the connection is back, and again and again while something waits.
import type { Problem } from "../../core/account/answers";
import { checkKeys, type Standing } from "./keys";
import { onKeptChange } from "./store";
import { whoIsHere } from "./who";

const MINUTE = 60_000;
const LONGEST = 10 * MINUTE;

let asking: Promise<Standing | Problem> | null = null;
const listeners = new Set<(found: Standing | Problem) => void>();

const start = () =>
  (asking ??= checkKeys()
    .catch((): Problem => ({ is: "not-available" }))
    .then((found) => {
      asking = null;
      listeners.forEach((tell) => tell(found));
      return found;
    }));
/** Asks now, or waits for the answer that is on its way. If that was for
 *  another sign-in than the one kept by now, asks once more. */
export async function checkNow() {
  const found = await start();
  return found.is === "changed" ? start() : found;
}

/** Calls `tell` with each answer, whoever asked. */
export function onChecked(tell: (found: Standing | Problem) => void) {
  listeners.add(tell);
  return () => void listeners.delete(tell);
}

/** `kept`: a key waits here, perhaps only since the answer was on its way. */
const waits = (found: Standing | Problem, kept: boolean) =>
  found.is === "ok"
    ? found.keys === "waiting" ||
      (kept && (found.keys === "first" || found.keys === "ready"))
    : ["no-answer", "not-available", "wait"].includes(found.is);

/** Tells each answer, until it is stopped. Another tab may change the sign-in
 *  and its keys: then it asks too. Its own changes don't start it again. */
export function watchKeys(tell: (found: Standing | Problem) => void) {
  let state: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pause = MINUTE;
  let over = false;
  const look = async () => {
    const now = await whoIsHere();
    return now.is === "ok" ? now.who : null;
  };
  let checking: Promise<void> | null = null;
  /** One at a time: several changes at once make one longer pause, not three. */
  const check = () => (checking ??= ask().finally(() => (checking = null)));
  const ask = async () => {
    clearTimeout(timer);
    const found = await checkNow();
    const who = await look();
    state = who?.state ?? null;
    if (over) return;
    clearTimeout(timer);
    if (!waits(found, !!who?.waiting)) return void (pause = MINUTE);
    timer = setTimeout(check, pause);
    pause = Math.min(pause * 2, LONGEST);
  };
  const changed = async () => {
    const now = (await look())?.state;
    if (!over && now && now !== state) await check();
  };
  listeners.add(tell);
  const forget = onKeptChange(() => void changed());
  const online = () => void check();
  window.addEventListener("online", online);
  void check();
  return () => {
    over = true;
    clearTimeout(timer);
    window.removeEventListener("online", online);
    forget();
    listeners.delete(tell);
  };
}
