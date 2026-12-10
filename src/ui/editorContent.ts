import type { Editor, JSONContent } from "@tiptap/core";
import { markdownEquivalent } from "../markdownPolicy";
import type { WritingDoc } from "../types";

/**
 * A file's Markdown as the visual editor reads it, with the block ids the
 * Markdown source kept for it (`sourceAnchors`) put back where a block
 * matches one to one. `parser` is an editor with the usual extensions.
 */
export function contentWithAnchors(
  doc: Pick<WritingDoc, "markdown" | "sourceAnchors">,
  parser: Editor,
  content: JSONContent,
): JSONContent {
  let index = 0;
  for (const anchor of doc.sourceAnchors ?? []) {
    if (
      anchor.size !== anchor.text.length ||
      doc.markdown.slice(anchor.pos, anchor.pos + anchor.size) !== anchor.text
    )
      continue;
    const nodes = parser.markdown!.parse(anchor.text.trimEnd()).content || [];
    // Only a one-to-one top-level text block has an unambiguous identity.
    if (
      nodes.length === 1 &&
      ["paragraph", "heading", "codeBlock"].includes(nodes[0].type!)
    ) {
      const candidate = content.content?.[index];
      if (
        candidate &&
        JSON.stringify(candidate) ===
          JSON.stringify(parser.schema.nodeFromJSON(nodes[0]).toJSON())
      )
        candidate.attrs = { ...candidate.attrs, id: anchor.id };
    }
    index += nodes.length;
  }
  return content;
}

/** The content a file opens with in the visual editor: as stored, or read
 *  from its Markdown. */
export function editorContent(
  doc: Pick<WritingDoc, "markdown" | "content" | "sourceAnchors">,
  parser: Editor,
): JSONContent {
  if (doc.content) return doc.content;
  // As the editor itself reads Markdown it is given.
  const content = parser.schema
    .nodeFromJSON(parser.markdown!.parse(doc.markdown))
    .toJSON();
  return doc.sourceAnchors?.length
    ? contentWithAnchors(doc, parser, content)
    : content;
}

/**
 * A file read for a Scroll, with `parser` (an editor with the extensions of
 * the Scroll's own, Scroll lines aside): its content and its Markdown as
 * the editor writes it. Null when the visual editor can't show it as it is:
 * Markdown only the source keeps, or saved content the editor can't read
 * (which would open as nothing).
 */
export function readForScroll(
  doc: Pick<
    WritingDoc,
    "markdown" | "content" | "sourceAnchors" | "sourceOnlyReason"
  >,
  parser: Editor,
): { content: JSONContent; serialized: string } | null {
  if (doc.sourceOnlyReason) return null;
  try {
    const read = editorContent(doc, parser);
    // An empty file (a new one) has a paragraph to type in, as in its own
    // editor.
    const content = read.content?.length
      ? read
      : { ...read, content: [{ type: "paragraph" }] };
    // Every node and mark known, and each where it may be.
    parser.schema.nodeFromJSON(content).check();
    const serialized = parser.markdown!.serialize(content);
    return markdownEquivalent(doc.markdown, serialized)
      ? { content, serialized }
      : null;
  } catch {
    return null;
  }
}
