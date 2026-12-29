import { diffArrays } from "diff";

type Line = { text: string; from: number; to: number };

/** The lines with something on them: paragraphs, and items of lists. An
 *  empty paragraph may be kept as `&nbsp;`. */
const linesOf = (text: string): Line[] =>
  [...text.matchAll(/^(?!&nbsp;\s*$).*\S/gm)].map(({ 0: line, index }) => ({
    text: line,
    from: index,
    to: index + line.length,
  }));

/** How much two texts have in common at their start, and then at their end. */
function shared(before: string, after: string) {
  const most = Math.min(before.length, after.length);
  let start = 0;
  while (start < most && before[start] === after[start]) start++;
  let end = 0;
  while (end < most - start && before.at(-1 - end) === after.at(-1 - end))
    end++;
  return { start, end };
}

/** The lines around `own` that changed, and what they became: `was` from
 *  `from` to `to`, `now` from `newFrom` to `newTo`. For a line that didn't
 *  change, that line alone. */
function changeAt(was: Line[], now: Line[], own: number) {
  const parts = diffArrays(
    was.map((l) => l.text),
    now.map((l) => l.text),
    { maxEditLength: 2000 },
  );
  // Too much to compare: all of it changed.
  if (!parts) return { from: 0, to: was.length, newFrom: 0, newTo: now.length };
  let [from, to, newFrom, newTo] = [0, 0, 0, 0];
  for (const { removed, added, count } of parts) {
    if (removed) to += count;
    else if (added) newTo += count;
    else {
      if (own < to) break;
      if (own < to + count) {
        newFrom = newTo + own - to;
        return { from: own, to: own + 1, newFrom, newTo: newFrom + 1 };
      }
      from = to += count;
      newFrom = newTo += count;
    }
  }
  return { from, to, newFrom, newTo };
}

function placeIn(before: string, after: string, offset: number) {
  const was = linesOf(before);
  const now = linesOf(after);
  if (!was.length) return after.length;
  // An empty line belongs to the one above it.
  const own = Math.max(0, was.filter((l) => l.from <= offset).length - 1);
  const { from, to, newFrom, newTo } = changeAt(was, now, own);
  const old = was.slice(from, to);
  const became = now.slice(newFrom, newTo);
  if (became.length) {
    if (offset >= before.trimEnd().length) return after.length;
    // At its words, also in a paragraph that was split or joined to another.
    const start = old[0].from;
    const text = before.slice(start, old.at(-1)!.to);
    const newEnd = became.at(-1)!.to;
    const same = shared(text, after.slice(became[0].from, newEnd));
    const at = offset - start;
    if (at < same.start) return became[0].from + at;
    if (at > text.length - same.end)
      return Math.min(
        newEnd + at - text.length,
        now[newTo]?.from ?? after.length,
      );
  }
  // Its own paragraph reworded, or the end of the nearest above still there.
  for (let i = own; i >= from; i--)
    for (const line of became) {
      const { text } = was[i];
      const { start, end } = shared(text, line.text);
      if ((start + end) * 2 <= Math.min(text.length, line.text.length))
        continue;
      if (i < own) return line.to;
      const at = offset - was[own].from;
      return at >= text.length - end
        ? line.to + at - text.length
        : line.from + Math.min(at, line.text.length - end);
    }
  return now[newFrom - 1]?.to ?? now[0]?.from ?? 0;
}

/** Where a caret at `offset` in `before` goes in `after`, the same text
 *  changed elsewhere: it stays at its words, and at the end of the text it
 *  stays at the end, where the writer goes on. If its paragraph was removed,
 *  it goes to the end of the one before, or to the start of the text if
 *  there is none. */
export function movedOffset(before: string, after: string, offset: number) {
  // On an empty line above the first paragraph it may have no such line now.
  const at = placeIn(before, after, offset);
  return Math.max(0, Math.min(at, after.length));
}
