// The text dictation speaks into, whichever editor holds it: the usual page
// and Scrolls (dictationRich.ts), or Markdown (dictationSource.ts). The rules
// are in dictation.ts, the same for both. Places are the editor's own
// positions in its text.
import type { DictationChange, DictationState } from "../core/dictationState";
import type { Range } from "../core/openWords";

export type Box = Pick<DOMRect, "left" | "top" | "bottom">;
export type Selected = { anchor: number; head: number };

/** Puts words in, or back, in place of a range. A step to undo of its own. */
export type Put = Range & {
  /** Words, or what `cut` gave. */
  what: unknown;
  /** The writer's caret or selection is elsewhere and stays as it is: right
   *  at the place, it stays before the words. */
  stays: boolean;
};
export type After = {
  /** The caret, or the selection. */
  select?: number | Selected;
  /** What dictation keeps from then on. Absent for a change that isn't
   *  dictation's own. */
  state?: DictationChange;
};

/** What dictation does with the editor's events (dictation.ts). */
export type DictationHandlers = {
  /** Before the editor's own keys. */
  keydown(event: KeyboardEvent): void;
  /** After every change, dictation's own too. */
  changed(what: { edited: boolean; shorter: boolean; selected: boolean }): void;
};

export interface DictationText {
  /** The editor's element. Its parent gets dictation's classes. */
  readonly dom: HTMLElement;
  /** The editor is gone from the page. */
  readonly gone: boolean;
  readonly focused: boolean;
  /** An input method is composing a word. */
  readonly composing: boolean;
  readonly state: DictationState;
  readonly selection: Range & Selected;
  /** The text as it is: another object after any change of it. */
  readonly version: object;
  /** The caret is before the first word, as a file opens. */
  readonly atStart: boolean;

  /** What stands there, with a line break between paragraphs. */
  read(from: number, to: number): string;
  /** What stands there, to put back. */
  cut(range: Range): unknown;
  /** The text of the paragraph before `from` and after `to`, as the writer
   *  reads it. */
  around(from: number, to: number): { before: string; after: string };
  /** The nearest place for words: in a line of text, between words. */
  landing(place: number): number;
  /** Where the words to be replaced begin, of a selection from there: a
   *  marker its first line is written with stays. */
  replacedFrom(place: number): number;
  /** Whether a line's text starts there. */
  lineStart(place: number): boolean;
  /** The file of a Scroll a place is in, by id. */
  fileOf(place: number): string | undefined;

  /** One change of the editor. `after` is given the place behind what was
   *  put in, and where any other place is by then. */
  change(
    put: Put | null,
    after: After | ((behind: number, map: (place: number) => number) => After),
  ): void;
  toEnd(): void;
  focus(): void;
  /** Takes over the caret the writer sees, which the browser may not have
   *  told the editor of yet. */
  readCaret(): void;

  box(place: number): Box;
  placeAt(x: number, y: number): number | undefined;
  /** 0 when it can't be told. */
  lineHeight(place: number): number;

  /** Makes room for dictation in the editor; returns what takes it out. */
  install(): () => void;
  handle(handlers: DictationHandlers | null): void;
  /** Calls `notify` on every change, until the returned function is called. */
  watch(notify: () => void): () => void;
}
