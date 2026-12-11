// A Scroll's Markdown view: every file's Markdown in one text, in the
// Scroll's order, each after a boundary that names it. These are the rules
// for building that text and taking it apart again, with no editor in sight;
// the editor's part is src/ui/ScrollSource.tsx.
//
// A boundary is a line of its own holding one mark, with the line break
// that ends the file before it: "​\n" ahead of the first file and
// "\n​\n" ahead of every other. The editor tracks where the boundaries
// are; the mark is never read to find them, so a mark a writer pastes is
// just text. Text between two boundaries is exactly that file's Markdown.

/** The character on a boundary's own line. */
export const BOUNDARY_MARK = "​";

/** A boundary's text: the line break that ends the file before it (none
 *  for the first), and its own line. */
export const boundaryText = (first: boolean) =>
  `${first ? "" : "\n"}${BOUNDARY_MARK}\n`;

/** Where a file's boundary is in the text: [from, to), and the file. */
export type Boundary = { id: string; from: number; to: number };

/** The Scroll's Markdown: each file's text after its boundary. */
export function joinSource(files: { id: string; markdown: string }[]): {
  text: string;
  boundaries: Boundary[];
} {
  let text = "";
  const boundaries: Boundary[] = [];
  files.forEach(({ id, markdown }, i) => {
    const from = text.length;
    text += boundaryText(i === 0);
    boundaries.push({ id, from, to: text.length });
    text += markdown;
  });
  return { text, boundaries };
}

/**
 * Each file's Markdown, by id, from the text and its boundaries: the text
 * between a boundary and the next. A string when the boundaries can't be
 * trusted (out of order, overlapping, not where the text says, a file
 * twice, or text ahead of the first): then nothing may be saved.
 */
export function splitSource(
  text: string,
  boundaries: readonly Boundary[],
): Map<string, string> | string {
  const files = new Map<string, string>();
  if (!boundaries.length) return text ? "text outside any file" : files;
  if (boundaries[0].from !== 0) return "text outside any file";
  for (let i = 0; i < boundaries.length; i++) {
    const b = boundaries[i];
    const end =
      i + 1 < boundaries.length ? boundaries[i + 1].from : text.length;
    if (b.to > end || b.to > text.length) return "a file boundary out of place";
    if (text.slice(b.from, b.to) !== boundaryText(i === 0))
      return "a file boundary that changed";
    if (files.has(b.id)) return "a file that appears twice";
    files.set(b.id, text.slice(b.to, end));
  }
  return files;
}

/** Whether a change of [from, to) in the text reaches into a boundary:
 *  touching one at its edges doesn't. */
export function reachesBoundary(
  from: number,
  to: number,
  boundaries: readonly Boundary[],
): boolean {
  return boundaries.some((b) =>
    from === to ? from > b.from && from < b.to : from < b.to && to > b.from,
  );
}

/** The parts of [from, to) outside every boundary, in order. */
export function outsideBoundaries(
  from: number,
  to: number,
  boundaries: readonly Boundary[],
): { from: number; to: number }[] {
  const parts: { from: number; to: number }[] = [];
  let at = from;
  for (const b of boundaries) {
    if (b.to <= at) continue;
    if (b.from >= to) break;
    if (b.from > at) parts.push({ from: at, to: b.from });
    at = Math.max(at, b.to);
  }
  if (at < to) parts.push({ from: at, to });
  return parts;
}

/** The file holding a position, and the position within its Markdown. A
 *  boundary's start is the end of the file before it; a position inside a
 *  boundary is the start of the file after it. */
export function fileAt(
  pos: number,
  boundaries: readonly Boundary[],
): { id: string; offset: number } | null {
  let found: Boundary | null = null;
  for (const b of boundaries) if (b.from < pos || b.from === 0) found = b;
  if (!found) return null;
  return { id: found.id, offset: Math.max(0, pos - found.to) };
}
