// A Scroll's Markdown view: every file's Markdown in one source editor, in
// the Scroll's order, each after a boundary that names it. The boundaries
// can be selected, never changed: the caret steps over them, and a change
// that reaches into one is taken apart file by file (typing, deleting,
// pasting, dropping) or refused (anything else, such as formatting across
// files). Each file the writer changes is saved on its own after a pause;
// files left alone are never written. The rules are in core/scrollSource.ts.
// Loaded only when a Scroll opens in this view.
import "./scroll.css";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  EditorSelection,
  EditorState,
  RangeSet,
  StateField,
  Transaction,
  type ChangeSpec,
  type Extension,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";
import { isolateHistory } from "@codemirror/commands";
import { Button } from "@/components/ui/button";
import SourceEditor, { type SourceHandle } from "../SourceEditor";
import {
  scrollOutline,
  scrollPathShown,
  type ScrollLine,
} from "../core/scroll";
import {
  fileAt,
  joinSource,
  outsideBoundaries,
  reachesBoundary,
  splitSource,
  type Boundary,
} from "../core/scrollSource";
import { parseSourceBlocks } from "../sourceModel";
import { flagged } from "../flagged";
import type { HoldTyping } from "./typingPause";
import type { ScrollJump, ScrollPlace } from "./scrollPlace";
import type { Block, Workspace, WritingDoc } from "../types";

/** One file's Markdown from the Scroll's Markdown view, for the app to save. */
export type ScrollSourceSave = {
  id: string;
  markdown: string;
  /** Its blocks, keeping the ids they had (as a file's own source does). */
  anchors: Block[];
  /** The file's stored Markdown as the view last knew it (see ScrollSave). */
  before: string;
};

/** What a boundary shows: the file's name, after the folders it sits in
 *  below the Scroll's own ("" for none). */
type Label = { title: string; folder: string };

class BoundaryWidget extends WidgetType {
  constructor(readonly label: Label) {
    super();
  }
  eq(other: BoundaryWidget) {
    return (
      other.label.title === this.label.title &&
      other.label.folder === this.label.folder
    );
  }
  toDOM() {
    const box = document.createElement("div");
    box.className = "scroll-boundary";
    box.contentEditable = "false";
    const title = document.createElement("div");
    title.className = "scroll-title";
    const { folder } = this.label;
    if (folder) {
      const path = document.createElement("span");
      path.className = "scroll-path";
      path.textContent = scrollPathShown(folder);
      title.append(path);
    }
    title.append(this.label.title);
    box.append(title);
    return box;
  }
  // A drop on a file's name reaches the editor, which puts the text at the
  // start of that file; every other event stays with the name.
  ignoreEvent(event: Event) {
    return event.type !== "dragover" && event.type !== "drop";
  }
}

/** The boundaries as the text changes: typing at a boundary's start stays
 *  in the file before it, at its end goes into the file after it. */
const boundaryField = StateField.define<Boundary[]>({
  create: () => [],
  update: (boundaries, tr) =>
    tr.docChanged
      ? boundaries.map((b) => ({
          ...b,
          from: tr.changes.mapPos(b.from, 1),
          to: tr.changes.mapPos(b.to, -1),
        }))
      : boundaries,
});

/** The edits taken apart file by file; anything else that reaches into a
 *  boundary is refused. A drag moves text only from within one file: its
 *  drop may land on a boundary, and goes to the start of the file after. */
const takenApart = [
  "input.type",
  "input.paste",
  "input.drop",
  "move.drop",
  "delete",
  "undo",
  "redo",
];

/** A change that reaches into a boundary, or types ahead of the first
 *  file, taken apart: each file's part of what it removes, and what it
 *  inserts at the start of the first, never on a boundary. A change that
 *  can't be taken apart is refused, and `refused` is told. */
const filterChanges = (refused: () => void) => (tr: Transaction) => {
  if (!tr.docChanged) return tr;
  const boundaries = tr.startState.field(boundaryField);
  let reaches = false;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    if (
      reachesBoundary(fromA, toA, boundaries) ||
      (fromA === 0 && inserted.length > 0 && boundaries.length > 0)
    )
      reaches = true;
  });
  if (!reaches) return tr;
  let moves = false;
  if (tr.isUserEvent("move.drop"))
    tr.changes.iterChanges((fromA, toA) => {
      if (fromA < toA && reachesBoundary(fromA, toA, boundaries)) moves = true;
    });
  if (moves || !takenApart.some((event) => tr.isUserEvent(event))) {
    refused();
    return {};
  }
  const changes: ChangeSpec[] = [];
  let caret = -1;
  let length = 0;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    const parts = fromA < toA ? outsideBoundaries(fromA, toA, boundaries) : [];
    const text = inserted.toString();
    // Only a boundary to delete: nothing happens.
    if (!parts.length && !text) return;
    let at = parts[0]?.from ?? fromA;
    // Never on a boundary, or ahead of the first file.
    const on = boundaries.find(
      (b, i) => at < b.to && (at > b.from || (i === 0 && at === b.from)),
    );
    if (on) at = on.to;
    if (parts[0]?.from === at)
      changes.push({ from: at, to: parts[0].to, insert: text });
    else if (text) changes.push({ from: at, insert: text });
    for (const part of parts.slice(parts[0]?.from === at ? 1 : 0))
      changes.push({ from: part.from, to: part.to });
    // After what was put in, else where the first part went.
    if (text || caret < 0) {
      caret = at;
      length = text.length;
    }
  });
  if (!changes.length) return {};
  const userEvent = tr.annotation(Transaction.userEvent);
  return {
    changes,
    ...(caret >= 0
      ? {
          selection: EditorSelection.cursor(
            tr.startState.changes(changes).mapPos(caret, -1) + length,
          ),
        }
      : {}),
    ...(userEvent ? { userEvent } : {}),
    scrollIntoView: true,
  };
};

/** The editor's setup for a Scroll: its boundaries, where they are drawn,
 *  and the rules that keep them. `view` is told the editor. */
function boundaryExtensions(
  boundaries: Boundary[],
  labels: Map<string, Label>,
  view: { current: EditorView | null },
  refused: () => void,
): Extension[] {
  const drawn = (list: Boundary[]): DecorationSet =>
    Decoration.set(
      list.map((b, i) => {
        // The mark's own line: after the line break ending the file before.
        const mark = i === 0 ? b.from : b.from + 1;
        return Decoration.replace({
          widget: new BoundaryWidget(
            labels.get(b.id) ?? { title: "", folder: "" },
          ),
          block: true,
        }).range(mark, mark + 1);
      }),
    );
  return [
    boundaryField.init(() => boundaries),
    EditorView.decorations.from(boundaryField, drawn),
    EditorView.atomicRanges.of((v) =>
      RangeSet.of(
        v.state
          .field(boundaryField)
          .map((b) => Decoration.mark({}).range(b.from, b.to)),
      ),
    ),
    EditorState.transactionFilter.of(filterChanges(refused)),
    ViewPlugin.define((v) => {
      view.current = v;
      return {
        destroy: () => {
          if (view.current === v) view.current = null;
        },
      };
    }),
  ];
}

/** The text and boundaries of the Scroll's files as stored now. */
function read(outline: ScrollLine[], docs: WritingDoc[]) {
  const byId = new Map(docs.map((d) => [d.id, d]));
  const labels = new Map<string, Label>();
  const files: { id: string; markdown: string }[] = [];
  for (const line of outline) {
    const doc = byId.get(line.id);
    if (!doc) continue;
    labels.set(doc.id, { title: line.title, folder: line.folder });
    files.push({ id: doc.id, markdown: doc.markdown });
  }
  return { ...joinSource(files), labels, byId };
}

export default function ScrollSource({
  folder,
  workspace,
  docs,
  fade,
  at,
  onOpenLink,
  onReady,
  onSave,
  onSelection,
  onFile,
  onNewFile,
  jump,
  hold,
}: {
  folder: string;
  /** For drawing: the view follows the Scroll's files, folders and order. */
  workspace: Workspace;
  /** The newest files, which may be ahead of `workspace`. */
  docs: () => WritingDoc[];
  fade: boolean;
  /** Where the caret goes as the view opens. */
  at?: ScrollPlace | null;
  onOpenLink: (href: string) => void;
  /** The view's handle for Find and formatting, and where its caret is. */
  onReady: (
    ready: { handle: SourceHandle; place: () => ScrollPlace | null } | null,
  ) => void;
  onSave: (save: ScrollSourceSave) => void;
  onSelection: (quote: string) => void;
  /** The file the caret is in, whenever it may have changed. */
  onFile?: (id: string | null) => void;
  onNewFile: () => void;
  /** Where the caret goes once the files are read again. */
  jump?: ScrollJump | null;
  hold?: HoldTyping;
}) {
  const outline = useMemo(
    () => scrollOutline(workspace, folder),
    [workspace.docs, workspace.folders, workspace.order, folder],
  );
  // The lines as drawn: a change in the panel draws the view again.
  const shape = outline
    .map((l) => JSON.stringify([l.key, l.folder, l.title]))
    .join("\n");
  const view = useRef<EditorView | null>(null);
  const [problem, setProblem] = useState("");
  // Each drawing of the view, with what it read: the files' stored
  // Markdown as known, and their blocks for ids.
  const [drawing, setDrawing] = useState(() => ({
    round: 0,
    shape,
    ...read(outline, docs()),
  }));
  const known = useRef(new Map<string, string>());
  const anchors = useRef(new Map<string, Block[] | undefined>());
  const remember = (d: typeof drawing) => {
    known.current = new Map(
      d.boundaries.map((b) => [b.id, d.byId.get(b.id)!.markdown]),
    );
    anchors.current = new Map(
      d.boundaries.map((b) => [b.id, d.byId.get(b.id)!.sourceAnchors]),
    );
  };
  const first = useRef(true);
  if (first.current) {
    first.current = false;
    remember(drawing);
  }
  const current = useRef(drawing.round);
  current.current = drawing.round;
  const placeAt = useRef(at);
  // A jump given as the view opens is done by `at`.
  const jumped = useRef(jump?.round);
  // A change across files that can't be taken apart says so for a while.
  const [refusal, setRefusal] = useState(0);
  useEffect(() => {
    if (!refusal) return;
    const timer = setTimeout(() => setRefusal(0), 5000);
    return () => clearTimeout(timer);
  }, [refusal]);
  const extensions = useMemo(
    () =>
      boundaryExtensions(drawing.boundaries, drawing.labels, view, () =>
        setRefusal((n) => n + 1),
      ),
    [drawing],
  );

  /** Saves every file whose Markdown differs from what is stored. */
  const save = () => {
    const v = view.current;
    if (!v || problem) return;
    const files = splitSource(v.state.sliceDoc(), v.state.field(boundaryField));
    if (typeof files === "string") {
      // Never a guess: nothing is saved until the Scroll opens again.
      setProblem(files);
      return;
    }
    for (const [id, markdown] of files) {
      const before = known.current.get(id);
      if (before === undefined || markdown === before) continue;
      const blocks = parseSourceBlocks(markdown, anchors.current.get(id));
      onSave({ id, markdown, anchors: blocks, before });
      known.current.set(id, markdown);
      anchors.current.set(id, blocks);
    }
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  // Files changed elsewhere, or the panel changed: saved first, then the
  // view is drawn again from what is stored, or, when only files' text
  // changed, those files are read again where they are. Before the page is
  // drawn: a key pressed in the view about to go would be lost.
  useLayoutEffect(() => {
    const stored = new Map(docs().map((d) => [d.id, d.markdown]));
    const stale = [...known.current].some(
      ([id, markdown]) => stored.has(id) && stored.get(id) !== markdown,
    );
    const go = jump && jump.round !== jumped.current ? jump.place : null;
    if (jump) jumped.current = jump.round;
    if (shape === drawing.shape && !stale) {
      if (go) goTo(go);
      return;
    }
    // Dictation ends where its file is read again, or the view is drawn
    // again: what was heard is the file's, and saved with it.
    const spoken = flagged.dictation?.dictatedFiles() ?? [];
    if (
      shape !== drawing.shape ||
      spoken.some((id) => stored.get(id) !== known.current.get(id))
    )
      flagged.dictation?.finishDictating();
    saveRef.current();
    if (shape === drawing.shape && !problem && readAgain()) {
      if (go) goTo(go);
      return;
    }
    placeAt.current = go ?? place();
    const next = {
      round: drawing.round + 1,
      shape,
      ...read(outline, docs()),
    };
    remember(next);
    setDrawing(next);
  }, [shape, workspace.docs, jump]);

  /**
   * Replaces the text of each file changed elsewhere (a restored version,
   * Replace in all files) with what is stored, in the view as it is: one
   * step of undo of its own, so every other file keeps its undo history,
   * and undo takes this back before what came before it. False without a
   * view.
   */
  function readAgain(): boolean {
    const v = view.current;
    if (!v) return false;
    const byId = new Map(docs().map((d) => [d.id, d]));
    const boundaries = v.state.field(boundaryField);
    const changes: ChangeSpec[] = [];
    boundaries.forEach((b, i) => {
      const doc = byId.get(b.id);
      if (!doc || doc.markdown === known.current.get(b.id)) return;
      const end =
        i + 1 < boundaries.length ? boundaries[i + 1].from : v.state.doc.length;
      changes.push({ from: b.to, to: end, insert: doc.markdown });
      known.current.set(b.id, doc.markdown);
      anchors.current.set(b.id, doc.sourceAnchors);
    });
    // Exactly a file's text, never a boundary: past the rules for edits.
    if (changes.length)
      v.dispatch({
        changes,
        filter: false,
        annotations: isolateHistory.of("full"),
      });
    return true;
  }
  /** The file a place is in, and where its text starts and ends. */
  function bodyAt(pos: number) {
    const v = view.current;
    if (!v) return null;
    const boundaries = v.state.field(boundaryField);
    const id = fileAt(pos, boundaries)?.id;
    const i = boundaries.findIndex((b) => b.id === id);
    if (i < 0) return null;
    const to = boundaries[i + 1]?.from ?? v.state.doc.length;
    return { id: boundaries[i].id, from: boundaries[i].to, to };
  }
  /** Where the caret is: its block, and with `exact` its offset too. */
  function place(exact = false): ScrollPlace | null {
    const v = view.current;
    if (!v) return null;
    const boundaries = v.state.field(boundaryField);
    const found = fileAt(v.state.selection.main.head, boundaries);
    if (!found) return null;
    const i = boundaries.findIndex((b) => b.id === found.id);
    const end =
      i + 1 < boundaries.length ? boundaries[i + 1].from : v.state.doc.length;
    const markdown = v.state.sliceDoc(boundaries[i].to, end);
    const blocks = parseSourceBlocks(markdown);
    let block = 0;
    blocks.forEach((b, i) => {
      if (b.pos <= found.offset) block = i;
    });
    return exact
      ? { id: found.id, block, offset: found.offset }
      : { id: found.id, block };
  }
  /** Tells the app the file the caret is in. */
  function reportFile() {
    const v = view.current;
    if (!v || !onFile) return;
    const at = fileAt(
      v.state.selection.main.head,
      v.state.field(boundaryField),
    );
    onFile(at?.id ?? null);
  }
  /** Puts the caret at its offset in a file, or at the start of a block of
   *  the file, or of the file. */
  function goTo(where: ScrollPlace) {
    const v = view.current;
    if (!v) return;
    const boundaries = v.state.field(boundaryField);
    const i = boundaries.findIndex((b) => b.id === where.id);
    if (i < 0) return;
    const end =
      i + 1 < boundaries.length ? boundaries[i + 1].from : v.state.doc.length;
    const blocks = parseSourceBlocks(v.state.sliceDoc(boundaries[i].to, end));
    const block = blocks[Math.min(where.block, blocks.length - 1)];
    const pos =
      boundaries[i].to +
      (where.offset !== undefined
        ? Math.min(where.offset, end - boundaries[i].to)
        : (block?.pos ?? 0));
    v.dispatch({
      selection: EditorSelection.cursor(pos),
      effects: EditorView.scrollIntoView(pos, { y: "start", yMargin: 80 }),
    });
  }

  useEffect(() => () => onReady(null), []);
  const round = drawing.round;

  return (
    <div className="writing-editor scroll-source">
      {problem && (
        <p className="scroll-problem" role="alert">
          Changes in this Scroll can't be saved: it holds {problem}. Copy
          anything you need, then open the folder again.
        </p>
      )}
      <p className="scroll-refusal" role="status">
        {refusal
          ? "That reaches across files. Select within one file to format or move text."
          : ""}
      </p>
      {!drawing.boundaries.length ? (
        // No file to type in: text here would belong to none.
        <div className="scroll-notice">
          <p>There are no files in this Scroll yet.</p>
          <Button variant="outline" size="sm" onClick={onNewFile}>
            New file
          </Button>
        </div>
      ) : (
        <SourceEditor
          key={round}
          markdown={drawing.text}
          fade={fade}
          extensions={extensions}
          onOpenLink={onOpenLink}
          hold={hold}
          onReady={(handle) => {
            onReady({
              handle: {
                ...handle,
                fileAt: bodyAt,
                // Find never stops on a boundary.
                findMatches: (pattern) => {
                  const boundaries = view.current?.state.field(boundaryField);
                  return handle
                    .findMatches(pattern)
                    .filter(
                      (m) =>
                        !boundaries ||
                        !reachesBoundary(m.from, m.to, boundaries),
                    );
                },
              },
              place: () => place(true),
            });
            // Kept until the view is drawn again: a view made twice for the
            // same drawing (React's checks while developing) goes there too.
            if (placeAt.current) goTo(placeAt.current);
            reportFile();
          }}
          onChange={(_text, _blocks, byWriter) => {
            // A view drawn over tells what it still held as it goes: saved
            // already, and never over what changed elsewhere since.
            if (byWriter && round === current.current) saveRef.current();
          }}
          onSelection={(_id, quote) => {
            onSelection(quote);
            reportFile();
          }}
        />
      )}
    </div>
  );
}
