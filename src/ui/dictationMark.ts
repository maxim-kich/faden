// What stands in the text at the voice: the words that may still change,
// and the bars that move with the loudness. Drawn there, not written: they
// cost no undo steps and no saves until they settle (dictation.ts).

export const BARS = 4;
/** The bars on the page: at the voice and in the panel, drawn as one. */
export const voiceBars = new Set<Element>();

export const reducedMotion = () =>
  matchMedia("(prefers-reduced-motion: reduce)").matches;

let level = 0;
/** Draws the bars for this loudness: quick to rise, slow to fall. */
export function drawLoudness(loudness: number) {
  level += (loudness - level) * (loudness > level ? 0.4 : 0.1);
  drawBars(Math.min(1, level * 1.3));
}
/** Back to four dots. */
export function drawSilence() {
  level = 0;
  drawBars(0);
}
function drawBars(height: number) {
  const now = reducedMotion() ? 0 : performance.now() / 110;
  for (let i = 0; i < BARS; i++) {
    const part = 0.45 + 0.55 * Math.abs(Math.sin(now + (i + 1) * 1.7));
    for (const bars of voiceBars)
      (bars.children[i] as HTMLElement).style.height =
        `${Math.round(height * part * 100)}%`;
  }
}

const span = (className = "", ...children: Node[]) => {
  const element = document.createElement("span");
  element.className = className;
  element.append(...children);
  return element;
};
const bare = (text: string) =>
  text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export type Unsettled = {
  /** The words as they join the text, and the spaces around them. */
  lead: string;
  text: string;
  trail: string;
  /** How many of them, from the first, won't change any more. */
  settled: number;
  /** They are the first of the open words. */
  first: boolean;
  /** The characters around the voice in the text; "" at an end. */
  before: string;
  after: string;
};

export type VoiceMark = ReturnType<typeof voiceMark>;
/** The element at the voice, and how to draw into it. */
export function voiceMark() {
  const space = span();
  const words = span("dictation-words");
  const trail = span();
  const bars = span("dictation-bars voice-bars");
  for (let i = 0; i < BARS; i++) bars.append(document.createElement("i"));
  const place = span("dictation-mark", bars);
  const element = span("dictation", space, words, place, trail);
  // The words are read once they are text; the bars never are.
  element.setAttribute("aria-hidden", "true");
  voiceBars.add(bars);

  function draw(now: Unsettled) {
    const texts = now.text ? now.text.split(" ") : [];
    // The space before the open words isn't one of them.
    space.textContent = now.first && now.text ? now.lead : "";
    trail.textContent = now.text ? now.trail : "";
    texts.forEach((word, i) => {
      const text = (i ? " " : now.first ? "" : now.lead) + word;
      let shown = words.children[i] as HTMLElement | undefined;
      // A word heard anew comes in anew; a comma or a capital doesn't.
      if (!shown || bare(shown.textContent!) !== bare(text)) {
        const next = span();
        if (shown) shown.replaceWith(next);
        else words.append(next);
        shown = next;
      }
      if (shown.textContent !== text) shown.textContent = text;
      shown.className =
        i < now.settled ? "is-settled" : i >= texts.length - 2 ? "is-new" : "";
    });
    while (words.children.length > texts.length) words.lastChild!.remove();
    // In the middle of a line the text after it makes room for the bars. A
    // space beside them is part of the gap.
    element.toggleAttribute("data-amid", !!now.after);
    element.toggleAttribute(
      "data-space-before",
      !now.text && /^\s?$/.test(now.before),
    );
    element.toggleAttribute(
      "data-space-after",
      /^\s$/.test(now.after) || !!(now.text && now.trail),
    );
  }
  return {
    element,
    words,
    bars,
    draw,
    remove: () => void voiceBars.delete(bars),
  };
}
