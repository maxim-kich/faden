// Small sRGB / OKLCH color helpers for theme derivation and contrast checks.
// Pure functions without imports so the unit tests can load this file alone.

export type Rgb = { r: number; g: number; b: number };
export type Oklch = { L: number; C: number; h: number };

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

/** Parses #rgb, #rrggbb or an `oklch(L C h)` string; null when unsupported. */
export function parseColor(value: unknown): Rgb | null {
  if (typeof value !== "string") return null;
  const text = value.trim().toLowerCase();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(text);
  if (short)
    return {
      r: parseInt(short[1] + short[1], 16),
      g: parseInt(short[2] + short[2], 16),
      b: parseInt(short[3] + short[3], 16),
    };
  const long = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/.exec(text);
  if (long)
    return {
      r: parseInt(long[1], 16),
      g: parseInt(long[2], 16),
      b: parseInt(long[3], 16),
    };
  const oklch =
    /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)(?:deg)?\s*(?:\/\s*[\d.]+%?\s*)?\)$/.exec(
      text,
    );
  if (oklch) {
    const L = Number(oklch[1]) / (oklch[2] ? 100 : 1);
    const C = Number(oklch[3]);
    const h = Number(oklch[4]);
    if (![L, C, h].every(Number.isFinite)) return null;
    // No sRGB color has chroma above about 0.37; clamping keeps the math finite.
    const rgb = oklchToRgb({
      L: clamp(L, 0, 1),
      C: clamp(C, 0, 0.5),
      h: h % 360,
    });
    return [rgb.r, rgb.g, rgb.b].every(Number.isFinite) ? rgb : null;
  }
  return null;
}

/** Normalizes any supported color to lowercase #rrggbb, or null. */
export function normalizeHex(value: unknown): string | null {
  const rgb = parseColor(value);
  return rgb ? toHex(rgb) : null;
}

export function toHex({ r, g, b }: Rgb): string {
  return (
    "#" +
    [r, g, b]
      .map((c) =>
        Math.round(clamp(c, 0, 255))
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}

const toLinear = (channel: number) => {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (c: number) =>
  255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

export function luminance(color: Rgb): number {
  return (
    0.2126 * toLinear(color.r) +
    0.7152 * toLinear(color.g) +
    0.0722 * toLinear(color.b)
  );
}

/** WCAG 2 contrast ratio between two colors (1–21). */
export function contrast(a: Rgb, b: Rgb): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Mixes `a` toward `b` by `amount` (0 keeps a, 1 gives b). */
export function mix(a: Rgb, b: Rgb, amount: number): Rgb {
  return {
    r: a.r + (b.r - a.r) * amount,
    g: a.g + (b.g - a.g) * amount,
    b: a.b + (b.b - a.b) * amount,
  };
}

/** At this luminance black and white text have the same contrast. */
export const DARK_LUMINANCE = 0.179;
export const isDark = (color: Rgb) => luminance(color) < DARK_LUMINANCE;

export function rgbToOklch(color: Rgb): Oklch {
  const r = toLinear(color.r);
  const g = toLinear(color.g);
  const b = toLinear(color.b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const C = Math.sqrt(A * A + B * B);
  const h = ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
  return { L, C, h };
}

function oklchToLinear({ L, C, h }: Oklch) {
  const rad = (h * Math.PI) / 180;
  const A = C * Math.cos(rad);
  const B = C * Math.sin(rad);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return {
    r: 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  };
}

const inGamut = (c: { r: number; g: number; b: number }) =>
  [c.r, c.g, c.b].every((v) => v >= -0.0005 && v <= 1.0005);

/** Converts to sRGB, lowering chroma until the color fits the gamut. */
export function oklchToRgb(color: Oklch): Rgb {
  let candidate = { ...color, L: clamp(color.L, 0, 1) };
  if (!inGamut(oklchToLinear(candidate))) {
    let low = 0;
    let high = candidate.C;
    for (let i = 0; i < 20; i++) {
      const mid = (low + high) / 2;
      if (inGamut(oklchToLinear({ ...candidate, C: mid }))) low = mid;
      else high = mid;
    }
    candidate = { ...candidate, C: low };
  }
  const linear = oklchToLinear(candidate);
  return {
    r: clamp(fromLinear(clamp(linear.r, 0, 1)), 0, 255),
    g: clamp(fromLinear(clamp(linear.g, 0, 1)), 0, 255),
    b: clamp(fromLinear(clamp(linear.b, 0, 1)), 0, 255),
  };
}

/** Rounds through hex so later contrast checks see the stored color. */
export const rounded = (color: Rgb): Rgb => parseColor(toHex(color))!;

/**
 * Moves the lightness of `color` away from `background` until it reaches
 * `minimum` contrast, keeping hue and as much chroma as fits. Falls back to
 * black or white when no lightness reaches the target.
 */
export function readableTone(
  color: Oklch,
  background: Rgb,
  minimum: number,
): Rgb {
  const start = rounded(oklchToRgb(color));
  if (contrast(start, background) >= minimum) return start;
  const lighter = isDark(background);
  const end = lighter ? 1 : 0;
  const at = (L: number) => rounded(oklchToRgb({ ...color, L }));
  if (contrast(at(end), background) < minimum)
    return bestForeground(background);
  let low = color.L;
  let high = end;
  for (let i = 0; i < 24; i++) {
    const mid = (low + high) / 2;
    if (contrast(at(mid), background) >= minimum) high = mid;
    else low = mid;
  }
  return at(high);
}

/** Mixes `foreground` toward `background` as far as `minimum` contrast allows. */
export function softenedText(
  foreground: Rgb,
  background: Rgb,
  minimum: number,
  maxAmount = 0.6,
): Rgb {
  let best = foreground;
  let low = 0;
  let high = maxAmount;
  for (let i = 0; i < 20; i++) {
    const mid = (low + high) / 2;
    const candidate = rounded(mix(foreground, background, mid));
    if (contrast(candidate, background) >= minimum) {
      best = candidate;
      low = mid;
    } else high = mid;
  }
  return best;
}

const NEAR_WHITE: Rgb = { r: 255, g: 255, b: 255 };
const NEAR_BLACK: Rgb = { r: 23, g: 23, b: 23 };

/** White or near-black, whichever reads better on `background`. */
export function bestForeground(background: Rgb): Rgb {
  const white = contrast(NEAR_WHITE, background);
  const black = contrast(NEAR_BLACK, background);
  if (Math.max(white, black) >= 4.5)
    return white >= black ? NEAR_WHITE : NEAR_BLACK;
  return contrast(NEAR_WHITE, background) >=
    contrast({ r: 0, g: 0, b: 0 }, background)
    ? NEAR_WHITE
    : { r: 0, g: 0, b: 0 };
}

/** The alpha of an `oklch(L C h / a)` color, or 1 for opaque colors. */
export function colorAlpha(value: unknown): number {
  if (typeof value !== "string") return 1;
  const match = /\/\s*([\d.]+)(%?)\s*\)\s*$/.exec(value.trim());
  if (!match) return 1;
  const alpha = Number(match[1]) / (match[2] ? 100 : 1);
  return Number.isFinite(alpha) ? Math.min(1, Math.max(0, alpha)) : 1;
}
