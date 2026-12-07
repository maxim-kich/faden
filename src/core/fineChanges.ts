// The same document written two ways: as stored, and as the visual editor
// writes it ("* " bullets against "- ", "_a_" against "*a*", a setext title
// against "# "). Proofreads follow the text of the view that shows the
// document, so a switch of view changes their text by many small
// differences at once. Compared as an edit (textChanges.ts), differences
// close together count as one change, and suggestions between them would
// go. Here the two texts are compared exactly, line by line and then
// character by character inside each run of lines that differ, and each
// difference stays apart: only a suggestion whose own words differ is lost.
import type { TextChange } from "./textChanges";

/** Steps the comparison of lines may take before the differing part counts
 *  as one change (unrelated texts, mostly), which only loses more. */
const LINE_WORK = 50_000_000;
/** The same for the characters of one run of differing lines. */
const CHAR_WORK = 2_000_000;

/** Every difference between two texts, none joined to another: sorted, not
 *  overlapping, positions in `before`. Lines are matched by their words
 *  first (what a form changes is marks and spaces around them), then each
 *  matched line and each run of other lines compared character by
 *  character. */
export function fineChanges(before: string, after: string): TextChange[] {
  if (before === after) return [];
  const a = before.split(/(?<=\n)/);
  const b = after.split(/(?<=\n)/);
  const ids = new Map<string, number>();
  const id = (line: string) => {
    const words = line.replace(/[^\p{L}\p{N}]+/gu, "");
    let n = ids.get(words);
    if (n === undefined) ids.set(words, (n = ids.size));
    return n;
  };
  const lineStarts = (lines: string[]) => {
    const at = [0];
    for (const line of lines) at.push(at.at(-1)! + line.length);
    return at;
  };
  const aAt = lineStarts(a);
  const bAt = lineStarts(b);
  const runs = differences(Int32Array.from(a, id), Int32Array.from(b, id), {
    work: LINE_WORK,
  }) ?? [[0, a.length, 0, b.length]];
  const out: TextChange[] = [];
  /** Lines i..i2 against j..j2, compared whole, else line against line
   *  when there are as many on each side, else as one change. */
  const compare = (i: number, i2: number, j: number, j2: number) => {
    const whole = inRun(before, aAt[i], aAt[i2], after, bAt[j], bAt[j2]);
    if (whole) out.push(...whole);
    else if (i2 - i === j2 - j && i2 - i > 1)
      for (let k = 0; k < i2 - i; k++)
        compare(i + k, i + k + 1, j + k, j + k + 1);
    else
      out.push({
        from: aAt[i],
        to: aAt[i2],
        insert: after.slice(bAt[j], bAt[j2]),
      });
  };
  let i = 0;
  let j = 0;
  for (const [from, to, newFrom, newTo] of [
    ...runs,
    [a.length, a.length, b.length, b.length],
  ]) {
    // Matched lines: the same words, perhaps in another form.
    for (; i < from; i++, j++) if (a[i] !== b[j]) compare(i, i + 1, j, j + 1);
    if (from < to || newFrom < newTo) compare(from, to, newFrom, newTo);
    i = to;
    j = newTo;
  }
  return out;
}

/** The differences between two stretches, character by character, or null
 *  when that takes too long. */
function inRun(
  before: string,
  from: number,
  to: number,
  after: string,
  newFrom: number,
  newTo: number,
): TextChange[] | null {
  const codes = (text: string, i: number, j: number) => {
    const out = new Int32Array(j - i);
    for (let k = i; k < j; k++) out[k - i] = text.charCodeAt(k);
    return out;
  };
  const found = differences(
    codes(before, from, to),
    codes(after, newFrom, newTo),
    { work: CHAR_WORK },
  );
  return (
    found?.map(([i, i2, j, j2]) => ({
      from: from + i,
      to: from + i2,
      insert: after.slice(newFrom + j, newFrom + j2),
    })) ?? null
  );
}

type Hunk = [from: number, to: number, newFrom: number, newTo: number];

/**
 * The fewest insertions and deletions that turn `a` into `b` (Myers, in
 * linear space), as hunks that each replace `a[from..to]` with
 * `b[newFrom..newTo]`, in order. Null once it takes more than `work` steps.
 */
function differences(
  a: Int32Array,
  b: Int32Array,
  budget: { work: number },
): Hunk[] | null {
  const hunks: Hunk[] = [];
  const add = (i: number, i2: number, j: number, j2: number) => {
    const last = hunks.at(-1);
    if (last && last[1] === i && last[3] === j) {
      last[1] = i2;
      last[3] = j2;
    } else hunks.push([i, i2, j, j2]);
  };
  const walk = (i: number, i2: number, j: number, j2: number): boolean => {
    while (i < i2 && j < j2 && a[i] === b[j]) {
      i++;
      j++;
    }
    while (i < i2 && j < j2 && a[i2 - 1] === b[j2 - 1]) {
      i2--;
      j2--;
    }
    if (i === i2 || j === j2) {
      if (i < i2 || j < j2) add(i, i2, j, j2);
      return true;
    }
    const snake = middle(a, i, i2, b, j, j2, budget);
    if (!snake) return false;
    const [x, y, u, v] = snake;
    return walk(i, x, j, y) && walk(u, i2, v, j2);
  };
  return walk(0, a.length, 0, b.length) ? hunks : null;
}

/** The middle snake of the shortest edit between `a[i..i2]` and
 *  `b[j..j2]`, which differ at both ends: where it starts and ends. */
function middle(
  a: Int32Array,
  i: number,
  i2: number,
  b: Int32Array,
  j: number,
  j2: number,
  budget: { work: number },
): [number, number, number, number] | null {
  const n = i2 - i;
  const m = j2 - j;
  const delta = n - m;
  const odd = (delta & 1) !== 0;
  const max = Math.ceil((n + m) / 2) + 1;
  const off = max + 1;
  const forward = new Int32Array(2 * off + 1);
  const back = new Int32Array(2 * off + 1);
  for (let d = 0; d <= max; d++) {
    budget.work -= 2 * d + 1;
    if (budget.work < 0) return null;
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && forward[off + k - 1] < forward[off + k + 1])
          ? forward[off + k + 1]
          : forward[off + k - 1] + 1;
      let y = x - k;
      const x0 = x;
      const y0 = y;
      while (x < n && y < m && a[i + x] === b[j + y]) {
        x++;
        y++;
      }
      forward[off + k] = x;
      const c = delta - k;
      if (odd && c >= -(d - 1) && c <= d - 1 && x + back[off + c] >= n)
        return [i + x0, j + y0, i + x, j + y];
    }
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && back[off + k - 1] < back[off + k + 1])
          ? back[off + k + 1]
          : back[off + k - 1] + 1;
      let y = x - k;
      const x0 = x;
      const y0 = y;
      while (x < n && y < m && a[i2 - 1 - x] === b[j2 - 1 - y]) {
        x++;
        y++;
      }
      back[off + k] = x;
      const c = delta - k;
      if (!odd && c >= -d && c <= d && x + forward[off + c] >= n)
        return [i2 - x, j2 - y, i2 - x0, j2 - y0];
    }
  }
  return null;
}
