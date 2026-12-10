// Typing in an editor, told to the app once the writer pauses
// (core/pause.ts): turning a long text into Markdown and saving it on every
// keystroke made typing lag.
import { useEffect, useRef, useState } from "react";
import { afterPause, type Clock } from "../core/pause";

/** Holds typing not told yet (the session's `hold`): `apply` tells it at
 *  once. Returns how to withdraw it once told. */
export type HoldTyping = (apply: () => void) => () => void;

const clock: Clock = {
  now: () => performance.now(),
  set: (run, ms) => setTimeout(run, ms),
  clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/**
 * `tell` reports the editor's text to the app. Each edit calls `changed`;
 * `tell` then runs once the writer pauses, and earlier whenever `hold`'s
 * owner asks for the text, the editor loses the focus or goes.
 */
export function useTypingPause(
  tell: () => void,
  hold?: HoldTyping,
  /** Whether something follows each edit now: then it is told at once. */
  urgent?: () => boolean,
) {
  const latest = useRef({ tell, hold, urgent });
  latest.current = { tell, hold, urgent };
  const [typing] = useState(() => {
    let release: (() => void) | null = null;
    const pause = afterPause(() => {
      release?.();
      release = null;
      latest.current.tell();
    }, clock);
    return {
      /** The writer changed the text. */
      changed() {
        if (!pause.waiting())
          release = latest.current.hold?.(pause.flush) ?? null;
        pause.changed();
        if (latest.current.urgent?.()) pause.flush();
      },
      /** Tells the text now, if an edit waits. */
      flush: pause.flush,
      waiting: pause.waiting,
    };
  });
  useEffect(() => () => typing.flush(), []);
  return typing;
}
