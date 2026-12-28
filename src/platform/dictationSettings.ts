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
  /** The languages to switch between, in the writer's order: dictation
   *  starts in the first. None once the writer has removed them all. */
  languages: string[];
  /** How the microphone and the key start and stop: with a press, held
   *  down, or either. */
  start: "both" | "tap" | "hold";
  /** One of VOICE_KEYS, or "none". */
  key: string;
  place: MicrophonePlace;
};
const DEFAULTS: DictationSettings = {
  languages: ["en", "uk"],
  start: "both",
  key: VOICE_KEYS[0].code,
  place: "bar",
};

/** What was stored, with the default for anything missing or unknown. The
 *  language dictation starts in is stored by itself too, as `language`: it
 *  wasn't always the first, and becomes that. */
export function readDictationSettings(stored: unknown): DictationSettings {
  const from = (stored && typeof stored === "object" ? stored : {}) as Partial<
    DictationSettings & { language: string }
  >;
  const known = (code: unknown) =>
    SPOKEN_LANGUAGES.some((language) => language.code === code);
  const listed = Array.isArray(from.languages)
    ? [...new Set(from.languages.filter(known))]
    : [];
  // Stored as empty, it stays so; with nothing in it that is known, it doesn't.
  const languages =
    listed.length || (Array.isArray(from.languages) && !from.languages.length)
      ? listed
      : DEFAULTS.languages;
  const first = languages.filter((code) => code === from.language);
  const oneOf = <T>(all: readonly T[], value: T | undefined, usual: T) =>
    all.includes(value!) ? value! : usual;
  return {
    languages: [...new Set([...first, ...languages])],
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
    // With `language`, for a version that reads the first one there.
    const stored = { language: current.languages[0], ...current };
    localStorage.setItem(DICTATION_KEY, JSON.stringify(stored));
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
