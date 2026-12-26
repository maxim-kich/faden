// What dictation listens with. Speech is turned into words on the device:
// no engine that sends sound anywhere belongs here. There is none yet, so
// dictation isn't offered; a scripted voice stands in for tests and previews
// (demoVoice.ts), and only when the address asks for it.

export type VoiceError = "blocked" | "no-microphone" | "other";

/** What the voice tells while it listens. Never from inside `listen`. */
export type VoiceEvents = {
  /** The words heard that may still change: all of them, each time. "" once
   *  there are none. */
  onInterim(words: string): void;
  /** Words that won't change any more, in place of the unsettled ones. */
  onFinal(words: string): void;
  /** Loudness, 0 to 1, many times a second. */
  onLevel(level: number): void;
  /** It no longer listens: told once, last, with what went wrong if
   *  something did. */
  onEnd(error?: VoiceError): void;
};

export type Listening = {
  /** Stops listening: the last words still come, then `onEnd`. */
  stop(): void;
  /** Stops at once. Nothing more is told. */
  cancel(): void;
  /** Goes on in another language, once the words so far have settled. */
  setLanguage(language: string): void;
  /** The writer took the unsettled words over as they are: from now on only
   *  words spoken after them are told. */
  settle(): void;
};

/** How far a language is on this device. Each is a file to download, or a
 *  part of one that several languages share. */
export type LanguageState =
  | { state: "available" }
  /** `progress`: 0 to 1. */
  | { state: "downloading"; progress: number }
  | { state: "ready" }
  | { state: "failed" };

export type Voice = {
  /** Null for a language this voice doesn't know. The same object until it
   *  changes. */
  language(code: string): LanguageState | null;
  /** Calls `notify` when that changes for any language. */
  subscribe(notify: () => void): () => void;
  /** Downloads one that isn't ready, by the writer's wish only. */
  download(code: string): void;
  /** Starts listening. `replaced`: the words the spoken ones will take the
   *  place of, as a hint. */
  listen(language: string, events: VoiceEvents, replaced: string): Listening;
};

let voice: Voice | null = null;
/** The voice to dictate with, once `loadVoice` found one. */
export const theVoice = () => voice;

/** Finds something to listen with. False: dictation can't be offered. */
export async function loadVoice(): Promise<boolean> {
  const asked = new URLSearchParams(location.search).get("voice");
  if (asked === "demo" || asked === "test") {
    const demo = await import("./demoVoice");
    voice = asked === "demo" ? demo.demoVoice : demo.testVoice;
  }
  return !!voice;
}
