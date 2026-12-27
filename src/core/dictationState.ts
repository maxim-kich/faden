// What dictation keeps beside the text while it is on: where the voice's
// words land, and which words are open (spoken since the last accept). The
// editor keeps it in its own state (ui/dictationRich.ts, for Markdown
// ui/dictationSource.ts) and has it follow every change of the text; it is
// never saved. What changes it on purpose is ui/dictation.ts.
import { afterEdit, type Range, type TextEdit } from "./openWords";

/** The words spoken since the writer last accepted. */
export type OpenWords = Range & {
  /** What they took the place of, to bring back when declined, as the editor
   *  cut it out. */
  replaced: unknown;
  /** A space of their own stands before them, or after. */
  lead: boolean;
  trail: boolean;
};
/** Where a recording's words go. */
export type Place = {
  /** Where the words land. */
  point: number;
  /** Selected as it began: the first words take its place. */
  replace: Range | null;
  /** The writer has accepted, and the last words are still to come: what is
   *  typed there goes behind them. */
  closing: boolean;
};
export type DictationState = Place & {
  /** While it listens: the element that stands in the text at the voice. */
  mark: object | null;
  open: OpenWords | null;
  /** The recordings after this one: theirs wait until its last words are in. */
  next: Place[];
  /** Words that have just settled, darkening. */
  fresh: Range[];
};
export type DictationChange = Partial<DictationState> & { settled?: Range };

export const noDictation: DictationState = {
  mark: null,
  point: 0,
  replace: null,
  open: null,
  closing: false,
  next: [],
  fresh: [],
};

/** What happened in the editor. */
export type Moved = {
  /** The text changed. */
  edited: boolean;
  /** The caret or the selection was set. */
  selected: boolean;
  /** The app changed the text, following its files: that isn't writing. */
  byApp: boolean;
  /** Where a place is now; with something put in right there, before it (-1)
   *  or behind it (1). */
  map(place: number, side: -1 | 1): number;
  /** The changes, each in the text as the ones before left it. */
  edits: TextEdit[];
  /** Whether the text of a range before is that of a range now. */
  same(before: Range, now: Range): boolean;
};

/** The open words after a change of the text the voice didn't make. */
function follow({ edits, byApp }: Moved, open: OpenWords, listening: boolean) {
  let words: OpenWords | null = open;
  for (const edit of edits) {
    if (!words) break;
    const { words: range, outside } = afterEdit(words, edit, listening);
    // Writing on elsewhere accepts them, once the voice is off.
    const goesOn: boolean = outside && !byApp;
    words = range && (listening || !goesOn) ? { ...words, ...range } : null;
  }
  return words;
}

/** Where the words to be replaced are after a change, unless it changed
 *  them. */
function mapReplaced({ map, same }: Moved, range: Range | null): Range | null {
  if (!range) return null;
  const now = { from: map(range.from, 1), to: map(range.to, -1) };
  return now.from < now.to && same(range, now) ? now : null;
}

/** `old` after `moved`, and with what dictation itself changes (`own`).
 *  `near`: the nearest place for words. */
export function nextDictation(
  old: DictationState,
  moved: Moved,
  own: DictationChange | undefined,
  near: (place: number) => number,
): DictationState {
  const { settled, ...change } = own ?? {};
  const { edited, selected, map } = moved;
  const next = { ...old };
  if (edited) {
    next.fresh = old.fresh
      .map(({ from, to }) => ({ from: map(from, 1), to: map(to, -1) }))
      .filter(({ from, to }) => from < to);
    next.point = map(old.point, old.closing ? -1 : 1);
    next.next = old.next.map(({ point, closing, replace }) => ({
      // The words of the recording before come first, also here.
      point: map(point, closing && !settled ? -1 : 1),
      replace: mapReplaced(moved, replace),
      closing,
    }));
    if (old.open) next.open = follow(moved, old.open, !!old.mark);
  }
  // Selecting something else, or typing, keeps what was selected: for the
  // recordings that wait too, unless dictation itself did it. Once accepted,
  // only a change of those words does.
  if (selected || edited) {
    next.replace = old.closing ? mapReplaced(moved, old.replace) : null;
    if (!own)
      next.next = next.next.map((place) =>
        place.closing ? place : { ...place, replace: null },
      );
  }
  Object.assign(next, change);
  // Words that replace others land where those end, whatever came in there.
  if (next.replace) next.point = next.replace.to;
  else if (next.mark) next.point = near(next.point);
  next.next = next.next.map((place) =>
    place.replace ? { ...place, point: place.replace.to } : place,
  );
  if (settled) next.fresh = [...next.fresh, settled];
  return next;
}
