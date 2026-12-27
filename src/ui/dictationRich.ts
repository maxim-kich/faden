// Dictation in the usual page, of a file or a Scroll: the text it speaks into
// (dictationText.ts), and what it keeps in the editor's state.
import type { Editor } from "@tiptap/core";
import { GapCursor } from "@tiptap/pm/gapcursor";
import { closeHistory } from "@tiptap/pm/history";
import { Slice, type Node as PMNode } from "@tiptap/pm/model";
import {
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import {
  nextDictation,
  noDictation,
  type DictationChange,
  type DictationState,
} from "../core/dictationState";
import type { Range, TextEdit } from "../core/openWords";
import { betweenWords } from "../core/spokenText";
import type {
  After,
  DictationHandlers,
  DictationText,
  Put,
} from "./dictationText";
import { fileAt, textNear } from "./scrollText";
import { readVisibleCaret } from "./visibleCaret";

const key = new PluginKey<DictationState>("dictation");
const handlers = new WeakMap<EditorView, DictationHandlers>();

/** The changes of a transaction, step by step. */
function editsOf(tr: Transaction): TextEdit[] {
  const edits: TextEdit[] = [];
  tr.steps.forEach((step, i) => {
    const doc = tr.docs[i + 1] ?? tr.doc;
    step.getMap().forEach((from, to, start, end) => {
      const text = doc.textBetween(start, end, "\n", "\n");
      edits.push({
        from,
        to,
        size: end - start,
        breaks: text.length !== end - start || /\s/.test(text),
        history: !!tr.getMeta("history$"),
      });
    });
  });
  return edits;
}

const plugin = () =>
  new Plugin<DictationState>({
    key,
    state: {
      init: () => noDictation,
      apply(tr, old) {
        const text = (doc: PMNode, { from, to }: Range) =>
          doc.textBetween(from, to, "\n");
        return nextDictation(
          old,
          {
            edited: tr.docChanged,
            selected: tr.selectionSet,
            byApp: tr.getMeta("addToHistory") === false,
            map: (place, side) => tr.mapping.map(place, side),
            edits: old.open ? editsOf(tr) : [],
            same: (before, now) =>
              text(tr.before, before) === text(tr.doc, now),
          },
          tr.getMeta(key) as DictationChange | undefined,
          (place) => textNear(tr.doc, place),
        );
      },
    },
    props: {
      decorations(state) {
        const { mark, point, replace, open, fresh } = key.getState(state)!;
        const shown = fresh.map(({ from, to }) =>
          Decoration.inline(from, to, { class: "dictation-fresh" }),
        );
        if (open)
          shown.push(
            Decoration.inline(open.from, open.to, {
              class: "dictation-open",
            }),
          );
        if (replace)
          shown.push(
            Decoration.inline(replace.from, replace.to, {
              class: "dictation-replaced",
            }),
          );
        if (mark) {
          const $point = state.doc.resolve(point);
          shown.push(
            Decoration.widget(point, () => mark as HTMLElement, {
              key: "dictation",
              side: 1,
              ignoreSelection: true,
            }),
          );
          // Hyper focus keeps the paragraph being spoken in full ink.
          if ($point.parent.isTextblock)
            shown.push(
              Decoration.node($point.before(), $point.after(), {
                class: "is-focus-block",
              }),
            );
        }
        return DecorationSet.create(state.doc, shown);
      },
      handleKeyDown(view, event) {
        handlers.get(view)?.keydown(event);
        return false;
      },
    },
    view: () => ({
      update: (view, before) => {
        const { doc, selection } = view.state;
        handlers.get(view)?.changed({
          edited: doc !== before.doc,
          shorter: doc.content.size < before.doc.content.size,
          selected: !selection.eq(before.selection),
        });
      },
    }),
  });

/** A caret there, also between blocks. */
function caretAt(doc: PMNode, pos: number): Selection {
  const $pos = doc.resolve(pos);
  return $pos.parent.isTextblock
    ? TextSelection.create(doc, pos)
    : new GapCursor($pos);
}
function selecting(doc: PMNode, select: NonNullable<After["select"]>) {
  if (typeof select === "number") return caretAt(doc, select);
  if (select instanceof Selection) return select;
  const { anchor, head } = select;
  return TextSelection.between(doc.resolve(anchor), doc.resolve(head));
}

class RichText implements DictationText {
  private readonly view: EditorView;
  constructor(private readonly editor: Editor) {
    this.view = editor.view;
  }
  private get now(): EditorState {
    return this.view.state;
  }
  get dom() {
    return this.view.dom;
  }
  get gone() {
    return this.view.isDestroyed;
  }
  get focused() {
    return this.view.hasFocus();
  }
  get composing() {
    return this.view.composing;
  }
  get state() {
    return key.getState(this.now) ?? noDictation;
  }
  get selection() {
    return this.now.selection;
  }
  get version() {
    return this.now.doc;
  }
  get atStart() {
    return this.now.selection.eq(Selection.atStart(this.now.doc));
  }

  read(from: number, to: number) {
    const { doc } = this.now;
    return doc.textBetween(from, Math.min(to, doc.content.size), "\n");
  }
  cut({ from, to }: Range) {
    return this.now.doc.slice(from, to);
  }
  around(from: number, to: number) {
    const $from = this.now.doc.resolve(from);
    const { parent, parentOffset } = this.now.doc.resolve(to);
    // Between blocks the words get a paragraph of their own.
    if (!parent.isTextblock) return { before: "", after: "" };
    return {
      before: $from.parent.textBetween(0, $from.parentOffset, "", "\n"),
      after: parent.textBetween(
        parentOffset,
        Math.min(parentOffset + 1, parent.content.size),
        "",
        "\n",
      ),
    };
  }
  landing(place: number) {
    const { doc } = this.now;
    const $at = doc.resolve(textNear(doc, place));
    if (!$at.parent.isTextblock) return $at.pos;
    const text = $at.parent.textBetween(0, $at.parent.content.size, "", "\n");
    return $at.start() + betweenWords(text, $at.parentOffset);
  }
  replacedFrom(place: number) {
    return place;
  }
  lineStart(place: number) {
    return !this.now.doc.resolve(place).parentOffset;
  }
  fileOf(place: number): string | undefined {
    return fileAt(this.now.doc, place)?.id;
  }

  change(put: Put | null, after: Parameters<DictationText["change"]>[1]) {
    const { tr, selection } = this.now;
    let behind = 0;
    if (put) {
      const { from, to, what, stays } = put;
      closeHistory(tr);
      if (stays) tr.setStoredMarks(null);
      if (what && typeof what === "string") {
        tr.insertText(what, from, to);
        behind = textNear(tr.doc, tr.mapping.map(to));
      } else {
        tr.replace(from, to, what ? (what as Slice) : Slice.empty);
        behind = tr.mapping.map(to);
      }
      if (stays && selection instanceof TextSelection) {
        const { empty, anchor, head } = selection;
        const kept = (pos: number) =>
          tr.mapping.map(pos, empty || pos !== selection.from ? -1 : 1);
        tr.setSelection(TextSelection.create(tr.doc, kept(anchor), kept(head)));
      }
    }
    const { select, state } =
      typeof after === "function"
        ? after(behind, (place) => tr.mapping.map(place))
        : after;
    if (select !== undefined) tr.setSelection(selecting(tr.doc, select));
    if (state) tr.setMeta(key, state);
    this.view.dispatch(tr);
    // What the writer types next is a step of its own.
    if (put) this.view.dispatch(closeHistory(this.now.tr).setMeta(key, {}));
  }
  toEnd() {
    const { tr, doc } = this.now;
    this.view.dispatch(tr.setSelection(Selection.atEnd(doc)));
  }
  focus() {
    this.view.focus();
  }
  readCaret() {
    readVisibleCaret(this.view);
  }

  box(place: number) {
    return this.view.coordsAtPos(place);
  }
  placeAt(left: number, top: number) {
    return this.view.posAtCoords({ left, top })?.pos;
  }
  lineHeight(place: number) {
    const { node } = this.view.domAtPos(place);
    const block = (
      node instanceof Element ? node : node.parentElement!
    ).closest("p, h1, h2, h3, h4, h5, h6, pre");
    return (block && parseFloat(getComputedStyle(block).lineHeight)) || 0;
  }

  /** The editor may already be in use: dictation can be turned on at any
   *  time. */
  install() {
    // Before the editor's own keys: unsettled words become text first.
    this.editor.registerPlugin(plugin(), (own, others) => [own, ...others]);
    return () => void this.editor.unregisterPlugin(key);
  }
  handle(own: DictationHandlers | null) {
    if (own) handlers.set(this.view, own);
    else handlers.delete(this.view);
  }
  watch(notify: () => void) {
    this.editor.on("transaction", notify);
    return () => void this.editor.off("transaction", notify);
  }
}

const texts = new WeakMap<Editor, RichText>();
/** This editor's text, the same each time. */
export function richText(editor: Editor): DictationText {
  let text = texts.get(editor);
  if (!text) texts.set(editor, (text = new RichText(editor)));
  return text;
}
