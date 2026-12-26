// Settings → Dictation's switch, on this device: off until the writer turns
// it on. Off, the app shows no microphone, loads nothing of dictation and
// takes none of its keys. Apart from the other choices
// (dictationSettings.ts), and small, because the first load reads it.

// New name: see tests/kept-names.test.js.
export const DICTATION_ON_KEY = "faden.dictation.on";

const listeners = new Set<() => void>();
// The choice this tab made, when storage refused to keep it: it counts
// until the page closes.
let refused: boolean | null = null;

export function dictationOn(): boolean {
  if (refused !== null) return refused;
  try {
    return localStorage.getItem(DICTATION_ON_KEY) === "on";
  } catch {
    return false;
  }
}

/** Whether storage refused to keep the last choice: the screen says so. */
export const dictationOnUnsaved = () => refused !== null;

export function setDictationOn(on: boolean) {
  try {
    localStorage.setItem(DICTATION_ON_KEY, on ? "on" : "off");
    refused = null;
  } catch {
    refused = on;
  }
  listeners.forEach((notify) => notify());
}

/** Calls `notify` when the switch changes, in this tab or another. */
export function subscribeDictationOn(notify: () => void) {
  const elsewhere = (event: StorageEvent) => {
    if (event.key !== null && event.key !== DICTATION_ON_KEY) return;
    refused = null;
    notify();
  };
  listeners.add(notify);
  window.addEventListener("storage", elsewhere);
  return () => {
    listeners.delete(notify);
    window.removeEventListener("storage", elsewhere);
  };
}
