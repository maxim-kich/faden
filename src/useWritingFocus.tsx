// Focus mode's choices in the app: hyper focus (typewriter scrolling, with
// the other paragraphs faded back) while focus mode is on, and full screen
// that comes and goes with it.
import { useEffect, useRef, useSyncExternalStore } from "react";
import {
  defaultFocusSettings,
  sanitizeFocusSettings,
  type FocusSettings,
} from "./focusSettings";
import {
  changeFullscreen,
  fullscreenAvailable,
  isFullscreen,
  setFullscreen,
  subscribeFullscreen,
} from "./fullscreen";
import { TYPEWRITER_CLASS, TYPEWRITER_EVENT } from "./typewriter";
import type { Settings } from "./types";
import "./writingFocus.css";

/** Focus mode's move (focusMoves.ts) takes 460ms in, 420ms out. */
const AFTER_MOVE_MS = 480;

export function useFullscreen(): boolean {
  return useSyncExternalStore(subscribeFullscreen, isFullscreen);
}

export function focusSettingsOf(settings: Settings | undefined): FocusSettings {
  return settings?.writingFocus
    ? sanitizeFocusSettings(settings.writingFocus)
    : defaultFocusSettings();
}

export function useWritingFocus(
  settings: Settings | undefined,
  /** Whether focus mode is on. */
  focus: boolean,
  /** Leaves focus mode: when the full screen it filled is left (Esc in the
   *  browser), focus mode ends with it. */
  leaveFocus: () => void,
  /** The full screen it filled was left just after focus mode ended, before
   *  the app left it. */
  leftAfter: () => void,
) {
  const choices = focusSettingsOf(settings);
  const fullscreen = useFullscreen();

  useEffect(() => {
    // Named before the rename to Faden and kept on purpose: a writer's custom
    // CSS can target it. Never rename it; tests/kept-names.test.js pins it.
    document.documentElement.classList.toggle("margin-fullscreen", fullscreen);
  }, [fullscreen]);

  const hyperFocus = focus && choices.hyperFocus;
  const first = useRef(true);
  useEffect(() => {
    // The room hyper focus makes above the writing comes or goes without
    // moving the text; then the editor with the caret puts its line in the
    // middle (focus mode's move carries the text to its new place).
    const writing = document.querySelector(
      ".document-scroll > .document:not([hidden]) > *",
    );
    const scroller = writing?.closest<HTMLElement>(".document-scroll");
    const before = writing?.getBoundingClientRect().top ?? 0;
    document.documentElement.classList.toggle(TYPEWRITER_CLASS, hyperFocus);
    if (writing && scroller)
      scroller.scrollTop += writing.getBoundingClientRect().top - before;
    if (first.current) first.current = false;
    else window.dispatchEvent(new Event(TYPEWRITER_EVENT));
  }, [hyperFocus]);
  useEffect(
    () => () => document.documentElement.classList.remove(TYPEWRITER_CLASS),
    [],
  );

  // Full screen that focus mode asked for: "asked" until the screen is
  // filled, then "held"; "cancel" when focus mode ended before it was;
  // "leaving" while the window leaves it as focus mode ends, "again" when
  // focus mode started again meanwhile. Full screen the writer was already
  // in is theirs, and stays when focus mode ends.
  const held = useRef<"asked" | "held" | "cancel" | "leaving" | "again" | null>(
    null,
  );
  // While the browser is still answering a request to fill the screen.
  const filling = useRef(false);
  const latest = useRef({ choices, focus, leaveFocus, leftAfter });
  latest.current = { choices, focus, leaveFocus, leftAfter };
  // Counts focus mode's starts and ends.
  const session = useRef(0);
  const fill = useRef(() => {});
  const release = useRef(() => {});
  fill.current = () => {
    if (!latest.current.choices.fullscreen) return;
    // Filled again once the window has left (a Mac animates it); at once
    // when it has, even if that went unheard.
    if (held.current === "leaving" || held.current === "again") {
      if (isFullscreen()) {
        held.current = "again";
        return;
      }
      held.current = null;
    }
    if (!fullscreenAvailable() || isFullscreen()) return;
    held.current = "asked";
    filling.current = true;
    // In the browser, once the screen is filled (or the browser said no).
    void setFullscreen(true).then(() => {
      filling.current = false;
      // Filled, also if the news of it went unheard.
      if (held.current === "asked" && isFullscreen()) held.current = "held";
      if (held.current !== "cancel") return;
      held.current = null;
      void setFullscreen(false);
    });
  };
  release.current = () => {
    if (held.current === "asked") held.current = "cancel";
    if (held.current === "again") held.current = "leaving";
    if (held.current !== "held") return;
    held.current = "leaving";
    void setFullscreen(false).then(() => {
      // Left, also when no news of it comes: WebKit tells of nothing when
      // the screen is filled and left again quickly.
      if (held.current !== "again" || isFullscreen()) return;
      held.current = null;
      fill.current();
    });
  };
  // The screen fills or empties once focus mode's move is done, so the
  // window doesn't change size under it.
  const waiting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const afterMove = (change: () => void) => {
    clearTimeout(waiting.current);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) change();
    else waiting.current = setTimeout(change, AFTER_MOVE_MS);
  };
  useEffect(() => () => clearTimeout(waiting.current), []);
  useEffect(() => {
    // WebKit tells of one change twice at once: the second is not news.
    let told: boolean | null = null;
    return subscribeFullscreen(() => {
      if (isFullscreen() === told) return;
      told = isFullscreen();
      setTimeout(() => (told = null));
      if (isFullscreen()) {
        if (held.current === "asked") held.current = "held";
        // Focus mode ended while the screen was still filling.
        if (held.current === "cancel") {
          held.current = null;
          void setFullscreen(false);
        }
        return;
      }
      // Late news of the last time it was left; it is being filled again.
      if (filling.current) return;
      // Left, also before its arrival was heard (a browser may say both
      // at once, or the writer pressed Esc as it filled).
      const had = held.current;
      held.current = null;
      if (had === "again") fill.current();
      // Focus mode has ended already, and the screen was about to be left
      // with it.
      if ((had === "held" || had === "asked") && !latest.current.focus) {
        latest.current.leftAfter();
        return;
      }
      // Once the window has its size back (a Mac animates it), unless
      // focus mode has been left and started again meanwhile.
      const now = session.current;
      if (had === "held" || had === "asked")
        void changeFullscreen(false).then(() => {
          if (session.current === now) latest.current.leaveFocus();
        });
    });
  }, []);
  // Switched in Settings while focus mode is on.
  useEffect(() => {
    if (!latest.current.focus) return;
    if (choices.fullscreen) fill.current();
    else release.current();
  }, [choices.fullscreen]);

  return {
    settings: choices,
    /** Whether the writing fades and keeps the caret line in the middle. */
    hyperFocus,
    fullscreen,
    /** Called as focus mode starts or ends, within the key press or click:
     *  a browser fills the screen only for a few seconds after one. */
    focusModeChanged: (on: boolean) => {
      session.current++;
      afterMove(() => (on ? fill.current() : release.current()));
    },
  };
}
