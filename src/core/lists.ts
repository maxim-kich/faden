/** Which kind of list the lines a Markdown selection touches already are. */

export type ListKind = "bulletList" | "orderedList";

const MARKERS: Record<ListKind, RegExp> = {
  // After the indentation and any quote marks.
  bulletList: /^[ \t]*(?:>[ \t]?)*[ \t]*[-+*][ \t]+/,
  orderedList: /^[ \t]*(?:>[ \t]?)*[ \t]*\d+[.)][ \t]+/,
};

/** Whether every line with text from `from` to `to` in `markdown` starts
    with the marker of that kind of list. */
export function linesAreList(
  markdown: string,
  from: number,
  to: number,
  kind: ListKind,
): boolean {
  const start = Math.max(
    markdown.lastIndexOf("\n", from - 1),
    markdown.lastIndexOf("\r", from - 1),
  );
  const ends = [markdown.indexOf("\n", to), markdown.indexOf("\r", to)].filter(
    (i) => i >= 0,
  );
  const end = ends.length ? Math.min(...ends) : markdown.length;
  const lines = markdown
    .slice(start + 1, end)
    .split(/\r\n|\n|\r/)
    .filter((line) => line.trim());
  return lines.length > 0 && lines.every((line) => MARKERS[kind].test(line));
}
