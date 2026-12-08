// The diff of a proofread's waiting suggestions in the source view, as in
// the visual editor (proofreadMarks.ts): decorations, never text. Loaded
// only when suggestions are shown in the source view, so it brings no
// CodeMirror code of its own.
import { StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";
import { insertedElement, layout, type DiffMark } from "./proofreadMarks";

class Inserted extends WidgetType {
  constructor(
    readonly mark: DiffMark,
    readonly text: string,
  ) {
    super();
  }
  eq(other: Inserted) {
    return (
      other.mark.id === this.mark.id &&
      other.mark.state === this.mark.state &&
      other.text === this.text
    );
  }
  toDOM() {
    return insertedElement(this.mark, this.text);
  }
  ignoreEvent() {
    return false;
  }
}

const setDiff = StateEffect.define<readonly DiffMark[]>();

function build(marks: readonly DiffMark[], size: number): DecorationSet {
  const ranges = [];
  for (const m of marks) {
    if (m.to > size) continue;
    // The whole of it, to point at and to mark as current.
    if (m.to > m.from)
      ranges.push(
        Decoration.mark({
          class: `proofread-mark ${m.state}`,
          attributes: {
            "data-suggestion": m.id,
            "data-reads": m.replacement,
            "data-original": m.original,
          },
        }).range(m.from, m.to),
      );
    // Only the letters that change.
    let n = 0;
    for (const part of layout(m))
      if (part.kind === "del")
        ranges.push(
          Decoration.mark({
            class: `proofread-del${part.blank ? " space" : ""}`,
            attributes: { "data-suggestion": m.id },
          }).range(part.from, part.to),
        );
      else
        ranges.push(
          Decoration.widget({
            widget: new Inserted(m, part.text),
            side: 1 + n++,
          }).range(part.at),
        );
  }
  return Decoration.set(ranges, true);
}

const diff = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const effect of tr.effects)
      if (effect.is(setDiff)) return build(effect.value, tr.state.doc.length);
    return value.map(tr.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** Draws `marks` (Markdown offsets, which are the source's own) in the
 *  source view whose element is `dom`, in place of what it drew before. */
export function showSourceDiff(dom: HTMLElement, marks: readonly DiffMark[]) {
  const view = EditorView.findFromDOM(dom);
  if (!view) return;
  const installed = view.state.field(diff, false) !== undefined;
  if (!installed && !marks.length) return;
  view.dispatch({
    effects: [
      ...(installed ? [] : [StateEffect.appendConfig.of(diff)]),
      setDiff.of(marks),
    ],
  });
}
