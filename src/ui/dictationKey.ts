// The key that starts and stops dictation on its own, such as the right
// Option: tapped or held, by the writer's choice. The same key is part of
// shortcuts and types special characters. So it counts only once it has been
// down alone for a moment, or is let go alone; and if another key follows
// before a word was heard, dictation stops as if it had never started.
import { dictationSettings } from "../platform/dictationSettings";
import {
  abandonDictation,
  declineDictated,
  dictationView,
  startDictating,
  stopDictating,
} from "./dictation";
import type { DictationText } from "./dictationText";

/** Let go of sooner than this, a press is a tap. */
const TAP = 400;
/** Down alone for this long, the key is meant for dictation. */
const ALONE = 150;

/** A press of the key or the microphone that dictation follows: when it
 *  began, or that it found dictation listening, so that it stops it. Its
 *  length is told by its events' own times: a busy page handles them late. */
export type Press = number | "stops";
export function letGo(press: Press, at: number) {
  const { start } = dictationSettings();
  const held = press === "stops" || at - press >= TAP;
  if (press === "stops" || start === "hold" || (start === "both" && held))
    stopDictating();
}

/** Follows the key for this text, until the returned function is called.
 *  `forText`: whether a key pressed there is meant for the writing. */
export function followVoiceKey(
  text: DictationText,
  forText: (target: Element) => boolean,
): () => void {
  let down: Press | "waiting" | null = null;
  let timer = 0;
  const drop = () => {
    clearTimeout(timer);
    down = null;
  };
  const keydown = (event: KeyboardEvent) => {
    if (event.code === dictationSettings().key) {
      if (event.repeat || event.isComposing || down !== null) return;
      const { altKey, ctrlKey, metaKey, shiftKey, target, timeStamp } = event;
      // Another modifier is down with it: a shortcut begins.
      if ([altKey, ctrlKey, metaKey, shiftKey].filter(Boolean).length > 1)
        return;
      if (!forText(target as Element)) return;
      if (dictationView().listening) {
        down = "stops";
        return;
      }
      down = "waiting";
      timer = window.setTimeout(() => {
        down = timeStamp;
        startDictating(text);
      }, ALONE);
      return;
    }
    if (down === null) return;
    if (typeof down !== "number" || abandonDictation()) return drop();
    // Something was said with the key held. Shortcuts still work; nothing
    // else gets typed by accident, and Esc takes the words out as always.
    if (event.key === "Escape") {
      drop();
      declineDictated();
    } else if (event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const keyup = (event: KeyboardEvent) => {
    if (down === null || event.code !== dictationSettings().key) return;
    const press = down;
    drop();
    if (press !== "waiting") letGo(press, event.timeStamp);
    else if (dictationSettings().start !== "hold") startDictating(text);
  };
  // A click with the key down is a click of its own kind.
  const pointerdown = () => {
    if (typeof down !== "number") drop();
  };
  // The key's way up won't be heard: what is held, or about to stop, stops.
  const blur = () => {
    if (down !== null && down !== "waiting") stopDictating();
    drop();
  };
  window.addEventListener("keydown", keydown, true);
  window.addEventListener("keyup", keyup, true);
  window.addEventListener("pointerdown", pointerdown, true);
  window.addEventListener("blur", blur);
  return () => {
    drop();
    window.removeEventListener("keydown", keydown, true);
    window.removeEventListener("keyup", keyup, true);
    window.removeEventListener("pointerdown", pointerdown, true);
    window.removeEventListener("blur", blur);
  };
}
