// Where the caret goes when the writer jumps to a file of a Scroll (the
// rail's arrows and their keys): into the first line of text of that file,
// never onto a picture or rule it starts with, which the next key would
// replace.
import { TextSelection, type Selection } from "@tiptap/pm/state";
import { GapCursor } from "@tiptap/pm/gapcursor";
import type { Node as PMNode } from "@tiptap/pm/model";

/** A caret at the start of the file whose line starts at `at`: in its
 *  first block of text, or, in a file without any, just before its first
 *  block. Null when there is no file line there. */
export function fileCaret(doc: PMNode, at: number): Selection | null {
  const line = doc.nodeAt(at);
  if (!line?.firstChild) return null;
  // After the file's name, up to the end of the file.
  const from = at + 1 + line.firstChild.nodeSize;
  const to = at + line.nodeSize - 1;
  let found: Selection | null = null;
  doc.nodesBetween(from, to, (node, pos) => {
    if (found) return false;
    if (!node.isTextblock) return true;
    found = TextSelection.create(doc, pos + 1);
    return false;
  });
  if (found) return found;
  // Between the file's name and its first block: a gap a caret can sit in.
  return new GapCursor(doc.resolve(from));
}
