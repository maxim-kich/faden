// The same document written two ways: as stored, and as the visual editor
// writes it ("* " bullets against "- ", "_a_" against "*a*", a setext title
// against "# "). Proofreads follow the text of the view that shows the
// document, so a switch of view changes their text by many small
// differences at once. Compared as an edit (textChanges.ts), differences
// close together count as one change, and suggestions between them would
// go. Here each difference stays apart, so only a suggestion whose own
// words differ is lost.
import type { TextChange } from "./textChanges";

/** Characters that must agree after a difference for it to end there. */
const AGREE = 4;
/** How far a difference is looked for, on both sides together, before a
 *  stretch this long counts as one difference. */
const REACH = 400;

/** Every difference between two texts, none joined to another: sorted, not
 *  overlapping, positions in `before`. Each is the smallest that lets the
 *  texts agree again right after it, so the words of a text written in two
 *  forms stay outside them. */
export function fineChanges(before: string, after: string): TextChange[] {
  const out: TextChange[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (before[i] === after[j] && i < before.length && j < after.length) {
      i++;
      j++;
      continue;
    }
    const [di, dj] = resync(before, after, i, j);
    out.push({ from: i, to: i + di, insert: after.slice(j, j + dj) });
    i += di;
    j += dj;
  }
  return out;
}

/** The fewest characters to leave out of each text from `i` and `j` for
 *  them to agree again, for AGREE characters or to both their ends. */
function resync(a: string, b: string, i: number, j: number): [number, number] {
  for (let d = 1; d <= REACH; d++)
    for (let di = 0; di <= d; di++) {
      const x = i + di;
      const y = j + d - di;
      if (x > a.length || y > b.length) continue;
      let k = 0;
      while (k < AGREE && x + k < a.length && a[x + k] === b[y + k]) k++;
      if (k === AGREE || (x + k === a.length && y + k === b.length))
        return [di, d - di];
    }
  return [Math.min(REACH, a.length - i), Math.min(REACH, b.length - j)];
}
