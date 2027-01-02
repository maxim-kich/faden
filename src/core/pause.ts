// Work that waits for a pause in typing: run once the changes stop for a
// moment, and at least every so often while they don't. No React, no
// screen, no platform: the clock is passed in.

/** Timers, as `setTimeout` and `clearTimeout` give them, and the time. */
export type Clock = {
  now(): number;
  set(run: () => void, ms: number): unknown;
  clear(timer: unknown): void;
};

/** How long a pause in typing is, in ms. */
export const PAUSE = 500;
/** The longest unbroken typing waits, in ms. */
export const LONGEST = 2000;

export type AfterPause = {
  /** Something changed: `run` waits for the next pause, but never longer
   *  than `longest` after the first change it waits for. */
  changed(): void;
  /** Runs `run` now if a change waits for it; otherwise does nothing. */
  flush(): void;
  /** Whether a change waits for `run`. */
  waiting(): boolean;
  /** Forgets a waiting change without running `run`. */
  cancel(): void;
};

export function afterPause(
  run: () => void,
  clock: Clock,
  { pause = PAUSE, longest = LONGEST } = {},
): AfterPause {
  /** When the first change still waiting was made; null when none waits. */
  let since: number | null = null;
  let timer: unknown = null;
  const stop = () => {
    if (timer !== null) clock.clear(timer);
    timer = null;
  };
  const flush = () => {
    if (since === null) return;
    stop();
    since = null;
    run();
  };
  return {
    changed() {
      const now = clock.now();
      // If the clock was put back, it counts from then.
      if (since === null || since > now) since = now;
      stop();
      timer = clock.set(
        flush,
        Math.max(0, Math.min(pause, since + longest - now)),
      );
    },
    flush,
    waiting: () => since !== null,
    cancel() {
      stop();
      since = null;
    },
  };
}
