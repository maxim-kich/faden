// The writer's choices for dictation, kept on this device in localStorage:
// never in the writing, its settings or a backup. What is stored may come
// from another version, so each choice is checked and falls back alone.
import { SPOKEN_LANGUAGES } from "../core/spokenText";
import { mac } from "../platform";

// New name: see tests/kept-names.test.js.
export const DICTATION_KEY = "faden.dictation";

/** The keys that can start and stop dictation on their own, the default
 *  first. Kept by where they are on the keyboard (`event.code`), as only
 *  that tells right from left; so they can't be among the shortcuts of
 *  keybindings.ts, whose keys are kept by what they type. */
export const VOICE_KEYS: readonly { code: string; label: string }[] = mac
  ? [
      { code: "AltRight", label: "Right ⌥ Option" },
      { code: "MetaRight", label: "Right ⌘ Command" },
      { code: "ShiftRight", label: "Right ⇧ Shift" },
    ]
  : [
      { code: "ControlRight", label: "Right Ctrl" },
      { code: "ShiftRight", label: "Right Shift" },
    ];

/** Beside the formatting bar; on the right under the icons; in the margin
 *  at the line. */
export type MicrophonePlace = "bar" | "right" | "line";

export type DictationSettings = {
  /** The language dictation starts with: one of `languages`. */
  language: string;
  /** The ones to switch between, in the order they were added; never none. */
  languages: string[];
  /** How the microphone and the key start and stop: with a press, held
   *  down, or either. */
  start: "both" | "tap" | "hold";
  /** One of VOICE_KEYS, or "none". */
  key: string;
  place: MicrophonePlace;
};
const DEFAULTS: DictationSettings = {
  language: "en",
  languages: ["en", "de", "uk"],
  start: "both",
  key: VOICE_KEYS[0].code,
  place: "bar",
};

/** What was stored, with the default for anything missing or unknown. */
export function readDictationSettings(stored: unknown): DictationSettings {
  const from = (
    stored && typeof stored === "object" ? stored : {}
  ) as Partial<DictationSettings>;
  const known = (code: unknown) =>
    SPOKEN_LANGUAGES.some((language) => language.code === code);
  const listed = Array.isArray(from.languages)
    ? [...new Set(from.languages.filter(known))]
    : [];
  const languages = listed.length ? listed : DEFAULTS.languages;
  const oneOf = <T>(all: readonly T[], value: T | undefined, usual: T) =>
    all.includes(value!) ? value! : usual;
  return {
    language: oneOf(languages, from.language, languages[0]),
    languages,
    start: oneOf(["both", "tap", "hold"], from.start, DEFAULTS.start),
    key: oneOf(
      [...VOICE_KEYS.map(({ code }) => code), "none"],
      from.key,
      DEFAULTS.key,
    ),
    place: oneOf(["bar", "right", "line"], from.place, DEFAULTS.place),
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
/** Back to the default key. */
export const resetVoiceKey = () =>
  changeDictationSettings({ key: DEFAULTS.key });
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
