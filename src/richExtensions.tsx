import { Button } from "./components/ui/button";
import { createContext, useContext, useState } from "react";
import {
  Editor,
  mergeAttributes,
  type JSONContent,
  type MarkdownParseHelpers,
  type MarkdownRendererHelpers,
  type MarkdownToken,
  type RenderContext,
} from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Markdown, MarkdownManager } from "@tiptap/markdown";
import { TableKit } from "@tiptap/extension-table";
import Image from "@tiptap/extension-image";
import Link from "@tiptap/extension-link";
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import { escapeLineStarts, type ParagraphPlace } from "./core/lineStarts";

export const ImagePermission = createContext({ all: false, loadAll: () => {} });
function ImageView({ node }: NodeViewProps) {
  const { all, loadAll } = useContext(ImagePermission);
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const src = String(node.attrs.src || "");
  let host = "Unavailable image",
    allowed = false;
  try {
    const url = new URL(src);
    allowed = ["https:", "http:"].includes(url.protocol);
    host = url.host;
  } catch {
    /* Relative images remain portable in Markdown; browser has no file grant. */
  }
  return (
    <NodeViewWrapper className="document-image" contentEditable={false}>
      {allowed && (loadedSrc === src || all) ? (
        <img
          src={src}
          alt={node.attrs.alt || ""}
          title={node.attrs.title || undefined}
        />
      ) : (
        <div className="image-placeholder">
          <span>{node.attrs.alt || "Image"}</span>
          <small>{host}</small>
          {allowed ? (
            <div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setLoadedSrc(src)}
              >
                Load image
              </Button>
              <Button variant="ghost" size="sm" onClick={loadAll}>
                Load all for this document
              </Button>
            </div>
          ) : (
            <small>Image address retained in Markdown.</small>
          )}
        </div>
      )}
    </NodeViewWrapper>
  );
}
export const SafeImage = Image.extend({
  parseHTML() {
    return [
      {
        tag: "span[data-image-src]",
        getAttrs: (element) => ({
          src: element.getAttribute("data-image-src"),
        }),
      },
      ...(this.parent?.() || []),
    ];
  },
  renderHTML({ HTMLAttributes }) {
    // Serialization and offscreen conversion must never fetch remote resources.
    const { src, ...attrs } = HTMLAttributes;
    return [
      "span",
      mergeAttributes(attrs, { "data-image-src": src }),
      String(attrs.alt || "Image"),
    ];
  },
  addNodeView() {
    return ReactNodeViewRenderer(ImageView);
  },
});
/** Numbered lists read as Markdown has them, the way bullet lists are. The
 *  extension's own reading also takes letters and Roman numerals for numbers,
 *  so that a paragraph starting with "Mr. " or "So. " would be a list. */
const numberedLists = {
  markdownTokenizer: null,
  parseMarkdown: (token: MarkdownToken, helpers: MarkdownParseHelpers) =>
    token.type === "list" && token.ordered
      ? {
          type: "orderedList",
          attrs: { start: token.start || 1 },
          content: helpers.parseChildren(token.items ?? []),
        }
      : [],
};
type Write = (
  node: JSONContent,
  helpers: MarkdownRendererHelpers,
  context: RenderContext,
) => string;
type Written = { parent: Write };
/** What reads Markdown on the usual page. */
const { instance: reader } = new MarkdownManager();
/** A paragraph stays one when its Markdown is read again, whatever its lines
 *  begin with. In a table's cell nothing does. */
const plainParagraphs = {
  renderMarkdown(
    this: Written,
    ...[node, helpers, context]: Parameters<Write>
  ) {
    const markdown = this.parent(node, helpers, context);
    if (context.parentType === "table") return markdown;
    const place =
      node.inItem ?? (context.parentType === "listItem" ? "later" : "block");
    return escapeLineStarts(markdown, place, (text) => reader.lexer(text));
  },
};
/** Tells an item's first paragraph how the item begins, and whether it is all
 *  there is in it. */
const plainItems = {
  renderMarkdown(
    this: Written,
    ...[node, helpers, context]: Parameters<Write>
  ) {
    const [first, ...more] = node.content ?? [];
    const inItem: ParagraphPlace = {
      mark: context.parentType === "orderedList" ? "1. " : "- ",
      alone: !more.length,
    };
    return this.parent(
      first ? { ...node, content: [{ ...first, inItem }, ...more] } : node,
      helpers,
      context,
    );
  },
};
const changed: Record<string, object> = {
  listItem: plainItems,
  orderedList: numberedLists,
  paragraph: plainParagraphs,
};
const PlainKit = StarterKit.extend({
  addExtensions() {
    return this.parent!().map((extension) =>
      changed[extension.name]
        ? extension.extend(changed[extension.name])
        : extension,
    );
  },
});
/** `document: false` leaves out the usual top node, for a Scroll's own. */
export function baseExtensions({ document = true } = {}) {
  return [
    PlainKit.configure({
      heading: { levels: [1, 2, 3, 4, 5, 6] },
      link: false,
      ...(document ? {} : { document: false as const }),
    }),
    // Typing after a link continues as plain text instead of growing the link.
    Link.extend({ inclusive: () => false }).configure({ openOnClick: false }),
    Markdown,
    TableKit,
    SafeImage,
  ];
}
export function convertedMarkdown(markdown: string) {
  const editor = new Editor({
    extensions: baseExtensions(),
    content: markdown,
    contentType: "markdown",
  });
  const result = editor.getMarkdown();
  editor.destroy();
  return result;
}
