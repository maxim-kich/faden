// Text that begins a line the way a Markdown mark does ("1986. A year",
// "# x", "- x", "---") is written with an escape sign, so that it is read
// again as the text it is. Only where the line really would be read as
// something else: "Mr. Smith", "3.5 km" and "#hashtag" stay as they are,
// since writers read their Markdown and export it, and a file that needs no
// escape is written letter for letter as it was.
import type { Token, Tokens } from "marked";

/** Where a paragraph stands, which decides how its lines are read: in a list
 *  item as its first, behind the item's mark (`alone`: nothing follows it in
 *  the item) or as a later one, or anywhere else. */
export type ParagraphPlace =
  { mark: "- " | "1. "; alone: boolean } | "later" | "block";

/** Lines that may be read as a mark: a heading's, a bullet's or a number's,
 *  or only dashes, equals signs, bars and colons (a rule, the line under a
 *  heading, a table's). `*`, `_`, `~`, backticks, `<` and `>` are always
 *  written escaped. */
const MARK = /^[ \t]*(?:#|(?:[-+]|\d{1,9}[.)])(?=\s|$)|[-=|:][-=|: \t]*$)/;
/** Enough of a line to know what it begins as. */
const beginning = (line: string) =>
  line.length > 20 ? `${line.slice(0, 20)}a` : line;
/** Indented as far as code is. */
const INDENTED = /^(?: {4}| {0,3}\t)/;

const isSpace = (token: Token) => token.type === "space";
const isText = (token: Token) =>
  token.type === "paragraph" || token.type === "text";

/** Whether `text` is read as one paragraph where it stands. */
function isParagraph(
  read: (markdown: string) => Token[],
  text: string,
  place: ParagraphPlace,
): boolean {
  if (place === "block") {
    const tokens = read(text);
    // Two lines that are nearly a table are read with their letters on lines
    // of their own.
    return tokens.length === 1 && isText(tokens[0]) && tokens[0].raw === text;
  }
  const later = place === "later";
  const [list, ...rest] = read(
    later ? `- a\n\n${text.replace(/^/gm, "  ")}` : place.mark + text,
  );
  if (!rest.every(isSpace) || list?.type !== "list") return false;
  const [item, ...more] = (list as Tokens.List).items;
  const tokens = item.tokens.filter((token) => !isSpace(token));
  if (more.length || tokens.length !== (later ? 2 : 1)) return false;
  if (tokens.every(isText)) return true;
  // The usual page reads "- 1. a", with nothing after it, as the text "1. a".
  const [only] = tokens;
  return (
    !later &&
    place.alone &&
    only.type === "list" &&
    (only as Tokens.List).ordered &&
    only.raw === item.text
  );
}

let escaping = true;
/** What `write` gives without the escapes: Markdown as Faden wrote it before
 *  it had them, to know a file saved then. */
export function withoutLineEscapes(write: () => string): string {
  escaping = false;
  try {
    return write();
  } finally {
    escaping = true;
  }
}

/** A paragraph's Markdown, escaped where a line of it would be read as
 *  something else. `read` is what reads it on the usual page. */
export function escapeLineStarts(
  markdown: string,
  place: ParagraphPlace,
  read: (markdown: string) => Token[],
): string {
  if (!escaping) return markdown;
  const lines = markdown.split("\n");
  // Where the paragraph a line is in begins: a blank line ends one.
  let start = 0;
  lines.forEach((line, i) => {
    if (!line.trim()) {
      start = i + 1;
      return;
    }
    if (i === start && INDENTED.test(line)) {
      // No sign escapes white space, but it can be written as a character.
      lines[i] = `&#${line.charCodeAt(0)};${line.slice(1)}`;
      return;
    }
    if (!MARK.test(line)) return;
    // Read with the line above it, which a line of a heading or a table goes
    // with, and with some text below it where there is any: "#tag" is read as
    // a mark in a list item then. Of a longer paragraph only how it begins
    // counts, so a line costs the same however many are above it.
    const above =
      i - start > 2
        ? [...lines.slice(start, start + 2).map(beginning), lines[i - 1]]
        : lines.slice(start, i);
    const text = [...above, line, ...(lines[i + 1]?.trim() ? ["a"] : [])].join(
      "\n",
    );
    if (!isParagraph(read, text, start ? "block" : place))
      lines[i] = line.replace(/^[ \t]*\d*/, "$&\\");
  });
  return lines.join("\n");
}
