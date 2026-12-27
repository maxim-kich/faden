// Dictation in Markdown, of a file or a Scroll: the text it speaks into
// (dictationText.ts), and what it keeps in the source editor's state. Where
// words land in Markdown is core/markdownPlace.ts. Loaded with the first
// Markdown view that dictation is on in, so the usual page loads nothing of
// the source editor for it.
import { isolateHistory } from "@codemirror/commands";
import {
  Compartment,
  EditorSelection,
  Prec,
  StateEffect,
  StateField,
  Transaction,
  type EditorState,
  type Extension,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
} from "@codemirror/view";
import {
  nextDictation,
  noDictation,
  type DictationChange,
  type DictationState,
} from "../core/dictationState";
import {
  atTextStart,
  behindMarkers,
  markdownAround,
  markdownLanding,
} from "../core/markdownPlace";
import type { Range, TextEdit } from "../core/openWords";
import type { SourceHandle } from "../SourceEditor";
import { paragraphLines } from "../sourceFocus";
import type { DictationHandlers, DictationText, Put } from "./dictationText";

const changeDictation = StateEffect.define<DictationChange>();

/** The changes of a transaction, from the first to the last. */
function editsOf(tr: Transaction): TextEdit[] {
  const edits: TextEdit[] = [];
  const history = tr.isUserEvent("undo") || tr.isUserEvent("redo");
  tr.changes.iterChanges((fromA, toA, from, end, inserted) =>
    edits.push({
      from,
      to: from + toA - fromA,
      size: end - from,
      breaks: /\s/.test(inserted.toString()),
      history,
    }),
  );
  return edits;
}

/** What stands in the text at the voice: one element for as long as it
 *  listens, which dictationMark.ts draws into. */
class Voice extends WidgetType {
  constructor(readonly element: HTMLElement) {
    super();
  }
  eq(other: Voice) {
    return other.element === this.element;
  }
  toDOM() {
    return this.element;
  }
  // A press on the unsettled words puts the caret there.
  ignoreEvent() {
    return false;
  }
}

function drawn(state: EditorState, dictation: DictationState) {
  const { mark, point, replace, open, fresh } = dictation;
  const marked = (name: string, { from, to }: Range) =>
    from < to ? [Decoration.mark({ class: name }).range(from, to)] : [];
  return Decoration.set(
    [
      ...fresh.flatMap((words) => marked("dictation-fresh", words)),
      ...(open ? marked("dictation-open", open) : []),
      ...(replace ? marked("dictation-replaced", replace) : []),
      ...(mark
        ? [
            // Hyper focus keeps the paragraph being spoken in full ink.
            ...paragraphLines(state, point, point),
            Decoration.widget({
              widget: new Voice(mark as HTMLElement),
              side: 1,
            }).range(point),
          ]
        : []),
    ],
    true,
  );
}

const dictation = StateField.define<DictationState>({
  create: () => noDictation,
  update(old, tr) {
    const own = tr.effects.find((effect) => effect.is(changeDictation));
    return nextDictation(
      old,
      {
        edited: tr.docChanged,
        selected: !!tr.selection,
        // Every edit of the writer's says what it is.
        byApp: tr.annotation(Transaction.userEvent) === undefined,
        map: (place, side) => tr.changes.mapPos(place, side),
        edits: old.open ? editsOf(tr) : [],
        same: (before, now) =>
          tr.startState.sliceDoc(before.from, before.to) ===
          tr.newDoc.sliceString(now.from, now.to),
      },
      own?.value,
      // Never on a file boundary: those can't be changed.
      (place) => place,
    );
  },
  provide: (field) =>
    EditorView.decorations.compute([field, "doc"], (state) =>
      drawn(state, state.field(field)),
    ),
});

class SourceText implements DictationText {
  private readonly view: EditorView;
  private readonly slot = new Compartment();
  private readonly watching = new Set<() => void>();
  private handlers: DictationHandlers | null = null;
  gone = false;
  constructor(private readonly source: SourceHandle) {
    this.view = source.view;
  }
  private get now(): EditorState {
    return this.view.state;
  }
  get dom() {
    return this.view.dom;
  }
  get focused() {
    return this.view.hasFocus;
  }
  get composing() {
    return this.view.compositionStarted || this.view.composing;
  }
  get state() {
    return this.now.field(dictation, false) ?? noDictation;
  }
  get selection() {
    return this.now.selection.main;
  }
  get version() {
    return this.now.doc;
  }
  get atStart() {
    const { from, to } = this.selection;
    return from === to && to <= this.fileAt(0).from;
  }

  /** The text of the file a place is in: all there is, but in a Scroll. */
  private fileAt(place: number): Range & { id?: string } {
    return this.source.fileAt?.(place) ?? { from: 0, to: this.now.doc.length };
  }
  /** The line at a place, and those next to it in the same file. */
  private lineAt(place: number) {
    const { doc } = this.now;
    const file = this.fileAt(place);
    const line = doc.lineAt(Math.min(Math.max(place, file.from), file.to));
    return {
      line,
      above: line.from > file.from ? doc.line(line.number - 1).text : "",
      below: line.to < file.to ? doc.line(line.number + 1).text : "",
    };
  }

  read(from: number, to: number) {
    return this.now.sliceDoc(from, Math.min(to, this.now.doc.length));
  }
  cut({ from, to }: Range) {
    return this.now.sliceDoc(from, to);
  }
  around(from: number, to: number) {
    const first = this.lineAt(from);
    const last = this.lineAt(to);
    return markdownAround(
      { ...first, line: first.line.text, from: from - first.line.from },
      { ...last, line: last.line.text, to: to - last.line.from },
    );
  }
  landing(place: number) {
    const { line } = this.lineAt(place);
    return line.from + markdownLanding(line.text, place - line.from);
  }
  replacedFrom(place: number) {
    const { line } = this.lineAt(place);
    return line.from + behindMarkers(line.text, place - line.from);
  }
  lineStart(place: number) {
    const { line } = this.lineAt(place);
    return atTextStart(line.text, place - line.from);
  }
  fileOf(place: number) {
    return this.fileAt(place).id;
  }

  change(put: Put | null, after: Parameters<DictationText["change"]>[1]) {
    const { empty, anchor, head, from } = this.selection;
    const what = (put?.what as string | null) ?? "";
    const changes = this.now.changes(
      put ? { from: put.from, to: put.to, insert: what } : [],
    );
    const kept = (place: number) =>
      changes.mapPos(place, empty || place !== from ? -1 : 1);
    const { select, state } =
      typeof after === "function"
        ? after(put ? put.from + what.length : 0, (place) =>
            changes.mapPos(place, 1),
          )
        : after;
    this.view.dispatch({
      changes,
      selection:
        typeof select === "number"
          ? { anchor: select }
          : select
            ? { anchor: select.anchor, head: select.head }
            : put?.stays
              ? { anchor: kept(anchor), head: kept(head) }
              : undefined,
      effects: state ? changeDictation.of(state) : [],
      ...(put
        ? {
            annotations: isolateHistory.of("full"),
            userEvent: "input.dictate",
          }
        : {}),
    });
  }
  toEnd() {
    this.view.dispatch({
      selection: EditorSelection.cursor(this.now.doc.length),
    });
  }
  focus() {
    this.view.focus();
  }
  readCaret() {
    const { view } = this;
    const selection = view.dom.ownerDocument.getSelection();
    if (!selection?.anchorNode || !selection.focusNode) return;
    if (
      !view.contentDOM.contains(selection.anchorNode) ||
      !view.contentDOM.contains(selection.focusNode)
    )
      return;
    const anchor = view.posAtDOM(selection.anchorNode, selection.anchorOffset);
    const head = view.posAtDOM(selection.focusNode, selection.focusOffset);
    if (anchor !== this.selection.anchor || head !== this.selection.head)
      view.dispatch({ selection: { anchor, head }, userEvent: "select" });
  }

  box(place: number) {
    const { view } = this;
    const box = view.coordsAtPos(place, 1);
    if (box) return box;
    // Lines far out of view aren't drawn: about where it is.
    const top = view.documentTop + view.lineBlockAt(place).top;
    return {
      left: view.contentDOM.getBoundingClientRect().left,
      top,
      bottom: top + view.defaultLineHeight,
    };
  }
  placeAt(x: number, y: number) {
    return this.view.posAtCoords({ x, y }, false);
  }
  lineHeight() {
    return this.view.defaultLineHeight;
  }

  install() {
    const extension: Extension = [
      dictation,
      // Before the editor's own keys: unsettled words become text first.
      Prec.highest(
        EditorView.domEventHandlers({
          keydown: (event) => {
            this.handlers?.keydown(event);
            return false;
          },
        }),
      ),
      EditorView.updateListener.of(({ startState, state, transactions }) => {
        if (transactions.length)
          this.handlers?.changed({
            edited: state.doc !== startState.doc,
            shorter: state.doc.length < startState.doc.length,
            selected: !state.selection.eq(startState.selection),
          });
        this.watching.forEach((notify) => notify());
      }),
      ViewPlugin.define(() => ({ destroy: () => void (this.gone = true) })),
    ];
    this.gone = false;
    this.view.dispatch({
      effects: this.slot.get(this.now)
        ? this.slot.reconfigure(extension)
        : StateEffect.appendConfig.of(this.slot.of(extension)),
    });
    return () => {
      if (!this.gone)
        this.view.dispatch({ effects: this.slot.reconfigure([]) });
    };
  }
  handle(handlers: DictationHandlers | null) {
    this.handlers = handlers;
  }
  watch(notify: () => void) {
    this.watching.add(notify);
    return () => void this.watching.delete(notify);
  }
}

const texts = new WeakMap<SourceHandle, SourceText>();
/** This source's text, the same each time. */
export function sourceText(source: SourceHandle): DictationText {
  let text = texts.get(source);
  if (!text) texts.set(source, (text = new SourceText(source)));
  return text;
}
