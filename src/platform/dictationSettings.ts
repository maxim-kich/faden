// The writer's choices for dictation, kept on this device in localStorage:
// never in the writing, its settings or a backup. What is stored may come
// from another version, so each choice is checked and falls back alone.
import { SPOKEN_LANGUAGES } from "../core/spokenText";

// New name: see tests/kept-names.test.js.
export const DICTATION_KEY = "faden.dictation";

export type DictationSettings = {
  /** The language dictation starts with. */
  language: string;
  /** The ones offered to switch to. */
  languages: string[];
  /** How the microphone starts and stops: with a press, held down, or
   *  either. */
  start: "both" | "tap" | "hold";
};
const DEFAULTS: DictationSettings = {
  language: "en",
  languages: ["en", "de", "uk"],
  start: "both",
};

/** What was stored, with the default for anything missing or unknown. */
export function readDictationSettings(stored: unknown): DictationSettings {
  const from = (
    stored && typeof stored === "object" ? stored : {}
  ) as Partial<DictationSettings>;
  const known = (code: unknown) =>
    SPOKEN_LANGUAGES.some((language) => language.code === code);
  const languages = Array.isArray(from.languages)
    ? [...new Set(from.languages.filter(known))]
    : [];
  return {
    language: known(from.language) ? from.language! : DEFAULTS.language,
    languages: languages.length ? languages : DEFAULTS.languages,
    start: ["both", "tap", "hold"].includes(from.start!)
      ? from.start!
      : DEFAULTS.start,
  };
}

const listeners = new Set<() => void>();
let current: DictationSettings | null = null;
let unsaved = false;

export function dictationSettings(): DictationSettings {
  if (!current) {
    let stored: unknown = null;
    try {
      stored = JSON.parse(localStorage.getItem(DICTATION_KEY) ?? "null");
    } catch {
      // Unreadable: the defaults.
    }
    current = readDictationSettings(stored);
  }
  return current;
}

/** Changes some of them. If storage refuses, they count until the page
 *  closes, and `dictationSettingsUnsaved` says so. */
export function changeDictationSettings(change: Partial<DictationSettings>) {
  current = readDictationSettings({ ...dictationSettings(), ...change });
  try {
    localStorage.setItem(DICTATION_KEY, JSON.stringify(current));
    unsaved = false;
  } catch {
    unsaved = true;
  }
  listeners.forEach((notify) => notify());
}
export const dictationSettingsUnsaved = () => unsaved;

/** Calls `notify` when they change, in this tab or another. */
export function subscribeDictationSettings(notify: () => void) {
  const elsewhere = (event: StorageEvent) => {
    if (event.key !== null && event.key !== DICTATION_KEY) return;
    current = null;
    notify();
  };
  listeners.add(notify);
  window.addEventListener("storage", elsewhere);
  return () => {
    listeners.delete(notify);
    window.removeEventListener("storage", elsewhere);
  };
}
