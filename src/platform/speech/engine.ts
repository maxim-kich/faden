// What a speech engine does for dictation. Another one can take tinyasr's
// place behind this: only worker.ts names tinyasr, and manifest.json its files.

/** Words, as an engine has them so far. */
export type Heard = {
  /** Words since the last call that won't change any more. */
  settled: string;
  /** All the words after those, which still can. */
  open: string;
};

/** One recording in one language. */
export type Listener = {
  /** Mono sound, 16,000 samples a second. Null: nothing new. */
  push(sound: Float32Array): Heard | null;
  /** The last words. The listener can't be used afterwards. */
  finish(): Heard;
  /** Ends it without the last words. */
  drop(): void;
};

export type SpeechEngine = {
  /** Takes in a file and the languages in it. */
  load(languages: string[], file: Uint8Array): void;
  loaded(language: string): boolean;
  listen(language: string): Listener;
};
