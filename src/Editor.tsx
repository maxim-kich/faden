import { useEffect, useMemo, useState, useRef } from "react";
import { TextSelection, type EditorState } from "@tiptap/pm/state";
import type { EditorProps } from "@tiptap/pm/view";
import {
  EditorContent,
  useEditor,
  type Editor as TiptapEditor,
  type JSONContent,
} from "@tiptap/react";
import { Editor as CoreEditor } from "@tiptap/core";
import { baseExtensions, ImagePermission } from "./richExtensions";
import { markdownEquivalent } from "./markdownPolicy";
import UniqueID from "@tiptap/extension-unique-id";
import Placeholder from "@tiptap/extension-placeholder";
import { parseSourceBlocks } from "./sourceModel";
import { CommentMark, type CommentHub } from "./commentMark";
import type { Block, WritingDoc } from "./types";
import { WritingFocus, setWritingFade } from "./writingFocus";
import { useTypingPause, type HoldTyping } from "./ui/typingPause";
/** The link destination when the caret is inside one link, or a selection lies within it. */
export function linkAt(state: EditorState): string | null {
  const { $from, from, to, empty } = state.selection;
  const type = state.schema.marks.link;
  if (!type) return null;
  let link;
  if (empty) {
    // Strictly inside: the same link continues on both sides of the caret.
    const before = $from.nodeBefore?.marks.find((m) => m.type === type);
    link =
      before && $from.nodeAfter?.marks.some((m) => m.eq(before))
        ? before
        : undefined;
  } else {
    const first = $from.nodeAfter?.marks.find((m) => m.type === type);
    let whole = !!first;
    state.doc.nodesBetween(from, to, (node) => {
      if (node.isText && !node.marks.some((m) => first && m.eq(first)))
        whole = false;
    });
    link = whole ? first : undefined;
  }
  return link ? String(link.attrs.href || "") || null : null;
}
export function getBlocks(editor: TiptapEditor): Block[] {
  const blocks: Block[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.isTextblock && node.attrs.id)
      blocks.push({
        id: node.attrs.id,
        text: node.textBetween(0, node.content.size, "", "\n"),
        pos,
        size: node.nodeSize,
        type: node.type.name,
        level: node.attrs.level,
      });
  });
  return blocks;
}
/** Map only unambiguous top-level blocks; complex nested anchors remain unresolved. */
export function anchorsForSource(
  editor: TiptapEditor,
  markdown: string,
): Block[] {
  const anchors = parseSourceBlocks(markdown);
  let index = 0;
  for (const anchor of anchors) {
    const nodes = editor.markdown!.parse(anchor.text.trimEnd()).content || [];
    const candidate = editor.state.doc.maybeChild(index);
    if (
      nodes.length === 1 &&
      candidate?.isTextblock &&
      candidate.type.name === nodes[0].type &&
      candidate.attrs.id
    ) {
      const normalized = editor.schema.nodeFromJSON(nodes[0]);
      const strip = (node: JSONContent): JSONContent => ({
        ...node,
        ...(node.attrs ? { attrs: { ...node.attrs, id: null } } : {}),
        ...(node.content ? { content: node.content.map(strip) } : {}),
      });
      if (
        JSON.stringify(strip(candidate.toJSON())) ===
        JSON.stringify(strip(normalized.toJSON()))
      )
        anchor.id = candidate.attrs.id;
    }
    index += nodes.length;
  }
  return anchors;
}
export function getSelectedBlocks(editor: TiptapEditor): Block[] {
  const { from, to } = editor.state.selection;
  return getBlocks(editor)
    .filter((b) => b.pos + 1 < to && b.pos + b.size - 1 > from)
    .map((b) => ({
      ...b,
      editableFrom: editor.state.doc.textBetween(
        b.pos + 1,
        Math.max(b.pos + 1, from),
        "",
        "\n",
      ).length,
      editableTo: editor.state.doc.textBetween(
        b.pos + 1,
        Math.min(b.pos + b.size - 1, to),
        "",
        "\n",
      ).length,
    }));
}
export default function WritingEditor({
  doc,
  onReady,
  onChange,
  onBlocks,
  hold,
  urgent,
  onSelection,
  onUnsafe,
  onOpenLink,
  fade = false,
  commentHub,
}: {
  doc: WritingDoc;
  /** Fades every paragraph but the one with the caret (typewriter mode). */
  fade?: boolean;
  /** Comment highlights report here; fixed for the editor's life. */
  commentHub?: CommentHub;
  onOpenLink?: (href: string) => void;
  onReady: (e: TiptapEditor) => void;
  /** The text as the file opens, and then the writer's edits, told once the
   *  writer pauses (`hold`). `changed`: the Markdown changed. `byWriter`:
   *  the writer caused it, which the opening doesn't. */
  onChange: (
    markdown: string,
    content: JSONContent,
    blocks: Block[],
    changed: boolean,
    byWriter: boolean,
  ) => void;
  /** The blocks, after a change that is no edit: the editor's own setup
   *  (block ids) and highlights (comments, Find). */
  onBlocks: (blocks: Block[]) => void;
  /** Holds the writer's edits until they are told (the session's `hold`). */
  hold?: HoldTyping;
  /** Whether each edit is to be told at once, not after a pause. */
  urgent?: () => boolean;
  onUnsafe?: (reason: string) => void;
  onSelection: (id: string, quote: string) => void;
}) {
  const linkCallback = useRef(onOpenLink);
  linkCallback.current = onOpenLink;
  const [imagesAllowed, setImagesAllowed] = useState(false);
  const [initial] = useState(() => {
    if (doc.content)
      return { content: doc.content, contentType: "json" as const };
    if (doc.sourceAnchors?.length) {
      const parser = new CoreEditor({
        extensions: baseExtensions(),
        content: doc.markdown,
        contentType: "markdown",
      });
      const content = parser.getJSON();
      let index = 0;
      for (const anchor of doc.sourceAnchors) {
        if (
          anchor.size !== anchor.text.length ||
          doc.markdown.slice(anchor.pos, anchor.pos + anchor.size) !==
            anchor.text
        )
          continue;
        const nodes =
          parser.markdown!.parse(anchor.text.trimEnd()).content || [];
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
      parser.destroy();
      return { content, contentType: "json" as const };
    }
    return { content: doc.markdown, contentType: "markdown" as const };
  });
  const extensions = useMemo(
    () => [
      ...baseExtensions(),
      UniqueID.configure({ types: ["paragraph", "heading", "codeBlock"] }),
      Placeholder.configure({ placeholder: "Begin here…" }),
      WritingFocus.configure({ fade }),
      CommentMark.configure({ hub: commentHub ?? null }),
    ],
    [],
  );
  const editorProps = useMemo<EditorProps>(
    () => ({
      handleDOMEvents: {
        // A click inside the text places the caret; it must never follow a
        // link (WebKit can act on target="_blank" inside editable content).
        click(_view, event) {
          if ((event.target as Element | null)?.closest?.("a"))
            event.preventDefault();
          return false;
        },
      },
      handleClick(_view, _pos, event) {
        const anchor = (event.target as Element).closest?.("a");
        if (!anchor || (!event.ctrlKey && !event.metaKey)) return false;
        event.preventDefault();
        const href = anchor.getAttribute("href");
        if (href) linkCallback.current?.(href);
        return true;
      },
      handleKeyDown(view, event) {
        if (
          event.key === "Enter" &&
          (event.ctrlKey || event.metaKey) &&
          !event.shiftKey &&
          !event.altKey
        ) {
          // Keyboard equivalent of Ctrl/⌘-click: open the link at the caret.
          const href = linkAt(view.state);
          if (!href) return false;
          event.preventDefault();
          linkCallback.current?.(href);
          return true;
        }
        if (
          view.composing ||
          !["Backspace", "Delete", "Enter"].includes(event.key)
        )
          return false;
        const selection = view.dom.ownerDocument.getSelection();
        if (
          !selection?.anchorNode ||
          !selection.focusNode ||
          !view.dom.contains(selection.anchorNode) ||
          !view.dom.contains(selection.focusNode)
        )
          return false;
        try {
          // Native caret movement (for example Home) can precede the browser's
          // asynchronous selectionchange event. Mutation keys must use the
          // visible selection, not a previous ProseMirror caret position.
          const anchor = view.posAtDOM(
            selection.anchorNode,
            selection.anchorOffset,
          );
          const head = view.posAtDOM(
            selection.focusNode,
            selection.focusOffset,
          );
          if (
            view.state.doc.resolve(anchor).parent.isTextblock &&
            view.state.doc.resolve(head).parent.isTextblock &&
            (view.state.selection.anchor !== anchor ||
              view.state.selection.head !== head)
          )
            view.dispatch(
              view.state.tr.setSelection(
                TextSelection.create(view.state.doc, anchor, head),
              ),
            );
        } catch {
          /* Leave non-text and transient DOM selections to ProseMirror. */
        }
        return false;
      },
      attributes: {
        "aria-label": "Document text",
        role: "textbox",
        "aria-multiline": "true",
        spellcheck: "true",
      },
    }),
    [],
  );
  // The Markdown last told: an edit changed it if its own differs.
  const told = useRef<string | null>(null);
  function serialize(editor: TiptapEditor) {
    const json = editor.getJSON();
    const markdown = editor.markdown!.serialize(json);
    told.current = markdown;
    return { markdown, json };
  }
  // The editor the writer types in. Its text stays readable once it is
  // destroyed, for typing told as it goes.
  const typed = useRef<TiptapEditor | null>(null);
  // Turning a long text into Markdown is the costliest part of a keystroke:
  // done once the writer pauses, or when the app asks for the text first.
  const typing = useTypingPause(
    () => {
      const editor = typed.current;
      if (!editor) return;
      const before = told.current;
      const { markdown, json } = serialize(editor);
      onChange(markdown, json, getBlocks(editor), markdown !== before, true);
    },
    hold,
    urgent,
  );
  const editor = useEditor({
    extensions,
    editorProps,
    ...initial,
    onUpdate: ({ editor, transaction }) => {
      // StrictMode may emit delayed create events from a detached editor.
      if (!editor.view.dom.isConnected) return;
      // Every change of the text is the writer's, whenever it comes, but
      // one that says it is no edit: the editor's own setup (block ids), and
      // highlights (comments, Find), mark themselves so.
      if (transaction.getMeta("addToHistory") === false) {
        // Typing that waits tells the blocks too.
        if (!typing.waiting()) onBlocks(getBlocks(editor));
        return;
      }
      typed.current = editor;
      typing.changed();
    },
    onBlur: () => typing.flush(),
    onSelectionUpdate: ({ editor }) => {
      if (!editor.view.dom.isConnected) return;
      const { $from, from, to } = editor.state.selection;
      let id = "";
      for (let d = $from.depth; d > 0; d--)
        if ($from.node(d).attrs.id) {
          id = $from.node(d).attrs.id;
          break;
        }
      onSelection(id, editor.state.doc.textBetween(from, to, " "));
    },
  });
  useEffect(() => {
    if (editor) {
      typed.current = editor;
      const { markdown, json } = serialize(editor);
      if (!markdownEquivalent(doc.markdown, markdown)) {
        onUnsafe?.("This document needs Source mode to preserve its Markdown.");
        return;
      }
      onReady(editor);
      onChange(markdown, json, getBlocks(editor), false, false);
    }
  }, [editor]);
  useEffect(() => {
    if (editor && !editor.isDestroyed) setWritingFade(editor.view, fade);
  }, [editor, fade]);
  return (
    <div className="writing-editor">
      <ImagePermission.Provider
        value={{
          all: imagesAllowed || !!doc.allowRemoteImages,
          loadAll: () => setImagesAllowed(true),
        }}
      >
        <EditorContent editor={editor} />
      </ImagePermission.Provider>
    </div>
  );
}
