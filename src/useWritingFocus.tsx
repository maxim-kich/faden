// Typewriter mode and full screen in the app: applies typewriter mode,
// handles the shortcuts and full screen, and briefly names what a shortcut
// changed.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  defaultFocusSettings,
  sanitizeFocusSettings,
  type FocusSettings,
} from "./focusSettings";
import {
  isFullscreen,
  setFullscreen,
  subscribeFullscreen,
  toggleFullscreen,
} from "./fullscreen";
import { TYPEWRITER_CLASS, TYPEWRITER_EVENT } from "./typewriter";
import { isCommand } from "./keybindings";
import type { Settings } from "./types";
import "./writingFocus.css";

/** Menus and dialogs close on Esc themselves; Esc is theirs then. */
const OPEN_LAYER =
  '[data-state="open"][data-slot$="-content"], [role="dialog"][data-state="open"], .settings-dialog';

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
  update: (apply: (settings: Settings) => Settings) => void,
  /** Writing shortcuts wait while Settings is open. */
  paused: boolean,
) {
  const focus = focusSettingsOf(settings);
  const fullscreen = useFullscreen();
  const [notice, setNotice] = useState<{ text: string; key: number } | null>(
    null,
  );

  useEffect(() => {
    // Named before the rename to Faden and kept on purpose: a writer's custom
    // CSS can target it. Never rename it; tests/kept-names.test.js pins it.
    document.documentElement.classList.toggle("margin-fullscreen", fullscreen);
  }, [fullscreen]);

  const typewriter = focus.typewriter;
  const first = useRef(true);
  useEffect(() => {
    document.documentElement.classList.toggle(TYPEWRITER_CLASS, typewriter);
    if (first.current) first.current = false;
    else window.dispatchEvent(new Event(TYPEWRITER_EVENT));
  }, [typewriter]);
  useEffect(
    () => () => document.documentElement.classList.remove(TYPEWRITER_CLASS),
    [],
  );

  const state = useRef({ focus, paused, update });
  state.current = { focus, paused, update };
  const toggle = useRef(() => {});
  useEffect(() => {
    let key = 0;
    const announce = (text: string) => setNotice({ text, key: ++key });
    /** Changes the newest settings, so quick presses don't read a stale render. */
    const change = (fn: (focus: FocusSettings) => Partial<FocusSettings>) => {
      let next: FocusSettings | null = null;
      state.current.update((s) => {
        const current = focusSettingsOf(s);
        const changed = { ...current, ...fn(current) };
        next ??= changed;
        return { ...s, writingFocus: changed };
      });
      return next ?? state.current.focus;
    };
    toggle.current = () => {
      const { typewriter } = change((f) => ({ typewriter: !f.typewriter }));
      announce(typewriter ? "Typewriter mode on" : "Typewriter mode off");
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || state.current.paused) return;
      if (isCommand(event, "typewriter")) {
        event.preventDefault();
        event.stopPropagation();
        toggle.current();
      } else if (
        isCommand(event, "fullscreen") &&
        // A field's own Ctrl/⌘+Enter (replace all in Find) comes first.
        !(
          event.key === "Enter" &&
          event.target instanceof Element &&
          event.target.closest("input, textarea")
        )
      ) {
        event.preventDefault();
        event.stopPropagation();
        void toggleFullscreen();
      }
    };
    // Esc leaves fullscreen first; the next Esc leaves focus mode. The
    // browser handles Esc itself; the desktop window needs this.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !isFullscreen()) return;
      if (document.querySelector(OPEN_LAYER)) return;
      event.stopPropagation();
      void setFullscreen(false);
    };
    // Before the editors, which would take Ctrl/⌘+Shift+Enter as a line break.
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("keydown", escape, true);
    };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 1600);
    return () => clearTimeout(timer);
  }, [notice]);

  return {
    settings: focus,
    /** For the top bar's button; the shortcut does the same. */
    toggleTypewriter: () => toggle.current(),
    fullscreen,
    /** Says the change to screen readers. Kept outside the writing area: a
     *  dialog hides what is behind it from screen readers, except where a
     *  live region is. */
    announcement: (
      <div className="sr-only" aria-live="polite">
        {notice?.text}
      </div>
    ),
    /** Shows the change, centred on the writing area like the formatting
     *  bar. The announcement above says it. */
    notice: (
      <div className="focus-notice" aria-hidden="true">
        {notice && (
          <span key={notice.key} className="focus-notice-text">
            {notice.text}
          </span>
        )}
      </div>
    ),
  };
}
