// Proofreads and suggestions are placed in a document's Markdown
// (proofread.ts). The visual editor shows the text as it reads, block by
// block, without the Markdown's syntax. This turns places in one into
// places in the other, using the reading text that Replace in all files
// already maps character by character (readingText.ts), and lines up its
// blocks with the editor's.
import { diffArrays } from "diff";
import { OBJECT, readingText } from "../readingText";
import { LINE_START_SYNTAX } from "./proofread";
import type { TextChange } from "./textChanges";

/** A place in the reading text: a block, and a character offset in it. */
export type ReadingPlace = { block: number; offset: number };

/** A suggestion as a change of plain text in one block. */
export type PlainEdit = {
  block: number;
  from: number;
  to: number;
  insert: string;
  /** The block's whole reading text, to check against the editor's. */
  text: string;
};

// A character that would be Markdown syntax: such a change is more than
// plain text, and the visual editor can't make it by typing.
const SYNTAX = /[*_`\\[\]#>|~<&\r\n]/;

/** The reading text of `markdown` and the ways between it and the
 *  Markdown. Build it once per version of the text. */
export function readingPlaces(markdown: string) {
  const blocks = readingText(markdown);
  // Every character of every block, in order: block, offset, Markdown span.
  const flat: { block: number; offset: number; from: number; to: number }[] =
    [];
  blocks.forEach((b, block) => {
    for (let offset = 0; offset < b.text.length; offset++)
      flat.push({ block, offset, from: b.from[offset], to: b.to[offset] });
  });

  /**
   * The reading place of a Markdown offset: at the first character that
   * starts there or later (`side` 1), or after the last one that ends
   * there or earlier (-1). Null past the text.
   */
  function toReading(offset: number, side: -1 | 1): ReadingPlace | null {
    if (side > 0) {
      let low = 0,
        high = flat.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (flat[mid].from < offset) low = mid + 1;
        else high = mid;
      }
      const c = flat[low];
      return c ? { block: c.block, offset: c.offset } : null;
    }
    let low = -1,
      high = flat.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (flat[mid].to <= offset) low = mid;
      else high = mid - 1;
    }
    const c = flat[low];
    return c ? { block: c.block, offset: c.offset + 1 } : null;
  }

  return {
    /** Each block's text as the writer reads it. */
    texts: blocks.map((b) => b.text),

    toReading,

    /**
     * The Markdown offset of a reading place. `side` 1 (a start): where
     * the character after it begins, past any syntax before that
     * character. `side` -1 (an end): where the character before it ends,
     * before any syntax after it, so the end of "plan" in `**plan**` stays
     * inside the bold. Null for a block that isn't there.
     */
    toMarkdown(
      { block, offset }: ReadingPlace,
      side: -1 | 1 = 1,
    ): number | null {
      const b = blocks[block];
      if (!b || !b.text.length || offset < 0 || offset > b.text.length)
        return null;
      if (side < 0 && offset > 0) return b.to[offset - 1];
      return offset < b.text.length ? b.from[offset] : b.to[offset - 1];
    },

    /**
     * A Markdown change as a change of one block's plain text, when it is
     * one: it replaces whole characters of one block, crosses no syntax,
     * code, image or escaped character, and puts in nothing that is
     * syntax. Null otherwise; the screen then changes the Markdown.
     */
    plainEdit(change: TextChange): PlainEdit | null {
      if (SYNTAX.test(change.insert) || change.insert.includes(OBJECT))
        return null;
      const start = toReading(change.from, 1);
      if (!start) return null;
      const b = blocks[start.block];
      const i = start.offset;
      // At the start of a line, "- ", "1. ", "# " or spaces would make a
      // list, heading or code where the source view would.
      const lineStart = (end: number) =>
        (i === 0 || b.lineStart[i] === 1) &&
        LINE_START_SYNTAX.test(change.insert + b.text.slice(end));
      if (change.from === change.to)
        return b.from[i] === change.from && !lineStart(i)
          ? {
              block: start.block,
              from: i,
              to: i,
              insert: change.insert,
              text: b.text,
            }
          : null;
      let j = i;
      while (j < b.text.length && b.to[j] <= change.to) j++;
      if (
        j === i ||
        b.from[i] !== change.from ||
        b.to[j - 1] !== change.to ||
        lineStart(j)
      )
        return null;
      for (let k = i; k < j; k++) {
        if (
          b.code[k] ||
          b.text[k] === OBJECT ||
          b.to[k] - b.from[k] !== 1 ||
          (k > i && (b.boundary[k] || b.from[k] !== b.to[k - 1]))
        )
          return null;
      }
      return {
        block: start.block,
        from: i,
        to: j,
        insert: change.insert,
        text: b.text,
      };
    },
  };
}

/** The same text whatever stands in for an image or line break. */
const comparable = (text: string) => text.replace(/[\n￼]/g, " ");

/**
 * For each of the editor's text blocks, the reading block with the same
 * text (index into `readingTexts`), or -1. Blocks the two don't share
 * (an image alone on its line, say) are skipped, not mismatched.
 */
export function alignBlocks(
  readingTexts: readonly string[],
  editorTexts: readonly string[],
): number[] {
  const result = editorTexts.map(() => -1);
  let r = 0,
    e = 0;
  for (const part of diffArrays(
    readingTexts.map(comparable),
    editorTexts.map(comparable),
  )) {
    const n = part.value.length;
    if (part.added) e += n;
    else if (part.removed) r += n;
    else for (let k = 0; k < n; k++) result[e++] = r++;
  }
  return result;
}
