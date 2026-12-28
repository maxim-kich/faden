import type { Editor, JSONContent } from "@tiptap/core";
import { markdownEquivalent } from "../markdownPolicy";
import { EditorState } from "@tiptap/pm/state";
import { placePassages } from "../commentMark";
import { withoutLineEscapes } from "../core/lineStarts";
import type { Comment, WritingDoc } from "../types";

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
 * Whether `content`, written by `editor` as `written`, says what the file's
 * Markdown says. Content saved before lines were escaped (core/lineStarts.ts)
 * was saved with Markdown without the escapes: it is the same text still.
 */
export function keepsMarkdown(
  doc: Pick<WritingDoc, "markdown" | "content">,
  editor: Editor,
  content: JSONContent,
  written: string,
): boolean {
  return (
    markdownEquivalent(doc.markdown, written) ||
    (!!doc.content &&
      markdownEquivalent(
        doc.markdown,
        withoutLineEscapes(() => editor.markdown!.serialize(content)),
      ))
  );
}

/** Content with its comments' passages marked, as a file's own editor
 *  marks them when it opens: found again from their words where the
 *  content has no mark for them (read from Markdown, a version restored),
 *  and marks of comments that are gone taken off. Nothing else changes. */
function withPassages(
  content: JSONContent,
  comments: Comment[],
  parser: Editor,
): JSONContent {
  const doc = parser.schema.nodeFromJSON(content);
  const tr = placePassages(EditorState.create({ doc }).tr, comments);
  return tr.docChanged ? tr.doc.toJSON() : content;
}

/**
 * A file read for a Scroll, with `parser` (an editor with the extensions of
 * the Scroll's own, Scroll lines aside): its content, with its comments'
 * passages marked, and its Markdown as the editor writes it. Null when the
 * visual editor can't show it as it is: Markdown only the source keeps, or
 * saved content the editor can't read (which would open as nothing).
 */
export function readForScroll(
  doc: Pick<
    WritingDoc,
    "markdown" | "content" | "sourceAnchors" | "sourceOnlyReason"
  > &
    Partial<Pick<WritingDoc, "comments">>,
  parser: Editor,
): { content: JSONContent; serialized: string } | null {
  if (doc.sourceOnlyReason) return null;
  try {
    const read = editorContent(doc, parser);
    // An empty file (a new one) has a paragraph to type in, as in its own
    // editor.
    const filled = read.content?.length
      ? read
      : { ...read, content: [{ type: "paragraph" }] };
    // Every node and mark known, and each where it may be.
    parser.schema.nodeFromJSON(filled).check();
    // Saved content may still mark the passage of a comment since deleted.
    const content =
      doc.content || doc.comments?.length
        ? withPassages(filled, doc.comments ?? [], parser)
        : filled;
    const serialized = parser.markdown!.serialize(content);
    return keepsMarkdown(doc, parser, content, serialized)
      ? { content, serialized }
      : null;
  } catch {
    return null;
  }
}
