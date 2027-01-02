// When a round of sending comes (platform/sync/driver.ts), as plain rules:
// after a save, as Faden goes to the background and comes back, how often it is
// asked what is new, and how long to wait after a round that got no further.
// Times are in ms, by any clock. What they cost the server is in
// docs/maintainers/locked-files.md.
import type { End } from "./sending";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** After a save: once the saves stop for a moment, and at least every so
 *  often while they don't. */
export const AFTER_SAVE = { pause: 3 * SECOND, longest: 30 * SECOND };
/** Each sending costs the server rows: a few may come soon after each other,
 *  and then one each so often. */
const EACH = 30 * SECOND;
const SOON = 5;
/** How often it is asked what is new, by how long ago Faden was used or
 *  something came in; after the last of them every minute. */
const ASKS = [
  { used: 3 * MINUTE, every: 10 * SECOND },
  { used: 10 * MINUTE, every: 30 * SECOND },
];
/** Faden comes to the front more often than that only by accident. */
const FLICKER = 3 * SECOND;
/** Without an answer: the first times, then always the last. */
const AGAIN = [1, 2, 5, 15];
/** Where only the writer or another app can help, or waiting for long does. */
const LONG = 15 * MINUTE;

/** Each gives the time of the next round, or null: none by itself. */
export function whenToSend() {
  let last = -Infinity;
  /** What was sent is paid for by then. */
  let paid = -Infinity;
  let used = -Infinity;
  /** The last round found all in order. */
  let isQuiet = false;
  /** Rounds without an answer, one after the other. */
  let misses = 0;
  /** Rounds that the writer was in the way of, one after the other. */
  let held = 0;
  /** No round before that. */
  let until = 0;
  let stopped = false;
  const wait = (now: number, ms: number) => (until = now + ms);
  let seen = -Infinity;
  /** If the clock was put back, the times here go back with it. */
  const look = (now: number) => {
    const back = Math.max(0, seen - now);
    last -= back;
    paid -= back;
    used -= back;
    until -= back;
    seen = now;
  };
  const every = (now: number) =>
    ASKS.find((one) => now - used < one.used)?.every ?? MINUTE;
  return {
    began(now: number) {
      look(now);
      last = now;
      until = 0;
    },
    /** `asks`: whether other devices' changes are asked for as well. `sends`:
     *  whether anything was sent. */
    ended(end: End, now: number, asks = false, sends = false): number | null {
      look(now);
      const [missed, before] = [misses, held];
      misses = held = 0;
      isQuiet = end.is === "done" && asks;
      if (sends && end.is !== "elsewhere")
        paid = Math.min(Math.max(paid, now) + EACH, now + SOON * EACH);
      switch (end.is) {
        case "again":
          return now;
        case "done":
          return asks ? now + every(now) : null;
        // What is new waits, and changes to the rest go on.
        case "full":
          return now + 10 * MINUTE;
        // Another tab saved something, or the writer went on writing.
        case "behind":
        case "busy":
          held = before + 1;
          return now + (before ? MINUTE : 10 * SECOND);
        case "elsewhere":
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
      return stopped ? null : Math.max(now, until, paid - (SOON - 1) * EACH);
    },
    /** Faden goes to the background or is closed, and not all is sent: there
     *  may be no later. Only what has to be waited for comes first. */
    leaving(now: number) {
      look(now);
      return stopped ? null : Math.max(now, until);
    },
    /** The writer does something here, or something came in. A time only if it
     *  was asked less often until now. */
    used(now: number) {
      look(now);
      const before = every(now);
      used = now;
      if (!isQuiet || stopped || before === every(now)) return null;
      return Math.max(now, until, last + every(now));
    },
    /** Faden is in front again, or online. Only what the server said to wait
     *  for has to be waited for then. */
    back(now: number, online: boolean) {
      look(now);
      used = now;
      if (stopped) return null;
      if (misses) until = 0;
      return Math.max(now, until, online ? 0 : last + FLICKER);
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
