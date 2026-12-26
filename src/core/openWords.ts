// The open words of dictation: the range spoken since the writer last
// accepted, followed through every change of the text. Positions only: no
// editor, no browser.

export type Range = { from: number; to: number };
/** `from` to `to` was replaced by `size` of something new. */
export type TextEdit = Range & {
  size: number;
  /** The new text has a space, a line end or anything but letters in it. */
  breaks: boolean;
  /** Undo or redo made it. */
  history?: boolean;
};

/**
 * Where the open words are after an edit, null once none is left, and
 * whether the edit was made outside them.
 *
 * At either edge, letters belong to the word they touch: the writer is
 * putting it right. A space there is the writer going on by themselves,
 * unless the voice is still on (`listening`): then what is typed at its end
 * is part of what is being said.
 */
export function afterEdit(
  words: Range,
  edit: TextEdit,
  listening: boolean,
): { words: Range | null; outside: boolean } {
  const { from, to } = words;
  const end = edit.from + edit.size;
  const by = edit.size - (edit.to - edit.from);
  // All of them deleted, or taken back by an undo, which may also bring back
  // what they replaced.
  const all = edit.from <= from && edit.to >= to;
  if (all && (!edit.size || edit.history || edit.from < from || edit.to > to))
    return { words: null, outside: edit.from < from || edit.to > to };
  const inserted = edit.from === edit.to;
  const before =
    edit.from < from
      ? edit.to <= from
      : inserted && edit.from === from && edit.breaks;
  if (before) return { words: { from: from + by, to: to + by }, outside: true };
  const after =
    edit.to > to
      ? edit.from >= to
      : inserted && edit.from === to && edit.breaks && !listening;
  if (after) return { words, outside: true };
  // Across an edge: what is left of them.
  if (edit.from < from)
    return { words: { from: end, to: to + by }, outside: true };
  if (edit.to > to) return { words: { from, to: edit.from }, outside: true };
  return { words: { from, to: to + by }, outside: false };
}
