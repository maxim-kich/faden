/** Where a caret at `offset` in `before` goes in `after`, the same text
 *  changed elsewhere: it stays at its words, and at the end of the text it
 *  stays at the end, where the writer goes on. */
export function movedOffset(before: string, after: string, offset: number) {
  if (offset >= before.trimEnd().length) return after.length;
  const most = Math.min(before.length, after.length);
  let start = 0;
  while (start < most && before[start] === after[start]) start++;
  if (offset <= start) return offset;
  let end = 0;
  while (end < most - start && before.at(-1 - end) === after.at(-1 - end))
    end++;
  return offset >= before.length - end
    ? offset + after.length - before.length
    : Math.min(offset, after.length - end);
}
