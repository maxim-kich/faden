// Where dictated words land in Markdown as it is written, and the text around
// them as a writer reads it: words go in as typed ones would, but never where
// they would break a line's marker or a link's address. Plain strings, line by
// line: no editor, no browser. How the words join that text is spokenText.ts.
import { betweenWords } from "./spokenText";

/** Indentation and quote marks. */
const QUOTES = /^[ \t]*(?:>[ \t]*)*/;
/** What a line may begin with ahead of its own text: list and task markers,
 *  one inside the other or in quotes, then a heading's or a table row's. */
const MARKERS =
  /^[ \t]*(?:(?:>[ \t]*|[-+*][ \t]+(?:\[[ xX]\][ \t]+)?|\d{1,9}[.)][ \t]+))*(?:#{1,6}[ \t]+|\|[ \t]*)?/;
/** From the end of a link's label to the end of its address. */
const ADDRESS = /\]\((?:[^()]|\([^()]*\))*\)/g;
/** Lines that are no part of a paragraph: headings, code fences, table rows,
 *  and lines without a word, such as a rule or a blank one. */
const APART = /^(?:#{1,6}[ \t]|```|~~~|\|)|^[^\p{L}\p{N}]*$/u;

/** In a file with Windows line ends the CR belongs to the line's end. */
const bare = (line: string) => line.replace(/\r$/, "");
const markers = (line: string) => MARKERS.exec(line)![0].length;
/** Without the marks of bold, italics and code at its end. */
const unmarked = (text: string) => text.replace(/[*_~`]+$/, "");
const quotes = (line: string) => QUOTES.exec(line)![0];

/** Whether nothing but the line's markers stands before `offset`. */
export const atTextStart = (line: string, offset: number) =>
  offset <= markers(bare(line));

/** Where what spoken words replace begins, of a selection that begins at
 *  `offset`: the line keeps its markers. */
export const behindMarkers = (line: string, offset: number) =>
  Math.max(offset, markers(bare(line)));

/** The nearest place in `line` for spoken words: behind its markers, behind a
 *  link's address, between words. */
export function markdownLanding(line: string, offset: number): number {
  const text = bare(line);
  const at = Math.max(markers(text), Math.min(offset, text.length));
  for (const { index, 0: address } of text.matchAll(ADDRESS)) {
    const end = index + address.length;
    if (at > index && at < end) return end;
  }
  return betweenWords(text, at);
}

/** Whether `line` goes on with the paragraph `above` is in. */
function goesOn(line: string, above: string): boolean {
  const quoted = quotes(line);
  if (markers(line) > quoted.length) return false;
  if (quoted.includes(">") && !quotes(above).includes(">")) return false;
  return !APART.test(above.slice(quotes(above).length));
}

/**
 * The text of a paragraph around `from` to `to`, places in the lines `first`
 * and `last` (the same line for a caret), for `joinSpoken`: without the
 * markers, and without the marks of bold, italics and code right at the
 * place, which hide the word or the space next to it. `above` and `below`
 * are the lines next to those; "" at an end of the text.
 */
export function markdownAround(
  first: { line: string; from: number; above: string },
  last: { line: string; to: number; below: string },
): { before: string; after: string } {
  const line = bare(first.line);
  const above = bare(first.above);
  const start = goesOn(line, above)
    ? unmarked(above.slice(markers(above))) + "\n"
    : "";
  const before = start + line.slice(markers(line), first.from);
  const end = bare(last.line);
  const below = bare(last.below);
  const more =
    goesOn(below, end) && !APART.test(below.slice(quotes(below).length));
  const after = end.slice(last.to).replace(/^[*_~`]+/, "");
  return {
    before: unmarked(before),
    after: after || (more ? "\n" : ""),
  };
}
