// The editor's part of a Scroll (src/core/scroll.ts has the rules): each
// file is a `scrollFile` that starts with its name, a `scrollTitle` the
// caret never enters; a nested folder's name is a `scrollFolder` line.
// Nothing the writer does may add, remove or move those lines, or change
// which file they belong to: a guard refuses every change that would, and a
// selection across files is deleted file by file, so both sides keep their
// files. Only the Scroll itself changes its lines, when the file panel
// does, with a transaction marked STRUCTURE.
import { Extension, Node } from "@tiptap/core";
import UniqueID from "@tiptap/extension-unique-id";
import { baseExtensions } from "../richExtensions";
import { CommentMark } from "../commentMark";
import {
  AllSelection,
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import {
  Fragment,
  Slice,
  type Node as PMNode,
  type Schema,
} from "@tiptap/pm/model";
import {
  SCROLL_FILE,
  SCROLL_FOLDER,
  SCROLL_TITLE,
  fileKey,
  folderLineKey,
  planLines,
  type EditorLine,
  type ScrollLine,
} from "../core/scroll";

/** Marks a transaction of the Scroll's own that changes its lines. */
export const STRUCTURE = "fadenScrollStructure";

export const ScrollDocument = Node.create({
  name: "doc",
  topNode: true,
  // Empty while the folder has nothing in it.
  content: `(${SCROLL_FOLDER} | ${SCROLL_FILE})*`,
});

export const ScrollFile = Node.create({
  name: SCROLL_FILE,
  content: `${SCROLL_TITLE} block+`,
  // Joining, lifting and deleting stop at a file's edges.
  isolating: true,
  defining: true,
  selectable: false,
  draggable: false,
  addAttributes() {
    return {
      docId: { default: null, rendered: false },
      depth: { default: 0, rendered: false },
    };
  },
  // Never made from pasted HTML: only the Scroll makes files.
  parseHTML: () => [],
  renderHTML({ node }) {
    return [
      "section",
      { class: "scroll-file", "data-doc-id": String(node.attrs.docId) },
      0,
    ];
  },
});

export const ScrollTitle = Node.create({
  name: SCROLL_TITLE,
  atom: true,
  selectable: false,
  draggable: false,
  addAttributes() {
    return { title: { default: "", rendered: false } };
  },
  parseHTML: () => [],
  renderHTML({ node }) {
    return [
      "div",
      { class: "scroll-title", contenteditable: "false" },
      String(node.attrs.title),
    ];
  },
});

export const ScrollFolder = Node.create({
  name: SCROLL_FOLDER,
  atom: true,
  selectable: false,
  draggable: false,
  addAttributes() {
    return {
      path: { default: "", rendered: false },
      name: { default: "", rendered: false },
      depth: { default: 0, rendered: false },
    };
  },
  parseHTML: () => [],
  renderHTML({ node }) {
    return [
      "div",
      {
        class: "scroll-folder",
        contenteditable: "false",
        "data-depth": String(node.attrs.depth),
      },
      String(node.attrs.name),
    ];
  },
});

/** Whether two documents have the same lines: same files, in the same
 *  order, each with its name first, and the same folder lines. */
export function sameLines(a: PMNode, b: PMNode): boolean {
  if (a.childCount !== b.childCount) return false;
  for (let i = 0; i < a.childCount; i++) {
    const x = a.child(i),
      y = b.child(i);
    if (x === y) continue;
    if (x.type !== y.type) return false;
    if (x.type.name === SCROLL_FOLDER) {
      if (x.attrs.path !== y.attrs.path || x.attrs.name !== y.attrs.name)
        return false;
      continue;
    }
    if (x.attrs.docId !== y.attrs.docId) return false;
    const t = x.firstChild,
      u = y.firstChild;
    if (t !== u && (u?.type.name !== SCROLL_TITLE || !t || !t.sameMarkup(u)))
      return false;
  }
  return true;
}

/** The top-level line around a position, by index. */
const lineIndex = (doc: PMNode, pos: number) =>
  doc.resolve(Math.min(pos, doc.content.size)).index(0);

/** Whether the selection reaches beyond one file. */
export function spansFiles(state: EditorState): boolean {
  const { from, to, empty } = state.selection;
  if (empty) return false;
  const doc = state.doc;
  return (
    lineIndex(doc, from) !== lineIndex(doc, to) ||
    doc.child(lineIndex(doc, from)).type.name !== SCROLL_FILE
  );
}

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

/**
 * Deletes the selection file by file: the text of each file it covers goes,
 * every file stays. A file covered whole keeps one empty paragraph. The
 * caret ends where the selection started.
 */
export function deleteAcross(state: EditorState): Transaction {
  const { from, to } = state.selection;
  const tr = state.tr;
  const pieces = fileBodies(state.doc)
    .map((b) => ({ from: Math.max(from, b.from), to: Math.min(to, b.to), b }))
    .filter((p) => p.from < p.to);
  const paragraph = state.schema.nodes.paragraph;
  for (const p of [...pieces].reverse())
    if (p.from <= p.b.from && p.to >= p.b.to)
      tr.replaceWith(p.b.from, p.b.to, paragraph.create());
    else tr.delete(p.from, p.to);
  // The caret stays in the first file the selection touched.
  const first = pieces[0];
  if (first) {
    const body = {
      from: tr.mapping.map(first.b.from, -1),
      to: tr.mapping.map(first.b.to, 1),
    };
    const at = tr.doc.resolve(tr.mapping.map(first.from, -1));
    const inside = [-1, 1]
      .map((bias) => TextSelection.near(at, bias))
      .find((s) => s.from >= body.from && s.to <= body.to);
    tr.setSelection(inside ?? TextSelection.near(at, -1));
  } else
    tr.setSelection(TextSelection.near(tr.doc.resolve(tr.mapping.map(from))));
  return tr.scrollIntoView();
}

/** Pasted content without the Scroll's own lines: a title or folder name
 *  becomes a paragraph, a file only its blocks. */
export function flattenSlice(slice: Slice, schema: Schema): Slice {
  let changed = false;
  const nodes: PMNode[] = [];
  const asText = (text: string) =>
    schema.nodes.paragraph.create(null, text ? schema.text(text) : null);
  slice.content.forEach((node) => {
    if (node.type.name === SCROLL_FILE) {
      changed = true;
      node.forEach((child) =>
        nodes.push(
          child.type.name === SCROLL_TITLE
            ? asText(String(child.attrs.title))
            : child,
        ),
      );
    } else if (node.type.name === SCROLL_FOLDER) {
      changed = true;
      nodes.push(asText(String(node.attrs.name)));
    } else if (node.type.name === SCROLL_TITLE) {
      changed = true;
      nodes.push(asText(String(node.attrs.title)));
    } else nodes.push(node);
  });
  if (!changed) return slice;
  const opens = (node: PMNode | null) => node?.type.name === SCROLL_FILE;
  return new Slice(
    Fragment.from(nodes),
    Math.max(0, slice.openStart - (opens(slice.content.firstChild) ? 1 : 0)),
    Math.max(0, slice.openEnd - (opens(slice.content.lastChild) ? 1 : 0)),
  );
}

const guardKey = new PluginKey("scrollGuard");
/** The arrow keys, by the way they go. */
const arrows: Record<string, number> = {
  ArrowLeft: -1,
  ArrowUp: -1,
  ArrowRight: 1,
  ArrowDown: 1,
};

/** Keeps every file's boundaries and title where they are. */
export const ScrollGuard = Extension.create({
  name: "scrollGuard",
  // Ahead of every key and paste handler, so a selection across files never
  // reaches one.
  priority: 1000,
  // A cut of a selection across files deletes file by file.
  dispatchTransaction({ transaction, next }) {
    const state = this.editor.state;
    if (
      transaction.getMeta("uiEvent") === "cut" &&
      transaction.before === state.doc &&
      spansFiles(state)
    )
      return next(deleteAcross(state).setMeta("uiEvent", "cut"));
    next(transaction);
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: guardKey,
        filterTransaction: (tr) =>
          !tr.docChanged ||
          !!tr.getMeta(STRUCTURE) ||
          sameLines(tr.before, tr.doc),
        props: {
          handleKeyDown(view, event) {
            // An arrow after Select all goes to the end or the start of
            // the text, as in a file. WebKit leaves the selection as it is
            // when the Scroll starts or ends with a name it can't edit.
            const arrow = arrows[event.key];
            if (
              arrow &&
              view.state.selection instanceof AllSelection &&
              !event.shiftKey &&
              !event.altKey &&
              !event.metaKey &&
              !event.ctrlKey
            ) {
              const { doc } = view.state;
              view.dispatch(
                view.state.tr
                  .setSelection(
                    arrow > 0
                      ? TextSelection.atEnd(doc)
                      : TextSelection.atStart(doc),
                  )
                  .scrollIntoView(),
              );
              return true;
            }
            if (!["Backspace", "Delete", "Enter"].includes(event.key))
              return false;
            if (!spansFiles(view.state)) return false;
            view.dispatch(deleteAcross(view.state));
            // Enter goes on to split the paragraph at the caret.
            return event.key !== "Enter";
          },
          handleTextInput(view, _from, _to, text) {
            if (!spansFiles(view.state)) return false;
            view.dispatch(deleteAcross(view.state).insertText(text));
            return true;
          },
          handlePaste(view, _event, slice) {
            if (!spansFiles(view.state)) return false;
            view.dispatch(
              deleteAcross(view.state)
                .replaceSelection(flattenSlice(slice, view.state.schema))
                .setMeta("uiEvent", "paste")
                .scrollIntoView(),
            );
            return true;
          },
          transformPasted: (slice, view) =>
            flattenSlice(slice, view.state.schema),
        },
      }),
    ];
  },
});

/** A line's key, as in the outline (core/scroll.ts). */
export const lineKey = (line: PMNode) =>
  line.type.name === SCROLL_FOLDER
    ? folderLineKey(String(line.attrs.path))
    : fileKey(String(line.attrs.docId));

/** The editor's lines, for checking them against the outline. */
export function editorLines(doc: PMNode): EditorLine[] {
  const lines: EditorLine[] = [];
  doc.forEach((line) =>
    lines.push({
      type: line.type.name,
      docId: line.attrs.docId,
      path: line.attrs.path,
      first: line.firstChild?.type.name,
    }),
  );
  return lines;
}

/**
 * The files whose text a change touched, by id: their lines are new nodes.
 * Only for a change that kept the lines (the guard makes sure of that).
 */
export function changedFiles(before: PMNode, after: PMNode): string[] {
  const ids: string[] = [];
  if (before.childCount !== after.childCount) return ids;
  for (let i = 0; i < after.childCount; i++) {
    const line = after.child(i);
    if (line !== before.child(i) && line.type.name === SCROLL_FILE)
      ids.push(String(line.attrs.docId));
  }
  return ids;
}

/**
 * Brings the editor's lines to the outline the file panel shows now: files
 * and folders added, removed, renamed or moved. A line that moves is the
 * same node, with its unsaved text; lines that stay keep their place and
 * their undo history. The caret stays in its file. Null when nothing
 * changes. `make` makes the node of a line that is new to the Scroll.
 * Files in `edited` (by key) stay put where they can, and the lines around
 * them move instead, since a moved line loses its undo history.
 */
export function syncLines(
  state: EditorState,
  outline: ScrollLine[],
  make: (line: ScrollLine) => PMNode,
  edited?: ReadonlySet<string>,
): Transaction | null {
  const nodes = new Map<string, PMNode>();
  const current: string[] = [];
  state.doc.forEach((line) => {
    current.push(lineKey(line));
    nodes.set(lineKey(line), line);
  });
  const plan = planLines(
    current,
    outline.map((l) => l.key),
    edited,
  );
  const tr = state.tr;
  const where = () => {
    const found = new Map<string, { pos: number; node: PMNode }>();
    tr.doc.forEach((node, pos) => found.set(lineKey(node), { pos, node }));
    return found;
  };
  // The caret's file and its place in it, if that file moves.
  const head = state.selection.head;
  const caretLine = state.doc.childCount ? lineIndex(state.doc, head) : -1;
  let caret: { key: string; offset: number } | null = null;
  if (caretLine >= 0) {
    let start = 0;
    for (let i = 0; i < caretLine; i++) start += state.doc.child(i).nodeSize;
    caret = { key: current[caretLine], offset: head - start };
  }
  for (const key of plan.remove) {
    const at = where().get(key)!;
    tr.delete(at.pos, at.pos + at.node.nodeSize);
  }
  const byKey = new Map(outline.map((l) => [l.key, l]));
  for (const { key, after } of plan.insert) {
    const pos =
      after === null
        ? 0
        : (({ pos, node }) => pos + node.nodeSize)(where().get(after)!);
    tr.insert(pos, nodes.get(key) ?? make(byKey.get(key)!));
  }
  const found = where();
  for (const line of outline) {
    const { pos, node } = found.get(line.key)!;
    if (line.kind === "folder") {
      if (node.attrs.name !== line.name || node.attrs.depth !== line.depth)
        tr.setNodeMarkup(pos, undefined, {
          ...node.attrs,
          name: line.name,
          depth: line.depth,
        });
      continue;
    }
    if (node.attrs.depth !== line.depth)
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, depth: line.depth });
    if (node.firstChild?.attrs.title !== line.title)
      tr.setNodeMarkup(pos + 1, undefined, { title: line.title });
  }
  if (!tr.docChanged) return null;
  if (caret && plan.remove.includes(caret.key)) {
    const at = where().get(caret.key);
    if (at)
      tr.setSelection(
        TextSelection.near(
          tr.doc.resolve(
            at.pos + Math.min(Math.max(caret.offset, 1), at.node.nodeSize - 1),
          ),
        ),
      );
  }
  return tr.setMeta(STRUCTURE, true).setMeta("addToHistory", false);
}

/** Everything a Scroll adds to the editor. */
export const scrollExtensions = () => [
  ScrollDocument,
  ScrollFile,
  ScrollTitle,
  ScrollFolder,
  ScrollGuard,
];

/** Everything a Scroll's editor reads and keeps, as a file's own editor
 *  does: saved comment passages and block ids included. Comments are
 *  hidden in a Scroll for now; their passages stay marked. */
export const scrollEditorExtensions = () => [
  ...baseExtensions({ document: false }),
  ...scrollExtensions(),
  UniqueID.configure({ types: ["paragraph", "heading", "codeBlock"] }),
  CommentMark.configure({ hub: null }),
];

/** What reads and writes each file's Markdown for a Scroll, as a file's
 *  own editor does. (The Scroll's editor can't: its top node is the
 *  Scroll, not a file.) */
export const fileExtensions = () => [
  ...baseExtensions(),
  CommentMark.configure({ hub: null }),
];
