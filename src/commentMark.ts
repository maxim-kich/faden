import { Mark, mergeAttributes, type Editor } from "@tiptap/core";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import {
  DOMSerializer,
  Slice,
  Fragment,
  type Node as PMNode,
} from "@tiptap/pm/model";
import { anchorAt, CONTEXT, findAnchor, newComment } from "./commentAnchors";
import type { Comment } from "./types";
import { SCROLL_FILE } from "./core/scrollFiles";
import { isCommand } from "./keybindings";

/**
 * A comment's passage is marked in the editor, so it moves with the text as
 * it is edited and comes back with undo. The mark writes nothing to Markdown
 * (it has no Markdown renderer); it is kept only in the editor's saved
 * content, and found again from the comment's anchor when that is missing.
 */

/** What follows the comments' passages (commentTracking.ts). */
export type CommentTracker = {
  /** Where every comment is, shortly after the text changes. */
  scanned(editor: Editor, scan: CommentScan): void;
};
/** What the editor tells the comments UI. Fixed for one editor's life. */
export type CommentActions = {
  /** Ctrl/⌘+Alt+M in the text. */
  add(editor: Editor): void;
  /** A click in the text: on a highlighted passage (the innermost comment
   *  there), or elsewhere (null). */
  activate(id: string | null): void;
  /** A quick tap on a highlighted passage while the text isn't being
   *  edited. True when it was taken (phones), so the tap doesn't place
   *  the caret and bring up the keyboard. */
  touchTap(id: string): boolean;
};
/** With comments turned off there are no actions: passages are followed,
 *  but nothing shows them and nothing reacts to them. */
export type CommentHub = CommentTracker & Partial<CommentActions>;
export type CommentScan = {
  text: string;
  /** Plain-text range of each comment's passage. */
  ranges: Map<string, { from: number; to: number }>;
};

const key = new PluginKey("comments");
/** Transactions that only add or remove comment marks. */
export const COMMENT_META = "fadenComment";

/** Part of a document: one file's text in a Scroll, from `from` to `to`. */
export type TextRange = { from: number; to: number };

/** The document as plain text, blocks joined by line breaks, with comment
 *  ranges and a way back to editor positions. With `range`, that part
 *  alone, as if it were the whole document: one file of a Scroll. */
export function scanDoc(doc: PMNode, range?: TextRange) {
  let text = "";
  let first = true;
  const segments: { start: number; pos: number; length: number }[] = [];
  const ranges = new Map<string, { from: number; to: number }>();
  doc.nodesBetween(
    range?.from ?? 0,
    range?.to ?? doc.content.size,
    (node, pos) => {
      if (node.isTextblock) {
        if (!first) text += "\n";
        first = false;
        return true;
      }
      if (!node.isInline) return true;
      const start = text.length;
      const length = node.isText ? node.text!.length : 1;
      segments.push({ start, pos, length });
      text += node.isText
        ? node.text
        : node.type.name === "hardBreak"
          ? "\n"
          : " ";
      for (const mark of node.marks) {
        if (mark.type.name !== "comment" || !mark.attrs.id) continue;
        const range = ranges.get(mark.attrs.id);
        if (range) range.to = start + length;
        else ranges.set(mark.attrs.id, { from: start, to: start + length });
      }
      return false;
    },
  );
  /** The editor position of a plain-text offset. */
  const position = (offset: number, side: "from" | "to") => {
    let low = 0,
      high = segments.length - 1,
      found = -1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (segments[mid].start <= offset) {
        found = mid;
        low = mid + 1;
      } else high = mid - 1;
    }
    if (found < 0) return segments[0]?.pos ?? 0;
    const s = segments[found];
    if (offset < s.start + s.length || side === "to")
      return s.pos + Math.min(offset - s.start, s.length);
    // On a line break between blocks: start in the next block.
    return segments[found + 1]?.pos ?? s.pos + s.length;
  };
  return { text, ranges, position };
}

/** In a Scroll, each file's own text: what follows its name line. Each
 *  file's comments are placed and followed there, as in its own editor. */
export function scrollBodies(doc: PMNode): (TextRange & { id: string })[] {
  const bodies: (TextRange & { id: string })[] = [];
  doc.forEach((line, offset) => {
    if (line.type.name !== SCROLL_FILE || !line.firstChild) return;
    bodies.push({
      id: String(line.attrs.docId),
      from: offset + 1 + line.firstChild.nodeSize,
      to: offset + line.nodeSize - 1,
    });
  });
  return bodies;
}

/** In a Scroll, the text of the file a selection is in, or "across" when
 *  it reaches beyond that file's text (into its name, or another file). */
export function selectedBody(
  doc: PMNode,
  from: number,
  to: number,
): (TextRange & { id: string }) | "across" {
  const body = scrollBodies(doc).find((b) => from >= b.from && from <= b.to);
  if (!body || to > body.to) return "across";
  return body;
}

function setMeta(tr: Transaction) {
  return tr.setMeta("addToHistory", false).setMeta(COMMENT_META, true);
}

/** Removes a comment's highlight. */
export function removeCommentMark(editor: Editor, id: string) {
  const type = editor.schema.marks.comment;
  const tr = editor.state.tr;
  editor.state.doc.descendants((node, pos) => {
    const mark = node.marks.find((m) => m.type === type && m.attrs.id === id);
    if (mark) tr.removeMark(pos, pos + node.nodeSize, mark);
  });
  if (tr.docChanged) editor.view.dispatch(setMeta(tr));
}

/**
 * Marks the selected passage for a new comment. Null when nothing that can
 * hold a highlight is selected (code blocks can't). In a Scroll, `range`
 * is the text of the file the selection is in: the comment's place is
 * kept within that file's own text.
 */
export function markSelection(
  editor: Editor,
  range?: TextRange,
): Comment | null {
  const { from, to, empty } = editor.state.selection;
  if (empty) return null;
  const comment = newComment("", {
    text: "",
    prefix: "",
    suffix: "",
    offset: 0,
  });
  const tr = editor.state.tr.addMark(
    from,
    to,
    editor.schema.marks.comment.create({ id: comment.id }),
  );
  const scan = scanDoc(tr.doc, range);
  const at = scan.ranges.get(comment.id);
  if (!at || !scan.text.slice(at.from, at.to).trim()) return null;
  editor.view.dispatch(setMeta(tr));
  const anchor = anchorAt(scan.text, at.from, at.to);
  return { ...comment, quote: anchor.text, anchor };
}

/**
 * Puts the highlights back for comments that lack one (the text was loaded
 * from Markdown, or changed outside the editor) and removes highlights of
 * comments that no longer exist. Returns the comments with their anchors and
 * orphaned flags brought up to date.
 */
export function attachComments(editor: Editor, comments: Comment[]) {
  const tr = placePassages(editor.state.tr, comments);
  if (tr.docChanged) editor.view.dispatch(setMeta(tr));
  return applyScan(comments, scanDoc(editor.state.doc));
}

/** `tr` with the highlights of `comments` put back where they lack one,
 *  and those of comments that no longer exist taken off. */
export function placePassages(tr: Transaction, comments: Comment[]) {
  const type = tr.doc.type.schema.marks.comment;
  const ids = new Set(comments.map((c) => c.id));
  tr.doc.descendants((node, pos) => {
    for (const mark of node.marks)
      if (mark.type === type && !ids.has(mark.attrs.id))
        tr.removeMark(pos, pos + node.nodeSize, mark);
  });
  const scan = scanDoc(tr.doc);
  for (const c of comments) {
    if (scan.ranges.has(c.id)) continue;
    let found = findAnchor(scan.text, c.anchor, !!c.orphaned);
    // A deleted passage comes back only where its context matches too, so
    // a common phrase elsewhere doesn't pick up the comment.
    if (found && c.orphaned) {
      const context = Math.min(
        16,
        c.anchor.prefix.length + c.anchor.suffix.length,
      );
      const before = scan.text.slice(
        Math.max(0, found.from - CONTEXT),
        found.from,
      );
      const after = scan.text.slice(found.to, found.to + CONTEXT);
      let matched = 0;
      while (
        matched < before.length &&
        before[before.length - 1 - matched] ===
          c.anchor.prefix[c.anchor.prefix.length - 1 - matched]
      )
        matched++;
      let next = 0;
      while (next < after.length && after[next] === c.anchor.suffix[next])
        next++;
      if (matched + next < context) found = null;
    }
    if (!found) continue;
    tr.addMark(
      scan.position(found.from, "from"),
      scan.position(found.to, "to"),
      type.create({ id: c.id }),
    );
  }
  return tr;
}

/** Comments updated from where their passages are now. Returns the same
 *  array when nothing changed. */
export function applyScan(comments: Comment[], scan: CommentScan) {
  let changed = false;
  const next = comments.map((c) => {
    const range = scan.ranges.get(c.id);
    if (!range) {
      if (c.orphaned) return c;
      changed = true;
      return { ...c, orphaned: true };
    }
    const anchor = anchorAt(scan.text, range.from, range.to);
    const a = c.anchor;
    if (
      !c.orphaned &&
      a.text === anchor.text &&
      a.prefix === anchor.prefix &&
      a.suffix === anchor.suffix &&
      a.offset === anchor.offset
    )
      return c;
    changed = true;
    const { orphaned: _orphaned, ...rest } = c;
    return { ...rest, anchor };
  });
  return changed ? next : comments;
}

/** The first highlighted element of a comment's passage. */
export function commentElement(root: ParentNode, id: string) {
  return root.querySelector<HTMLElement>(
    `[data-comment-id="${CSS.escape(id)}"]`,
  );
}

/** Drops comment marks from pasted text when that comment is still in the
 *  document (a copy); a cut passage pasted elsewhere keeps its comment. */
function stripCopies(slice: Slice, present: Set<string>): Slice {
  const map = (fragment: Fragment): Fragment => {
    const nodes: PMNode[] = [];
    fragment.forEach((node) => {
      const next = node.isText
        ? node.mark(
            node.marks.filter(
              (m) => m.type.name !== "comment" || !present.has(m.attrs.id),
            ),
          )
        : node.copy(map(node.content));
      nodes.push(next);
    });
    return Fragment.fromArray(nodes);
  };
  return new Slice(map(slice.content), slice.openStart, slice.openEnd);
}

/**
 * Writes the HTML that leaves the editor without comments, so their ids
 * don't reach other apps. Only a cut keeps them, so that pasting the passage
 * moves its comment. (A passage dragged within the editor moves as it is,
 * not as HTML, and so keeps its comment too.)
 */
class ClipboardSerializer extends DOMSerializer {
  cutting = false;
  constructor(private all: DOMSerializer) {
    const { comment: _comment, ...marks } = all.marks;
    super(all.nodes, marks);
  }
  serializeFragment(
    ...args: Parameters<DOMSerializer["serializeFragment"]>
  ): ReturnType<DOMSerializer["serializeFragment"]> {
    return this.cutting
      ? this.all.serializeFragment(...args)
      : super.serializeFragment(...args);
  }
}

type JSONNode = {
  marks?: { type: string }[];
  content?: JSONNode[];
  [key: string]: unknown;
};
/** Editor content without comment marks. Text the comment split is joined
 *  back, so formatting around a comment's edges is written exactly as it
 *  would be without the comment. */
export function withoutComments<T extends JSONNode | JSONNode[]>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => withoutComments(v)) as T;
  const node: JSONNode = { ...(value as JSONNode) };
  if (node.marks) {
    const marks = node.marks.filter((m) => m.type !== "comment");
    if (marks.length) node.marks = marks;
    else delete node.marks;
  }
  if (node.content) {
    const merged: JSONNode[] = [];
    for (const child of node.content.map((c) => withoutComments(c))) {
      const last = merged[merged.length - 1];
      if (
        last?.type === "text" &&
        child.type === "text" &&
        JSON.stringify(last.marks ?? []) === JSON.stringify(child.marks ?? [])
      )
        merged[merged.length - 1] = {
          ...last,
          text: String(last.text) + String(child.text),
        };
      else merged.push(child);
    }
    node.content = merged;
  }
  return node as T;
}

export const CommentMark = Mark.create<{ hub: CommentHub | null }>({
  name: "comment",
  inclusive: false,
  // Passages may overlap: several comments can share words.
  excludes: "",
  spanning: true,
  addOptions() {
    return { hub: null };
  },
  onBeforeCreate() {
    // Comments never reach the Markdown: the serializer sees the text as if
    // there were none. (Without this, a comment ending inside italic text
    // could close and reopen the italic.)
    const manager = this.editor.markdown;
    if (!manager) return;
    const serialize = manager.serialize.bind(manager);
    manager.serialize = (doc) => serialize(withoutComments(doc as JSONNode));
  },
  addAttributes() {
    return {
      id: {
        default: null,
        parseHTML: (el) => el.getAttribute("data-comment-id"),
        renderHTML: (attrs) => ({ "data-comment-id": attrs.id }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-comment-id]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      "span",
      // The class is what makes it a highlight. Without comments, the plain
      // element still keeps a cut passage's comment for pasting.
      mergeAttributes(
        this.options.hub?.add ? { class: "comment-anchor" } : {},
        HTMLAttributes,
      ),
      0,
    ];
  },
  addProseMirrorPlugins() {
    const hub = this.options.hub;
    const editor = this.editor;
    if (!hub) return [];
    const clipboard = new ClipboardSerializer(
      DOMSerializer.fromSchema(editor.schema),
    );
    const leaving = (_view: unknown, event: Event) => {
      clipboard.cutting = event.type === "cut";
      return false;
    };
    return [
      new Plugin({
        key,
        props: {
          clipboardSerializer: clipboard,
          // These run just before the editor writes the HTML.
          handleDOMEvents: { copy: leaving, cut: leaving, dragstart: leaving },
          handleKeyDown(_view, event) {
            if (hub.add && isCommand(event, "comment")) {
              event.preventDefault();
              hub.add(editor);
              return true;
            }
            return false;
          },
          handleClick(_view, _pos, event) {
            const el = (event.target as Element | null)?.closest?.(
              "[data-comment-id]",
            );
            hub.activate?.(el?.getAttribute("data-comment-id") ?? null);
            return false;
          },
          transformPasted(slice, view) {
            const present = new Set<string>();
            view.state.doc.descendants((node) => {
              for (const m of node.marks)
                if (m.type.name === "comment") present.add(m.attrs.id);
            });
            return present.size ? stripCopies(slice, present) : slice;
          },
        },
        view(view) {
          // Phones: a quick tap on a passage while you aren't typing shows
          // its comment icon without placing the caret, so the keyboard
          // stays down. Only a tap: a long press (selecting), a drag
          // (scrolling) or a second finger is left to the browser, and so
          // is any tap while the text has focus (the caret moves as usual).
          let tap: { x: number; y: number; time: number; id: string } | null =
            null;
          const touchstart = (event: TouchEvent) => {
            tap = null;
            if (event.touches.length !== 1 || view.hasFocus()) return;
            const el = (event.target as Element | null)?.closest?.(
              "[data-comment-id]",
            );
            const id = el?.getAttribute("data-comment-id");
            const touch = event.touches[0];
            if (id)
              tap = {
                x: touch.clientX,
                y: touch.clientY,
                time: event.timeStamp,
                id,
              };
          };
          const touchmove = (event: TouchEvent) => {
            const touch = event.touches[0];
            if (
              tap &&
              (!touch ||
                Math.hypot(touch.clientX - tap.x, touch.clientY - tap.y) > 10)
            )
              tap = null;
          };
          const touchend = (event: TouchEvent) => {
            const t = tap;
            tap = null;
            if (!t || event.timeStamp - t.time > 450 || view.hasFocus()) return;
            const selection = document.getSelection();
            if (selection && !selection.isCollapsed) return;
            if (!hub.touchTap?.(t.id)) return;
            // No click follows, so no caret and no keyboard.
            event.preventDefault();
          };
          const cancel = () => (tap = null);
          const dom = view.dom;
          dom.addEventListener("touchstart", touchstart, { passive: true });
          dom.addEventListener("touchmove", touchmove, { passive: true });
          dom.addEventListener("touchend", touchend, { passive: false });
          dom.addEventListener("touchcancel", cancel, { passive: true });
          const untouch = () => {
            dom.removeEventListener("touchstart", touchstart);
            dom.removeEventListener("touchmove", touchmove);
            dom.removeEventListener("touchend", touchend);
            dom.removeEventListener("touchcancel", cancel);
          };
          // Scanning walks the whole text, so it waits until typing pauses.
          let timer: ReturnType<typeof setTimeout> | undefined;
          const run = () => {
            timer = undefined;
            if (!editor.isDestroyed)
              hub.scanned(editor, scanDoc(editor.state.doc));
          };
          return {
            update(view, previous) {
              if (view.state.doc.eq(previous.doc)) return;
              clearTimeout(timer);
              timer = setTimeout(run, 250);
            },
            destroy() {
              untouch();
              if (timer === undefined) return;
              clearTimeout(timer);
              // The editor is closing (another file, the source view): note
              // where the comments ended up before it goes.
              const scan = scanDoc(editor.state.doc);
              hub.scanned(editor, scan);
            },
          };
        },
      }),
    ];
  },
});
