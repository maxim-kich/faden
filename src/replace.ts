/**
 * Find and replace: one matcher for the visual editor, the Markdown source
 * view and every file in the project.
 *
 * In Markdown text, only what the writer reads is searched. Link and image
 * addresses, image descriptions, `[[wikilink]]` targets, reference
 * definitions, HTML tags and comments are left exactly as they are; the
 * words of a link (`[these words](…)`) and a wikilink's label
 * (`[[target|this label]]`) are searched. Replacing splices the matched
 * characters only, so line endings, spacing and the rest of the file keep
 * their bytes.
 */

export type FindOptions = {
  query: string;
  matchCase?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
};
export type TextMatch = {
  from: number;
  to: number;
  /** Capture groups, for `$1` in a regular-expression replacement. */
  groups: (string | undefined)[];
  named?: Record<string, string | undefined>;
};

const WORD = "[\\p{L}\\p{N}\\p{M}_]";

/** The search as a regular expression, or an error message when it is not valid. */
export function findPattern(options: FindOptions): RegExp | string | null {
  if (!options.query) return null;
  let source = options.regex
    ? options.query
    : options.query.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
  if (options.wholeWord) source = `(?<!${WORD})(?:${source})(?!${WORD})`;
  try {
    return new RegExp(source, `gmu${options.matchCase ? "" : "i"}`);
  } catch {
    return "Not a valid pattern";
  }
}

/** Every non-empty match of `pattern` in `text`. */
export function matchText(
  text: string,
  pattern: RegExp,
  limit = Infinity,
): TextMatch[] {
  const found: TextMatch[] = [];
  pattern.lastIndex = 0;
  for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
    if (!m[0].length) {
      // An empty match (such as `^` or `x*`) replaces nothing; step past it.
      pattern.lastIndex =
        m.index + (text.codePointAt(m.index)! > 0xffff ? 2 : 1);
      if (pattern.lastIndex > text.length) break;
      continue;
    }
    found.push({
      from: m.index,
      to: m.index + m[0].length,
      groups: m.slice(1),
      ...(m.groups ? { named: { ...m.groups } } : {}),
    });
    if (found.length >= limit) break;
  }
  return found;
}

/**
 * The replacement for one match. In regular-expression mode `$1`, `$<name>`,
 * `$&` and `$$` work as in JavaScript; otherwise the text is used as typed.
 */
export function replacementFor(
  match: TextMatch,
  /** The matched text. */
  whole: string,
  replacement: string,
  regex = false,
): string {
  if (!regex) return replacement;
  return replacement.replace(
    /\$(\$|&|<([^>]*)>|(\d{1,2}))/g,
    (token, kind: string, name?: string, digits?: string) => {
      if (kind === "$") return "$";
      if (kind === "&") return whole;
      if (name !== undefined)
        return match.named && name in match.named
          ? (match.named[name] ?? "")
          : token;
      let index = Number(digits);
      // `$12` with only one group means group 1 followed by "2".
      if (index > match.groups.length && digits!.length === 2) {
        index = Number(digits![0]);
        if (index >= 1 && index <= match.groups.length)
          return (match.groups[index - 1] ?? "") + digits![1];
        return token;
      }
      return index >= 1 && index <= match.groups.length
        ? (match.groups[index - 1] ?? "")
        : token;
    },
  );
}

type Span = { from: number; to: number; object?: boolean };
/**
 * Parts of Markdown that are not text the writer reads: addresses and
 * targets, image syntax, definitions, HTML. Also returns code spans and
 * blocks, where text is searched but a replacement goes in literally.
 */
export function markdownSpans(markdown: string): {
  hidden: Span[];
  code: Span[];
} {
  const hidden: Span[] = [];
  const code: Span[] = [];
  const add = (list: Span[], from: number, to: number, object = false) => {
    if (to > from) list.push(object ? { from, to, object } : { from, to });
  };
  const addObject = (m: RegExpExecArray) =>
    add(hidden, m.index, m.index + m[0].length, true);
  // Fenced code blocks: the fences are syntax, the lines between are text.
  const fence = /^( {0,3})(`{3,}|~{3,})[^\n]*$/gm;
  let open: { char: string; length: number; end: number } | null = null;
  for (let m = fence.exec(markdown); m; m = fence.exec(markdown)) {
    const marker = m[2];
    if (!open) {
      if (
        marker[0] === "`" &&
        m[0].slice(m[1].length + marker.length).includes("`")
      )
        continue;
      add(hidden, m.index, m.index + m[0].length);
      open = {
        char: marker[0],
        length: marker.length,
        end: m.index + m[0].length,
      };
    } else if (
      marker[0] === open.char &&
      marker.length >= open.length &&
      !m[0].slice(m[1].length + marker.length).trim()
    ) {
      add(code, open.end, m.index);
      add(hidden, m.index, m.index + m[0].length);
      open = null;
    }
  }
  if (open) add(code, open.end, markdown.length);
  const inCode = (at: number) =>
    code.some((span) => at >= span.from && at < span.to);
  const scan = (pattern: RegExp, each: (m: RegExpExecArray) => void) => {
    pattern.lastIndex = 0;
    for (let m = pattern.exec(markdown); m; m = pattern.exec(markdown))
      if (!inCode(m.index)) each(m);
  };
  // Inline code: text, replaced literally.
  scan(/(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g, (m) =>
    add(code, m.index + m[1].length, m.index + m[0].length - m[1].length),
  );
  const inInlineCode = (at: number) =>
    code.some((span) => at >= span.from - 1 && at < span.to + 1);
  const hide = (pattern: RegExp, each: (m: RegExpExecArray) => void) =>
    scan(pattern, (m) => {
      if (!inInlineCode(m.index)) each(m);
    });
  // HTML comments and tags.
  hide(/<!--[\s\S]*?-->/g, (m) => add(hidden, m.index, m.index + m[0].length));
  hide(/<\/?[A-Za-z][\w-]*(?:\s[^<>]*)?\/?>/g, (m) =>
    add(hidden, m.index, m.index + m[0].length),
  );
  // Autolinks and bare addresses.
  hide(/<(?:[a-z][a-z\d+.-]*:[^\s<>]*|[^\s<>@]+@[^\s<>]+)>/gi, addObject);
  hide(/(?:\b[a-z][a-z\d+.-]*:\/\/|\bwww\.)[^\s<>()]+/gi, addObject);
  hide(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, addObject);
  // Reference definitions: `[label]: address "title"`.
  hide(/^ {0,3}\[[^\]\n]+\]:[^\n]*$/gm, (m) =>
    add(hidden, m.index, m.index + m[0].length),
  );
  // Wikilinks: the target is hidden, a `|label` is text.
  hide(/\[\[([^\]\n|]*)(\|[^\]\n]*)?\]\]/g, (m) => {
    if (!m[2]) return addObject(m);
    add(hidden, m.index, m.index + 2 + m[1].length + 1);
    add(hidden, m.index + m[0].length - 2, m.index + m[0].length);
  });
  // Images, whole: the description is not shown as text.
  hide(
    /!\[(?:\\.|[^\\\]\n])*\]\((?:<[^>\n]*>|\\.|[^\\()\s]|\([^()\s]*\))*(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?\s*\)/g,
    addObject,
  );
  hide(/!\[(?:\\.|[^\\\]\n])*\]\[[^\]\n]*\]/g, addObject);
  // Inline links: from `](` to the closing parenthesis.
  hide(
    /\]\((?:<[^>\n]*>|\\.|[^\\()\s]|\([^()\s]*\))*(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?\s*\)/g,
    (m) => add(hidden, m.index, m.index + m[0].length),
  );
  // Footnote references and their definitions' labels.
  hide(/\[\^[^\]\n]+\]/g, addObject);
  // Reference links: `[words][label]`, the label is hidden.
  hide(/\]\[[^\]\n]*\]/g, (m) => add(hidden, m.index, m.index + m[0].length));
  return { hidden, code };
}

/**
 * Matches in the Markdown source view, where the writer reads the raw text:
 * everything but the hidden parts of {@link markdownSpans}.
 */
export function findInSource(
  markdown: string,
  pattern: RegExp,
  limit = Infinity,
): (TextMatch & { code: boolean })[] {
  const all = matchText(markdown, pattern);
  if (!all.length) return [];
  const spans = markdownSpans(markdown);
  const hidden = merge(spans.hidden),
    code = merge(spans.code);
  // Matches and merged spans are both in order: walk them together.
  let h = 0,
    c = 0;
  const result: (TextMatch & { code: boolean })[] = [];
  for (const m of all) {
    while (h < hidden.length && hidden[h].to <= m.from) h++;
    while (c < code.length && code[c].to <= m.from) c++;
    if (h < hidden.length && hidden[h].from < m.to) continue;
    const span = code[c];
    const overlapsCode = !!span && span.from < m.to;
    const inCode = overlapsCode && m.from >= span.from && m.to <= span.to;
    // A match that starts in code and ends outside it changes structure.
    if (overlapsCode && !inCode) continue;
    result.push({ ...m, code: inCode });
    if (result.length >= limit) break;
  }
  return result;
}
function merge(spans: Span[]): Span[] {
  const sorted = [...spans].sort((a, b) => a.from - b.from);
  const merged: Span[] = [];
  for (const span of sorted) {
    const last = merged.at(-1);
    if (last && span.from <= last.to) last.to = Math.max(last.to, span.to);
    else merged.push({ ...span });
  }
  return merged;
}

/**
 * Typed text placed in Markdown, escaped so it reads the same and adds no
 * formatting, links, tags or entities. At the start of a line, characters
 * that would begin a heading, quote, list or table are escaped too.
 */
export function escapeMarkdownText(text: string, lineStart = false): string {
  let escaped = text
    .replace(/[\\`*_[\]<>~]/g, "\\$&")
    .replace(/&(?=#?\w+;)/g, "\\&");
  if (lineStart)
    escaped = escaped
      .replace(/^([ \t]*)([#>+\-=|])/, "$1\\$2")
      .replace(/^([ \t]*\d+)([.)])/, "$1\\$2");
  return escaped;
}

type Replaceable = TextMatch & {
  code?: boolean;
  /** The matched text as read; defaults to the Markdown it covers. */
  text?: string;
  lineStart?: boolean;
  /** Crosses formatting: never replaced. */
  crosses?: boolean;
};
/** Applies the chosen matches to Markdown; nothing else in it changes. */
export function replaceInMarkdown(
  markdown: string,
  matches: readonly Replaceable[],
  replacement: string,
  regex = false,
): string {
  let result = "";
  let cursor = 0;
  for (const m of [...matches].sort((a, b) => a.from - b.from)) {
    if (m.from < cursor || m.crosses) continue;
    const text = replacementFor(
      m,
      m.text ?? markdown.slice(m.from, m.to),
      replacement,
      regex,
    );
    result +=
      markdown.slice(cursor, m.from) +
      (m.code ? text : escapeMarkdownText(text, m.lineStart));
    cursor = m.to;
  }
  return result + markdown.slice(cursor);
}

/** The line around a match, shortened to about `width` characters. */
export function matchContext(
  text: string,
  match: Pick<TextMatch, "from" | "to">,
  width = 90,
  /** `text` is already readable text, not Markdown. */
  readableText = false,
): { before: string; match: string; after: string } {
  const start = text.lastIndexOf("\n", match.from - 1) + 1;
  let end = text.indexOf("\n", match.to);
  if (end < 0) end = text.length;
  let before = text.slice(start, match.from).replace(/\r/g, "");
  let after = text.slice(match.to, end).replace(/\r$/, "");
  // Line-start syntax (headings, quotes, list markers) is not context.
  if (!readableText)
    before = before.replace(
      /^\s{0,3}(?:>\s*)*(?:#{1,6}\s+|(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)?/,
      "",
    );
  if (!readableText) {
    before = readable(before);
    after = readable(after);
  }
  const room = Math.max(10, width - (match.to - match.from));
  const lead = Math.floor(room * 0.4);
  if (before.length > lead) {
    const cut = before.slice(before.length - lead);
    const space = cut.indexOf(" ");
    before =
      "…" + (space >= 0 && space < cut.length - 1 ? cut.slice(space + 1) : cut);
  }
  const tail = room - before.length;
  if (after.length > tail) {
    const cut = after.slice(0, Math.max(0, tail));
    const space = cut.lastIndexOf(" ");
    after = (space > 0 ? cut.slice(0, space) : cut) + "…";
  }
  return { before, match: text.slice(match.from, match.to), after };
}

/** Context for display: Markdown syntax around the words is left out. */
function readable(text: string): string {
  return text
    .replace(/!\[([^\]\n]*)\]\([^)\n]*\)/g, "")
    .replace(/\[\[([^\]|\n]*)\|([^\]\n]*)\]\]/g, "$2")
    .replace(/\[\[([^\]\n]*)\]\]/g, "$1")
    .replace(/\]\([^)\n]*\)/g, "")
    .replace(/\]\[[^\]\n]*\]/g, "")
    .replace(/(\*\*|__|~~|\*|`)/g, "")
    .replace(/\[/g, "")
    .replace(/\\([\\`*_[\]<>#!])/g, "$1");
}
