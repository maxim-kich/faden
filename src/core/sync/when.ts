// When a round of sending comes (platform/sync/driver.ts), as plain rules:
// after a save, on coming back to Faden, and how long to wait after a round
// that got no further. Times are in ms, by any clock.
import type { End } from "./sending";

const MINUTE = 60_000;
/** After a save: once the saves stop for a moment, and at least every so
 *  often while they don't. */
export const AFTER_SAVE = { pause: 10_000, longest: 5 * MINUTE };
/** Without an answer: the first times, then always the last. */
const AGAIN = [1, 2, 5, 15];
/** Where only the writer or another app can help, or waiting for long does. */
const LONG = 15 * MINUTE;

/** Each gives the time of the next round, or null: none by itself. */
export function whenToSend() {
  let last = -Infinity;
  /** Rounds without an answer, one after the other. */
  let misses = 0;
  /** No round before that. */
  let until = 0;
  let stopped = false;
  const wait = (now: number, ms: number) => (until = now + ms);
  let seen = -Infinity;
  /** If the clock was put back, the times here go back with it. */
  const look = (now: number) => {
    const back = Math.max(0, seen - now);
    last -= back;
    until -= back;
    seen = now;
  };
  return {
    began(now: number) {
      seen = now;
      last = now;
      until = 0;
    },
    /** `asks`: whether other devices' changes are asked for as well. */
    ended(end: End, now: number, asks = false): number | null {
      look(now);
      const missed = misses;
      misses = 0;
      switch (end.is) {
        case "again":
          return now;
        case "done":
          return asks ? now + MINUTE : null;
        // What is new waits, and changes to the rest go on.
        case "full":
          return now + 10 * MINUTE;
        case "elsewhere":
        case "behind":
        case "busy":
        case "changed":
          return now + MINUTE;
        case "wait":
          return wait(now, end.seconds * 1000);
        case "no-room":
          if (end.toTake) return now + LONG;
          return wait(now, LONG);
        case "not-kept":
        case "no-copy":
        // They may be brought back there.
        case "many-deleted":
          return wait(now, LONG);
        case "no-answer":
        case "not-available":
        // The keys are looked at meanwhile.
        case "other-keys":
        case "unconfirmed":
          misses = missed + 1;
          return wait(now, (AGAIN[missed] ?? AGAIN.at(-1)!) * MINUTE);
        default:
          // The rest stays as it is until something else changes than the
          // writing.
          stopped = true;
          return null;
      }
    },
    /** The writing was saved. */
    saved(now: number) {
      look(now);
      return stopped ? null : Math.max(now, until, last + MINUTE);
    },
    /** Faden is in front again, or online. Only what the server said to wait
     *  for has to be waited for then. */
    back(now: number, online: boolean) {
      look(now);
      if (stopped) return null;
      if (misses) until = 0;
      return Math.max(now, until, online ? 0 : last + MINUTE);
    },
    /** Sending was switched on or off, or the sign-in or its keys changed. */
    changed(now: number, switched: boolean) {
      look(now);
      stopped = false;
      if (misses || switched) until = 0;
      if (switched) misses = 0;
      return Math.max(now, until, switched ? 0 : last + MINUTE);
    },
  };
}
