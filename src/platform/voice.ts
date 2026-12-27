// What dictation listens with. Speech is turned into words on the device
// (speech/deviceVoice.ts): no engine that sends sound anywhere belongs here.
// A scripted voice stands in for tests and previews (demoVoice.ts), only when
// the address asks for it.

export type VoiceError =
  | "blocked"
  | "no-microphone"
  /** The language isn't on this device. */
  | "no-language"
  | "other";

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
  /** Stops listening: the last words still come, however long that takes,
   *  then `onEnd`, always. */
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
export type LanguageState = {
  /** In bytes: once it is ready, the space its file takes here; before that,
   *  what there is to download. */
  size: number;
} & (
  | { state: "available" }
  /** `progress`: 0 to 1. */
  | { state: "downloading"; progress: number }
  | { state: "ready" }
  | { state: "failed"; why: DownloadProblem }
);
/** No connection, or it broke; the site doesn't have it now; what came isn't
 *  what was asked for; no room on this device. */
export type DownloadProblem = "network" | "unavailable" | "damaged" | "full";

export type Voice = {
  /** What turns the speech into words, for the writer to know: its license,
   *  and where that and its source are. */
  madeWith?: { name: string; license: string; url: string };
  /** Null for a language this voice doesn't know. The same object until it
   *  changes. */
  language(code: string): LanguageState | null;
  /** The languages it knows, by the file they share. */
  files(): string[][];
  /** The languages that come and go with this one. */
  together(code: string): string[];
  /** Calls `notify` when that changes for any language. */
  subscribe(notify: () => void): () => void;
  /** Downloads one that isn't ready, by the writer's wish only. */
  download(code: string): void;
  /** Stops its download. */
  cancel(code: string): void;
  /** Takes it off this device, or stops its download. It stays if one of the
   *  languages in `keep` needs what it needs. */
  remove(code: string, keep: string[]): void;
  /** Starts listening, also while the last words of an earlier one still
   *  come: then its own are told after that one's `onEnd`. `replaced`: the words the spoken ones will take the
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
  } else voice = await (await import("./speech/deviceVoice")).deviceVoice();
  return !!voice;
}
