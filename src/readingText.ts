/**
 * The text of a Markdown file as the writer reads it, with every character
 * mapped back to the Markdown it came from, so a search across files finds
 * what the open-document search finds: "the red door" in `the **red**
 * door`, `5 \* 3`, `&amp;`, and phrases across a soft line break.
 *
 * Each block (paragraph, heading, list item, table cell, code block) is
 * searched on its own, as the visual editor searches each block. Syntax
 * that is left out marks a boundary: a match that crosses one (part bold,
 * part not) would have to rewrite formatting, so it is reported but not
 * replaced. Images and addresses stand in as one object character that no
 * match crosses.
 */
import { markdownSpans, matchText, type TextMatch } from "./replace";

export const OBJECT = "￼";

export type MarkdownMatch = TextMatch & {
  /** Replaced as typed (inside code) rather than escaped. */
  code: boolean;
  /** The matched text as read, for `$&` and the preview. */
  text: string;
  /** The match starts a line, where `#`, `>` or `1.` would become syntax. */
  lineStart: boolean;
  /** Crosses formatting (such as half a bold phrase); left for the writer. */
  crosses: boolean;
  /** The block's readable text, and where the match is in it. */
  block: string;
  at: number;
  end: number;
};

type Piece = { from: number; to: number; hard?: boolean };
type Block = { pieces: Piece[]; code: boolean };

const TEXT = 0,
  SYNTAX = 1,
  ESCAPE = 2,
  OBJECT_START = 3,
  CODE = 4,
  LITERAL = 5;

/** The blocks of a document, as ranges of each line's text. */
function blocks(md: string): Block[] {
  const result: Block[] = [];
  let current: Block | null = null;
  let fence: { char: string; length: number; indent: number } | null = null;
  const flush = () => {
    if (current?.pieces.length) result.push(current);
    current = null;
  };
  const push = (piece: Piece) => {
    if (piece.to <= piece.from) return;
    current ??= { pieces: [], code: false };
    current.pieces.push(piece);
  };
  for (let start = 0; start <= md.length;) {
    const newline = md.indexOf("\n", start);
    const lineEnd = newline < 0 ? md.length : newline;
    const end =
      lineEnd > start && md[lineEnd - 1] === "\r" ? lineEnd - 1 : lineEnd;
    const line = md.slice(start, end);
    const at = start;
    start = lineEnd + 1;
    if (fence) {
      const close = /^( {0,3})(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (
        close &&
        close[2][0] === fence.char &&
        close[2].length >= fence.length
      ) {
        if (!current) current = { pieces: [], code: true };
        // An empty code block is still a block.
        flush();
        fence = null;
        continue;
      }
      const indent = Math.min(fence.indent, line.match(/^ */)![0].length);
      current ??= { pieces: [], code: true };
      current.pieces.push({ from: at + indent, to: end });
      continue;
    }
    // Quote markers, then the block's own syntax.
    let p = 0;
    for (
      let q = /^ {0,3}>[ \t]?/.exec(line);
      q;
      q = /^ {0,3}>[ \t]?/.exec(line.slice(p))
    )
      p += q[0].length;
    const rest = line.slice(p);
    if (!rest.trim()) {
      flush();
      continue;
    }
    const open = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(rest);
    if (open && !(open[2][0] === "`" && open[3].includes("`"))) {
      flush();
      fence = {
        char: open[2][0],
        length: open[2].length,
        indent: open[1].length,
      };
      current = { pieces: [], code: true };
      continue;
    }
    if (/^ {0,3}(?:=+|-+)[ \t]*$/.test(rest) && current && !current.code) {
      flush(); // A setext heading's underline.
      continue;
    }
    if (/^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(rest)) {
      flush(); // A thematic break.
      continue;
    }
    const heading = /^ {0,3}#{1,6}(?:[ \t]+|$)/.exec(rest);
    if (heading) {
      flush();
      const text = rest
        .slice(heading[0].length)
        .replace(/(?:[ \t]+#+)?[ \t]*$/, "");
      const from = at + p + heading[0].length;
      push({ from, to: from + text.length });
      flush();
      continue;
    }
    if (
      /^ {0,3}\[[^\]\n]+\]:/.test(rest) ||
      (/\|/.test(rest) &&
        /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/.test(
          rest,
        ))
    ) {
      flush(); // A reference definition or a table's delimiter row.
      continue;
    }
    const item = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)/.exec(rest);
    if (item) {
      flush();
      p += item[0].length;
      const task = /^\[[ xX]\][ \t]+/.exec(line.slice(p));
      if (task) p += task[0].length;
    }
    if (line.slice(p).trimStart().startsWith("|")) {
      // A table row: each cell is a block.
      flush();
      let cell = p;
      for (let i = p; i <= line.length; i++) {
        if (i < line.length && (line[i] !== "|" || line[i - 1] === "\\"))
          continue;
        const text = line.slice(cell, i);
        const lead = text.length - text.trimStart().length;
        push({ from: at + cell + lead, to: at + cell + text.trimEnd().length });
        flush();
        cell = i + 1;
      }
      continue;
    }
    // Indentation, also as the visual editor writes what would be code.
    p += /^(?:[ \t]|&#(?:9|32);)*/.exec(line.slice(p))![0].length;
    let to = line.length;
    let hard = false;
    if (line.endsWith("\\")) {
      hard = true;
      to--;
    } else {
      const trailing = line.length - line.trimEnd().length;
      hard = trailing >= 2;
      to -= trailing;
    }
    push({ from: at + p, to: at + to, hard });
  }
  flush();
  return result;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  copy: "©",
  shy: "­",
};
const SPACE = /[\s]/u;
const PUNCTUATION = /[\p{P}\p{S}]/u;

/** What each character of the Markdown is: text, syntax, an escape… */
function classify(md: string): {
  kind: Uint8Array;
  entities: Map<number, { end: number; char: string }>;
} {
  const kind = new Uint8Array(md.length);
  const { hidden, code } = markdownSpans(md);
  for (const span of code) {
    kind.fill(CODE, span.from, span.to);
    // An inline code span's backticks.
    for (
      let i = span.from - 1;
      i >= 0 && md[i] === "`" && kind[i] === TEXT;
      i--
    )
      kind[i] = SYNTAX;
    for (
      let i = span.to;
      i < md.length && md[i] === "`" && kind[i] === TEXT;
      i++
    )
      kind[i] = SYNTAX;
  }
  for (const span of hidden) {
    kind.fill(SYNTAX, span.from, span.to);
    if (span.object) kind[span.from] = OBJECT_START;
  }
  const each = (pattern: RegExp, run: (m: RegExpExecArray) => void) => {
    for (let m = pattern.exec(md); m; m = pattern.exec(md))
      if (kind[m.index] === TEXT) run(m);
  };
  each(/\\[!-/:-@[-`{-~]/g, (m) => {
    kind[m.index] = ESCAPE;
    kind[m.index + 1] = LITERAL;
  });
  // A link's opening bracket.
  each(/(?<!!)\[(?=(?:\\.|[^\\[\]\n]|\[[^\]\n]*\])*\](?:\(|\[))/g, (m) => {
    kind[m.index] = SYNTAX;
  });
  // Emphasis and strikethrough delimiters: runs that open or close.
  each(/\*+|_+|~~+/g, (m) => {
    let from = m.index;
    const to = m.index + m[0].length;
    while (from < to && kind[from] !== TEXT) from++;
    if (from === to) return;
    const before = from > 0 ? md[from - 1] : " ";
    const after = to < md.length ? md[to] : " ";
    const left =
      !SPACE.test(after) &&
      (!PUNCTUATION.test(after) ||
        SPACE.test(before) ||
        PUNCTUATION.test(before));
    const right =
      !SPACE.test(before) &&
      (!PUNCTUATION.test(before) ||
        SPACE.test(after) ||
        PUNCTUATION.test(after));
    const delimiter =
      m[0][0] === "_"
        ? (left && (!right || PUNCTUATION.test(before))) ||
          (right && (!left || PUNCTUATION.test(after)))
        : left || right;
    if (delimiter) kind.fill(SYNTAX, from, to);
  });
  const entities = new Map<number, { end: number; char: string }>();
  each(
    /&(?:#(\d{1,7})|#[xX]([\da-fA-F]{1,6})|([a-zA-Z][a-zA-Z\d]{1,31}));/g,
    (m) => {
      const code = m[1] ? Number(m[1]) : m[2] ? parseInt(m[2], 16) : undefined;
      const char =
        code !== undefined
          ? code > 0 && code <= 0x10ffff
            ? String.fromCodePoint(code)
            : undefined
          : ENTITIES[m[3]];
      // One character in the text; a supplementary one would need two.
      if (char && char.length === 1)
        entities.set(m.index, { end: m.index + m[0].length, char });
    },
  );
  return { kind, entities };
}

export type ReadingBlock = {
  text: string;
  /** Markdown start and end of each character of `text`. */
  from: Int32Array;
  to: Int32Array;
  /** Syntax was left out just before this character. */
  boundary: Uint8Array;
  code: Uint8Array;
  lineStart: Uint8Array;
};

/** The readable text of each block, mapped to the Markdown. */
export function readingText(md: string): ReadingBlock[] {
  const { kind, entities } = classify(md);
  return blocks(md).map((block) => {
    const size = block.pieces.reduce((n, p) => n + p.to - p.from + 1, 0);
    const from = new Int32Array(size),
      to = new Int32Array(size),
      boundary = new Uint8Array(size + 1),
      code = new Uint8Array(size),
      lineStart = new Uint8Array(size);
    const chars: string[] = [];
    let pending = false;
    const emit = (
      char: string,
      start: number,
      end: number,
      isCode: boolean,
    ) => {
      const i = chars.length;
      chars.push(char);
      from[i] = start;
      to[i] = end;
      code[i] = isCode ? 1 : 0;
      boundary[i] = pending ? 1 : 0;
      pending = false;
    };
    block.pieces.forEach((piece, index) => {
      if (index) {
        const previous = block.pieces[index - 1];
        // A line break: in code a newline, in prose a space (or, after two
        // trailing spaces or a backslash, a hard break).
        if (block.code) emit("\n", previous.to, piece.from, true);
        else emit(previous.hard ? OBJECT : " ", previous.to, piece.from, false);
      }
      let first = true;
      for (let i = piece.from; i < piece.to; i++) {
        const k = block.code ? CODE : kind[i];
        const entity =
          block.code || k !== TEXT || !entities.size
            ? undefined
            : entities.get(i);
        if (k === SYNTAX) {
          pending = true;
          first = false;
          continue;
        }
        if (k === ESCAPE) {
          first = false;
          continue;
        }
        if (first) lineStart[chars.length] = 1;
        first = false;
        if (k === OBJECT_START) emit(OBJECT, i, i + 1, false);
        else if (entity) {
          emit(entity.char, i, entity.end, false);
          i = entity.end - 1;
        } else emit(md[i], i, i + 1, k === CODE);
      }
    });
    const text = chars.join("");
    return {
      text,
      from: from.subarray(0, text.length),
      to: to.subarray(0, text.length),
      boundary,
      code: code.subarray(0, text.length),
      lineStart: lineStart.subarray(0, text.length),
    };
  });
}

/** Matches in the text the writer reads; see {@link readingText}. */
export function findInMarkdown(md: string, pattern: RegExp): MarkdownMatch[] {
  const result: MarkdownMatch[] = [];
  for (const block of readingText(md)) {
    for (const m of matchText(block.text, pattern)) {
      const text = block.text.slice(m.from, m.to);
      if (text.includes(OBJECT)) continue;
      let crosses = false;
      for (let i = m.from + 1; i < m.to && !crosses; i++)
        crosses = !!block.boundary[i] || block.code[i] !== block.code[m.from];
      result.push({
        ...m,
        from: block.from[m.from],
        to: block.to[m.to - 1],
        code: !!block.code[m.from],
        text,
        lineStart: !!block.lineStart[m.from],
        crosses,
        block: block.text,
        at: m.from,
        end: m.to,
      });
    }
  }
  return result;
}
