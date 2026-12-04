// Typewriter mode: the line being written stays at a steady height and the
// other paragraphs fade back. Pure logic only; the editor side lives in
// writingFocus.ts and sourceFocus.ts.
import { contrast, mix, parseColor, rounded, toHex, type Rgb } from "./color";

export type FocusSettings = {
  /** Typewriter scrolling, with the other paragraphs faded back. */
  typewriter: boolean;
};

export function defaultFocusSettings(): FocusSettings {
  return { typewriter: false };
}

/** Older settings may carry a separate dimming choice; it is dropped. */
export function sanitizeFocusSettings(value: unknown): FocusSettings {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return defaultFocusSettings();
  return { typewriter: (value as Record<string, unknown>).typewriter === true };
}

/**
 * Dimmed text stays readable: at least this contrast on the page and on the
 * fills that sit behind text (code, table headers).
 */
export const DIMMED_MINIMUM = 3.2;
/** How far the dimmed text moves toward the page at most. */
const DIMMED_MAX_MIX = 0.72;

/**
 * Text faded toward the page as far as `DIMMED_MINIMUM` contrast allows on
 * every background it can sit on.
 */
export function dimmedText(
  text: string,
  backgrounds: string[],
  minimum = DIMMED_MINIMUM,
): string {
  const fg = parseColor(text);
  const bgs = backgrounds.map(parseColor).filter((c): c is Rgb => !!c);
  if (!fg || !bgs.length) return text;
  const page = bgs[0];
  const readable = (c: Rgb) => bgs.every((bg) => contrast(c, bg) >= minimum);
  if (!readable(fg)) return text;
  let best = fg;
  let low = 0;
  let high = DIMMED_MAX_MIX;
  for (let i = 0; i < 20; i++) {
    const mid = (low + high) / 2;
    const candidate = rounded(mix(fg, page, mid));
    if (readable(candidate)) {
      best = candidate;
      low = mid;
    } else high = mid;
  }
  return toHex(best);
}
