// Where dictation's panel goes, and keeping the voice in view.
import { followCaret, typewriterOn, writingScroller } from "../typewriter";
import { reducedMotion, type VoiceMark } from "./dictationMark";
import type { Box, DictationText } from "./dictationText";

/** The panel's place: on the sheet, above the line the open words begin in;
 *  or, with that line out of view, at the edge of the writing area. */
export type PanelPlace = { left: number; top: number } & (
  | { edge: null; /** The caret is under it. */ yields: boolean }
  | { edge: "top" | "bottom"; yields: false }
);

const PANEL_HEIGHT = 32;

/** The part of the writing area no bar covers. */
function visibleArea(text: DictationText) {
  const scroller = writingScroller(text.dom);
  if (!scroller) return null;
  const { top, bottom } = scroller.getBoundingClientRect();
  const bar = scroller.parentElement
    ?.querySelector(".formatbar")
    ?.getBoundingClientRect().top;
  return { scroller, top, bottom: bar ? Math.min(bottom, bar) : bottom };
}

/** The box of the voice while it listens, or of the open words' end. */
function voiceBox(text: DictationText, mark: VoiceMark | null): Box {
  // Markdown far out of view isn't drawn, nor what stands at the voice there.
  if (mark?.bars.isConnected) return mark.bars.getBoundingClientRect();
  if (mark) return text.box(text.state.point);
  return text.box(text.state.open?.to ?? text.selection.head);
}

export function voiceInView(text: DictationText, mark: VoiceMark | null) {
  const area = visibleArea(text);
  const box = voiceBox(text, mark);
  return !area || (box.bottom >= area.top + 4 && box.top <= area.bottom);
}

export function panelPlace(
  text: DictationText,
  mark: VoiceMark | null,
  panel: HTMLElement | null,
): PanelPlace | null {
  const area = visibleArea(text);
  const sheet = text.dom.closest("article")?.getBoundingClientRect();
  if (!area || !sheet) return null;
  const { open, point } = text.state;
  const drawn = mark?.words.getClientRects()[0];
  const start: Box = open
    ? text.box(open.from)
    : (drawn ?? voiceBox(text, mark));
  const line = text.lineHeight(open?.from ?? point);
  const top =
    (start.top + start.bottom) / 2 -
    (line || (start.bottom - start.top) * 1.5) / 2;
  const width = panel?.offsetWidth ?? 0;
  const height = panel?.offsetHeight || PANEL_HEIGHT;
  const column = text.dom.getBoundingClientRect();
  const left = Math.max(
    column.left - 4,
    Math.min(start.left - 4, column.right + 4 - width),
  );
  const edge =
    top - height < area.top - 1 ? "top" : top > area.bottom ? "bottom" : null;
  if (edge) {
    const main = text.dom.closest(".main")!.getBoundingClientRect();
    return {
      edge,
      yields: false,
      left: Math.round(left - main.left),
      top: Math.round(
        (edge === "top" ? area.top + 8 : area.bottom - 10 - height) - main.top,
      ),
    };
  }
  // The writer is putting something right in the line it covers.
  let yields = false;
  if (text.focused && !text.dom.closest(".with-voice")) {
    const caret = text.box(text.selection.head);
    yields =
      caret.bottom > top - height &&
      caret.top < top - 6 &&
      caret.left > left - 30 &&
      caret.left < left + width + 10;
  }
  return {
    edge: null,
    yields,
    left: Math.round(left - sheet.left),
    top: Math.round(top - sheet.top),
  };
}

/** Scrolls as the voice nears an edge, or with typewriter scrolling keeps
 *  its line in the middle. */
export function keepVoiceInView(text: DictationText, mark: VoiceMark) {
  const area = visibleArea(text);
  if (!area) return;
  if (typewriterOn())
    return followCaret(area.scroller, () =>
      mark.bars.isConnected ? mark.bars.getBoundingClientRect() : null,
    );
  const box = mark.bars.getBoundingClientRect();
  const under = box.bottom - (area.bottom - 56);
  const over = area.top + 52 - box.top;
  const by = under > 0 ? under : over > 0 ? -over : 0;
  if (by)
    area.scroller.scrollBy({
      top: by,
      behavior: reducedMotion() ? "auto" : "smooth",
    });
}
