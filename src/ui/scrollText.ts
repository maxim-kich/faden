// Where each file's own text is in the editor's document, for what works on
// the text whether one file or a Scroll is open. Outside a Scroll there are
// no files to find. The lines themselves and their guard are in
// scrollNodes.ts.
import { Selection } from "@tiptap/pm/state";
import type { Node as PMNode } from "@tiptap/pm/model";
import { SCROLL_FILE } from "../core/scrollFiles";

/** Where each file's own text starts and ends: after its title. */
export function fileBodies(doc: PMNode) {
  const bodies: { id: string; from: number; to: number }[] = [];
  doc.forEach((line, offset) => {
    if (line.type.name !== SCROLL_FILE || !line.firstChild) return;
    bodies.push({
      id: line.attrs.docId,
      from: offset + 1 + line.firstChild.nodeSize,
      to: offset + line.nodeSize - 1,
    });
  });
  return bodies;
}

/** The file around a position, its name included. Undefined outside a
 *  Scroll. */
export function fileAt(doc: PMNode, pos: number) {
  const bodies = fileBodies(doc);
  return bodies.find(({ to }) => pos <= to) ?? bodies.at(-1);
}

/** The nearest line of text, the one before first, but never in another
 *  file. Beside a picture or a rule it is the place itself: text put there
 *  gets a paragraph of its own. */
export function textNear(doc: PMNode, pos: number): number {
  const { from, to } = fileAt(doc, pos) ?? { from: 0, to: doc.content.size };
  const at = Math.min(Math.max(pos, from), to);
  for (const way of [-1, 1]) {
    const $head = Selection.findFrom(doc.resolve(at), way)?.$head;
    if ($head && $head.pos >= from && $head.pos <= to)
      return $head.parent.isTextblock ? $head.pos : at;
  }
  return at;
}
