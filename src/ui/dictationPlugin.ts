// What dictation keeps beside the text while it is on: where the voice's
// words land, and which words are open (spoken since the last accept). Kept
// in the editor's state and mapped through every change, never saved. What
// changes them on purpose is dictation.ts.
import type { Editor } from "@tiptap/core";
import {
  Plugin,
  PluginKey,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import type { Slice } from "@tiptap/pm/model";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { afterEdit, type Range } from "../core/openWords";
import { textNear } from "./scrollText";

/** The words spoken since the writer last accepted. */
export type OpenWords = Range & {
  /** What they took the place of, to bring back when declined. */
  replaced: Slice | null;
  /** A space of their own stands before them, or after. */
  lead: boolean;
  trail: boolean;
};
/** Where a recording's words go. */
export type Place = {
  /** Where the words land. */
  point: number;
  /** Selected as it began: the first words take its place. */
  replace: Range | null;
  /** The writer has accepted, and the last words are still to come: what is
   *  typed there goes behind them. */
  closing: boolean;
};
export type DictationState = Place & {
  /** While it listens: what stands in the text at the voice. */
  mark: HTMLElement | null;
  open: OpenWords | null;
  /** The recordings after this one: theirs wait until its last words are in. */
  next: Place[];
  /** Words that have just settled, darkening. */
  fresh: DecorationSet;
};
export type DictationChange = Partial<DictationState> & { settled?: Range };

const key = new PluginKey<DictationState>("dictation");
export const dictationState = (state: EditorState) => key.getState(state)!;
export const changeDictation = (tr: Transaction, change: DictationChange) =>
  tr.setMeta(key, change);

/** What dictation does with the editor's events (dictation.ts). */
export type DictationHandlers = {
  keydown(event: KeyboardEvent): void;
  changed(before: EditorState): void;
};
const handlers = new WeakMap<EditorView, DictationHandlers>();
export const handleDictation = (
  view: EditorView,
  handler: DictationHandlers | null,
) => {
  if (handler) handlers.set(view, handler);
  else handlers.delete(view);
};

/** The open words after a change of the text the voice didn't make. */
function follow(tr: Transaction, open: OpenWords, listening: boolean) {
  let words: OpenWords | null = open;
  tr.steps.forEach((step, i) => {
    const doc = tr.docs[i + 1] ?? tr.doc;
    step.getMap().forEach((from, to, start, end) => {
      if (!words) return;
      const text = doc.textBetween(start, end, "\n", "\n");
      const { words: range, outside } = afterEdit(
        words,
        {
          from,
          to,
          size: end - start,
          breaks: text.length !== end - start || /\s/.test(text),
          history: !!tr.getMeta("history$"),
        },
        listening,
      );
      // Writing on elsewhere accepts them, once the voice is off. A Scroll
      // following its files isn't writing.
      const goesOn = outside && tr.getMeta("addToHistory") !== false;
      words = range && (listening || !goesOn) ? { ...words, ...range } : null;
    });
  });
  return words;
}

/** Where the words to be replaced are after a change, unless it changed
 *  them. */
function mapReplaced(tr: Transaction, range: Range | null): Range | null {
  if (!range) return null;
  const from = tr.mapping.map(range.from, 1);
  const to = tr.mapping.map(range.to, -1);
  const before = tr.before.textBetween(range.from, range.to, "\n");
  return from < to && tr.doc.textBetween(from, to, "\n") === before
    ? { from, to }
    : null;
}

const plugin = () =>
  new Plugin<DictationState>({
    key,
    state: {
      init: () => ({
        mark: null,
        point: 0,
        replace: null,
        open: null,
        closing: false,
        next: [],
        fresh: DecorationSet.empty,
      }),
      apply(tr, old) {
        const own = tr.getMeta(key) as DictationChange | undefined;
        const { settled, ...change } = own ?? {};
        const next = { ...old };
        if (tr.docChanged) {
          next.fresh = old.fresh.map(tr.mapping, tr.doc);
          next.point = tr.mapping.map(old.point, old.closing ? -1 : 1);
          next.next = old.next.map(({ point, closing, replace }) => ({
            // The words of the recording before come first, also here.
            point: tr.mapping.map(point, closing && !settled ? -1 : 1),
            replace: mapReplaced(tr, replace),
            closing,
          }));
          if (old.open) next.open = follow(tr, old.open, !!old.mark);
        }
        // Selecting something else, or typing, keeps what was selected: for the
        // recordings that wait too, unless dictation itself did it. Once
        // accepted, only a change of those words does.
        if (tr.selectionSet || tr.docChanged) {
          next.replace = old.closing ? mapReplaced(tr, old.replace) : null;
          if (!own)
            next.next = next.next.map((place) =>
              place.closing ? place : { ...place, replace: null },
            );
        }
        Object.assign(next, change);
        if (next.mark) next.point = textNear(tr.doc, next.point);
        if (settled)
          next.fresh = next.fresh.add(tr.doc, [
            Decoration.inline(settled.from, settled.to, {
              class: "dictation-fresh",
            }),
          ]);
        return next;
      },
    },
    props: {
      decorations(state) {
        const { mark, point, replace, open, fresh } = dictationState(state);
        const shown: Decoration[] = [];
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
            Decoration.widget(point, () => mark, {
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
        return shown.length ? fresh.add(state.doc, shown) : fresh;
      },
      handleKeyDown(view, event) {
        handlers.get(view)?.keydown(event);
        return false;
      },
    },
    view: () => ({
      update: (view, before) => handlers.get(view)?.changed(before),
    }),
  });

/** Adds it to an editor that may already be in use: dictation can be turned
 *  on at any time. Returns what takes it out again. */
export function addDictation(editor: Editor) {
  // Before the editor's own keys: unsettled words become text first.
  editor.registerPlugin(plugin(), (own, others) => [own, ...others]);
  return () => void editor.unregisterPlugin(key);
}
