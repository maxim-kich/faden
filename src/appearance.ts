// Appearance settings: themes, palette derivation, fonts and validation.
// Pure logic only. The DOM side lives in applyAppearance.ts.
import {
  colorAlpha,
  bestForeground,
  contrast,
  isDark,
  mix,
  normalizeHex,
  oklchToRgb,
  parseColor,
  readableTone,
  rgbToOklch,
  rounded,
  softenedText,
  toHex,
  type Oklch,
  type Rgb,
} from "./color";

export const COLOR_ROLES = [
  "canvas",
  "text",
  "textMuted",
  "surface",
  "surfaceRaised",
  "border",
  "input",
  "focus",
  "accent",
  "accentForeground",
  "accentSurface",
  "link",
  "sidebar",
  "sidebarForeground",
  "sidebarRowHover",
  "sidebarRowSelected",
  "codeBackground",
  "selection",
  "searchMatchBackground",
  "searchMatchForeground",
  "error",
  "errorSurface",
] as const;
export type ColorRole = (typeof COLOR_ROLES)[number];
export type Palette = Record<ColorRole, string>;
export type ColorOverrides = Partial<Palette>;

export const ROLE_LABELS: Record<ColorRole, string> = {
  canvas: "Page background",
  text: "Text",
  textMuted: "Secondary text",
  surface: "Menus and dialogs",
  surfaceRaised: "Subtle fill",
  border: "Lines",
  input: "Field borders",
  focus: "Focus ring",
  accent: "Accent",
  accentForeground: "Text on accent",
  accentSurface: "Hover fill",
  link: "Links",
  sidebar: "File list",
  sidebarForeground: "File list text",
  sidebarRowHover: "File list hover",
  sidebarRowSelected: "Selected file",
  codeBackground: "Code background",
  selection: "Text selection",
  searchMatchBackground: "Search highlight",
  searchMatchForeground: "Search highlight text",
  error: "Errors",
  errorSurface: "Error background",
};

export type Scheme = "light" | "dark";
export type AppearanceMode = Scheme | "system";
export type ThemeVariant = {
  canvas: string;
  accent: string;
  colors?: ColorOverrides;
};
export type ThemeDefinition = {
  id: string;
  label: string;
  light: ThemeVariant;
  dark: ThemeVariant;
};

export const BUILT_IN_THEMES: ThemeDefinition[] = [
  {
    // The id from before the rename to Faden, kept on purpose: saved appearance
    // settings name it. Never rename it; tests/kept-names.test.js pins it.
    id: "margin",
    label: "Faden",
    light: {
      canvas: "#fcfbf8",
      accent: "#42694a",
      // Keeps Faden's original hand-picked colors.
      colors: {
        text: "#292c28",
        surface: "#fffefb",
        surfaceRaised: "#f1f1eb",
        border: "#e7e6e0",
        focus: "#6f8973",
        accentSurface: "#ebeee5",
        link: "#42694a",
        sidebar: "#f3f3ee",
        sidebarForeground: "#292c28",
        sidebarRowHover: "#ebede5",
        sidebarRowSelected: "#e3e8dc",
        codeBackground: "#f0f1e9",
        searchMatchBackground: "#dce5ce",
        searchMatchForeground: "#292c28",
        error: "#b44236",
        errorSurface: "#f8eee7",
      },
    },
    dark: { canvas: "#1b1d1a", accent: "#8fbf98" },
  },
  {
    id: "paper",
    label: "Paper",
    light: { canvas: "#f6f0e4", accent: "#8a5a2b" },
    dark: { canvas: "#24201a", accent: "#d9a36a" },
  },
  {
    id: "ocean",
    label: "Ocean",
    light: { canvas: "#f5f7f8", accent: "#2672af" },
    dark: { canvas: "#17212b", accent: "#70b9ee" },
  },
  {
    id: "ember",
    label: "Ember",
    light: { canvas: "#f9f7f5", accent: "#ae552a" },
    dark: { canvas: "#291e1a", accent: "#f09a64" },
  },
  {
    id: "iris",
    label: "Iris",
    light: { canvas: "#f8f7f9", accent: "#7253b9" },
    dark: { canvas: "#1d1929", accent: "#9d7df2" },
  },
  {
    id: "graphite",
    label: "Graphite",
    light: { canvas: "#fcfcfc", accent: "#1b4ed8" },
    dark: { canvas: "#161616", accent: "#7aa2ff" },
  },
];
export const DEFAULT_THEME_ID = "margin";
export const CUSTOM_THEME_ID = "custom";

/**
 * The new look's colors: warm stone greys, a black accent (near-white in
 * dark), lines and the file list from the redesign. While the "stone" flag
 * is on it takes the Faden theme's place, under the Faden theme's id, so a
 * writer on the default theme gets it; see adoptStoneLook. It keeps the
 * Faden name too: it is Faden's own theme, only in the new look.
 */
export const STONE_THEME: ThemeDefinition = {
  id: DEFAULT_THEME_ID,
  label: "Faden",
  light: {
    canvas: "#ebe9e4",
    accent: "#1f1e1b",
    colors: {
      text: "#1f1e1b",
      textMuted: "#57534b",
      surface: "#f6f4f0",
      border: "#d3cfc6",
      sidebar: "#e3e0da",
      sidebarForeground: "#1f1e1b",
      sidebarRowSelected: "#fffefb",
      // Hover fills, field borders and code are set too: derived, they lean
      // olive. These are the mock-up's warm tint over their surface.
      sidebarRowHover: "#d8d4cd",
      accentSurface: "#e6e3de",
      input: "#88857e",
      codeBackground: "#e6e3dd",
    },
  },
  dark: {
    canvas: "#191816",
    accent: "#eceae5",
    colors: {
      text: "#eceae5",
      textMuted: "#bcb8ae",
      surface: "#2b2a26",
      accentSurface: "#3a3732",
      sidebarRowHover: "#2a2926",
      selection: "#64605a",
      border: "#36342f",
      sidebar: "#1e1d1a",
      sidebarForeground: "#eceae5",
      sidebarRowSelected: "#272622",
    },
  },
};

/**
 * Turns on the new look's theme, once at start while the "stone" flag is on:
 * Stone replaces the Faden theme, first in the list and the default. The
 * other themes stay. Without the flag, the same saved id is Faden again.
 */
export function adoptStoneLook() {
  BUILT_IN_THEMES[0] = STONE_THEME;
}

// Canvases between these lightness limits can't carry text at 7:1, so a
// custom canvas is nudged out of the middle band.
const LIGHT_CANVAS_MIN_L = 0.86;
const DARK_CANVAS_MAX_L = 0.36;

export type DerivedPalette = { palette: Palette; canvasAdjusted: boolean };

/** How far a menu highlight must stand out from the menu. */
const HIGHLIGHT_VISIBLE = 1.15;
/** How far a selection must stand out from the page to be seen. */
const SELECTION_VISIBLE = 1.25;

/** Adjusts `color` until it reaches `minimum` contrast on every background. */
function readableOnAll(color: Oklch, backgrounds: Rgb[], minimum: number): Rgb {
  let result = rounded(oklchToRgb(color));
  for (let pass = 0; pass < 3; pass++)
    for (const background of backgrounds)
      if (contrast(result, background) < minimum)
        result = readableTone(rgbToOklch(result), background, minimum);
  return result;
}

/** Derives a full, readable palette from a canvas and an accent color. */
export function derivePalette(
  canvasValue: string,
  accentValue: string,
): DerivedPalette {
  const parsedCanvas = parseColor(canvasValue) ?? { r: 252, g: 251, b: 248 };
  const accentRgb = rounded(
    parseColor(accentValue) ?? { r: 66, g: 105, b: 74 },
  );
  const original = rgbToOklch(parsedCanvas);
  const dark = isDark(parsedCanvas);
  const L = dark
    ? Math.min(original.L, DARK_CANVAS_MAX_L)
    : Math.max(original.L, LIGHT_CANVAS_MIN_L);
  const canvasAdjusted = Math.abs(L - original.L) > 0.001;
  const canvasRgb = canvasAdjusted
    ? rounded(oklchToRgb({ ...original, L }))
    : rounded(parsedCanvas);
  const canvas = rgbToOklch(canvasRgb);
  const accent = rgbToOklch(accentRgb);
  const hue = accent.C < 0.02 ? canvas.h : accent.h;
  const tint = Math.min(0.03, Math.max(0.004, accent.C * 0.12, canvas.C));
  const step = dark ? 1 : -1;
  const tone = (delta: number, chroma = tint): Rgb =>
    rounded(
      oklchToRgb({
        L: Math.min(0.995, Math.max(0.04, canvas.L + step * delta)),
        C: chroma,
        h: hue,
      }),
    );

  const textBase: Oklch = {
    L: dark ? 0.93 : 0.24,
    C: Math.min(0.025, accent.C * 0.2),
    h: hue,
  };
  const text = readableTone(textBase, canvasRgb, 7);
  const surface = dark ? tone(0.05) : tone(-0.02, tint * 0.5);
  const surfaceRaised = tone(dark ? 0.03 : 0.035);
  const sidebar = tone(0.025, tint * 1.3);
  // The hover and keyboard highlight in menus must show against the menu.
  let accentSurface = tone(dark ? 0.07 : 0.05, Math.min(0.05, accent.C * 0.35));
  for (
    let step = dark ? 0.09 : 0.07;
    contrast(accentSurface, surface) < HIGHLIGHT_VISIBLE && step < 0.3;
    step += 0.02
  )
    accentSurface = tone(step, Math.min(0.05, accent.C * 0.35));
  const codeBackground = tone(0.04, tint * 0.8);
  const searchMatch = tone(dark ? 0.2 : 0.14, Math.min(0.1, accent.C * 0.7));
  const errorBase: Rgb = dark
    ? { r: 242, g: 128, b: 112 }
    : { r: 180, g: 66, b: 54 };
  const errorSurface = rounded(mix(canvasRgb, errorBase, dark ? 0.14 : 0.08));
  // Readable on the error banner, which is close to the canvas too.
  // Errors show on the banner, on the page and as delete actions in menus.
  const error = readableOnAll(
    rgbToOklch(errorBase),
    [errorSurface, surface, canvasRgb],
    4.6,
  );
  const sidebarRowHover = tone(dark ? 0.065 : 0.055, tint * 1.6);
  const sidebarRowSelected = tone(
    dark ? 0.1 : 0.085,
    Math.min(0.06, accent.C * 0.4),
  );
  // Secondary text appears on every quiet surface, so it is tuned against
  // the one where it reads worst.
  const quietSurfaces = [
    canvasRgb,
    surface,
    surfaceRaised,
    sidebar,
    accentSurface,
    sidebarRowHover,
    sidebarRowSelected,
    codeBackground,
  ];
  const worst = quietSurfaces.reduce((a, b) =>
    contrast(text, b) < contrast(text, a) ? b : a,
  );
  // Selected text keeps its color, so the highlight stays light enough.
  let selection = rounded(mix(canvasRgb, accentRgb, dark ? 0.35 : 0.22));
  for (
    let amount = dark ? 0.35 : 0.22;
    amount > 0 && contrast(text, selection) < 4.8;
    amount -= 0.02
  )
    selection = rounded(mix(canvasRgb, accentRgb, Math.max(0, amount - 0.02)));
  // An accent close to the canvas would hide the selection; use a tint then.
  // Selections show on the page and on table headers.
  const standsOut = (c: Rgb) =>
    contrast(c, canvasRgb) >= SELECTION_VISIBLE &&
    contrast(c, surfaceRaised) >= SELECTION_VISIBLE;
  if (!standsOut(selection))
    for (let step = dark ? 0.34 : 0.16; step > 0.04; step -= 0.02) {
      const candidate = tone(step, Math.min(0.06, accent.C * 0.4));
      if (contrast(text, candidate) >= 4.8 && standsOut(candidate)) {
        selection = candidate;
        break;
      }
    }
  const palette: Palette = {
    canvas: toHex(canvasRgb),
    text: toHex(text),
    textMuted: toHex(softenedText(text, worst, 4.8)),
    surface: toHex(surface),
    surfaceRaised: toHex(surfaceRaised),
    border: toHex(tone(dark ? 0.11 : 0.08, Math.min(0.03, accent.C * 0.2))),
    // Field borders are the only outline of a text field: 3:1 (WCAG 1.4.11).
    input: toHex(
      readableTone(
        rgbToOklch(tone(dark ? 0.2 : 0.16, Math.min(0.04, accent.C * 0.25))),
        canvasRgb,
        3,
      ),
    ),
    // The focus color also marks checked switches, sliders and selected
    // tiles, on the page and in the file list.
    focus: toHex(
      readableOnAll(
        accent,
        [
          canvasRgb,
          surface,
          surfaceRaised,
          sidebar,
          sidebarRowHover,
          sidebarRowSelected,
        ],
        3.1,
      ),
    ),
    accent: toHex(accentRgb),
    accentForeground: toHex(bestForeground(accentRgb)),
    accentSurface: toHex(accentSurface),
    // Links sit on the page and on table headers.
    link: toHex(
      readableOnAll(accent, [surfaceRaised, canvasRgb, codeBackground], 4.6),
    ),
    sidebar: toHex(sidebar),
    sidebarForeground: toHex(readableTone(textBase, sidebar, 7)),
    sidebarRowHover: toHex(sidebarRowHover),
    sidebarRowSelected: toHex(sidebarRowSelected),
    codeBackground: toHex(codeBackground),
    selection: toHex(selection),
    searchMatchBackground: toHex(searchMatch),
    searchMatchForeground: toHex(readableTone(textBase, searchMatch, 7)),
    error: toHex(error),
    errorSurface: toHex(errorSurface),
  };
  return { palette, canvasAdjusted };
}

export function variantPalette(variant: ThemeVariant): Palette {
  return {
    ...derivePalette(variant.canvas, variant.accent).palette,
    ...variant.colors,
  };
}

export function themeById(
  id: string,
  custom: ThemeDefinition,
): ThemeDefinition {
  if (id === CUSTOM_THEME_ID) return custom;
  return BUILT_IN_THEMES.find((t) => t.id === id) ?? BUILT_IN_THEMES[0];
}

export function schemeFor(mode: AppearanceMode, systemDark: boolean): Scheme {
  return mode === "system" ? (systemDark ? "dark" : "light") : mode;
}

export function activePalette(
  settings: AppearanceSettings,
  scheme: Scheme,
): Palette {
  return variantPalette(themeById(settings.theme, settings.custom)[scheme]);
}

/**
 * A button's hover fill moves away from its label color, so hovering never
 * lowers the label's contrast.
 */
export function hoverFill(fill: string, label: string): string {
  const background = parseColor(fill);
  const text = parseColor(label);
  if (!background || !text) return fill;
  const options = [
    rounded(mix(background, { r: 255, g: 255, b: 255 }, 0.12)),
    rounded(mix(background, { r: 0, g: 0, b: 0 }, 0.12)),
  ];
  const best = options.reduce((a, b) =>
    contrast(text, b) > contrast(text, a) ? b : a,
  );
  // When neither direction helps (a mid-gray label), hover keeps the fill.
  return contrast(text, best) >= contrast(text, background)
    ? toHex(best)
    : fill;
}

/**
 * The accent where it must stand out 3:1 by itself, as a switch that is on
 * or the underline of added text: the accent when it does, against the page
 * and the menus; otherwise the focus color, which Settings checks for that.
 */
export function accentVisible(p: Palette): string {
  const accent = parseColor(p.accent);
  const visible =
    !!accent &&
    [p.canvas, p.surface, p.surfaceRaised].every((value) => {
      const bg = parseColor(value);
      return !!bg && contrast(accent, bg) >= 3;
    });
  return visible ? p.accent : p.focus;
}

/**
 * The sheet the writing lies on in the new look: a touch whiter than the
 * page, or lighter in dark mode. It stays as close to the page as text,
 * secondary text and links need to keep the contrast Settings checks on it.
 */
export function sheetColor(p: Palette): string {
  const canvas = parseColor(p.canvas);
  if (!canvas) return p.canvas;
  const dark = isDark(canvas);
  // In light mode a near-white in the page's own hue, never warmer than
  // Stone's: cream on a cool page looks like a stain, and on a neutral page
  // the sheet stays neutral.
  const page = rgbToOklch(canvas);
  const toward = dark
    ? { r: 255, g: 255, b: 255 }
    : oklchToRgb({
        L: SHEET_WHITE.L,
        C: Math.min(SHEET_WHITE.C, page.C),
        h: page.h,
      });
  const readers = [p.text, p.textMuted, p.link]
    .map(parseColor)
    .filter((c): c is Rgb => !!c);
  for (let amount = dark ? 0.06 : 0.95; amount > 0; amount -= 0.01) {
    const sheet = rounded(mix(canvas, toward, amount));
    if (readers.every((c) => contrast(c, sheet) >= 4.5)) return toHex(sheet);
  }
  return p.canvas;
}

/** How strongly the new look paints the open thread's passage: the share
 *  of --comment-ink over the sheet (margin.css: 28% times 1.6). */
export const COMMENT_MARK_ACTIVE = 0.448;
const COMMENT_AMBER = { r: 227, g: 162, b: 59 };

/**
 * The new look's marker for commented passages (--comment-ink): a warm
 * amber, a little toward the theme's text, so it never reads as the
 * selection. Where the open thread's passage would leave its words under
 * 4.5:1 (a dark sheet, whose light text a light marker washes out), the
 * marker is taken toward the sheet until they read.
 */
export function commentInk(p: Palette): string {
  const text = parseColor(p.text);
  const sheet = parseColor(sheetColor(p));
  if (!text || !sheet) return toHex(COMMENT_AMBER);
  const ink = mix(COMMENT_AMBER, text, 0.18);
  for (let toward = 0; toward < 1; toward += 0.02) {
    const marker = warm(rounded(mix(ink, sheet, toward)));
    const painted = mix(sheet, marker, COMMENT_MARK_ACTIVE);
    if (contrast(text, painted) >= 4.6) return toHex(marker);
  }
  return toHex(sheet);
}

/** A colour taken toward a green sheet can lean green itself: its hue is
 *  brought back to the warm side of green (oklch 100 to 175 never). */
function warm(color: Rgb): Rgb {
  const c = rgbToOklch(color);
  if (c.C < 0.004 || c.h < 100 || c.h > 175) return color;
  for (let h = 98; h > 60; h -= 2) {
    const steered = rounded(oklchToRgb({ ...c, h }));
    const back = rgbToOklch(steered);
    if (back.C < 0.004 || back.h < 100 || back.h > 175) return steered;
  }
  return rounded(oklchToRgb({ ...c, C: 0 }));
}

/** The sheet's white in Stone: a touch warm. */
const SHEET_WHITE = rgbToOklch({ r: 255, g: 254, b: 251 });
/** Stone's shadow color, a dark warm brown. */
const STONE_SHADOW = rgbToOklch({ r: 40, g: 32, b: 18 });

/**
 * The color the new look's shadows are made of in light mode (dark mode's
 * are black): Stone's warm brown, turned to the page's hue, and as grey as
 * the page is. A cool page gets cool shadows, a neutral one neutral; warm
 * hues lean no further toward yellow than Stone's own, and green hues go
 * grey.
 */
export function shadowTint(p: Palette): string {
  const page = rgbToOklch(parseColor(p.canvas) ?? { r: 235, g: 233, b: 228 });
  const green = page.h >= 100 && page.h <= 175;
  const yellower = page.h > STONE_SHADOW.h && page.h < 100;
  const h = yellower ? STONE_SHADOW.h : page.h;
  const C = green ? 0 : Math.min(STONE_SHADOW.C, page.C * 4);
  return toHex(rounded(oklchToRgb({ L: STONE_SHADOW.L, C, h })));
}

/** The CSS custom properties a palette sets, shared by shadcn and the app. */
export function paletteVariables(p: Palette): Record<string, string> {
  const on = accentVisible(p);
  return {
    "--accent-visible": on,
    "--accent-visible-foreground": toHex(
      bestForeground(parseColor(on) ?? { r: 66, g: 105, b: 74 }),
    ),
    "--primary-hover": hoverFill(p.accent, p.accentForeground),
    "--destructive-hover": hoverFill(
      p.error,
      toHex(bestForeground(parseColor(p.error) ?? { r: 180, g: 66, b: 54 })),
    ),
    "--background": p.canvas,
    "--foreground": p.text,
    "--card": p.canvas,
    "--card-foreground": p.text,
    "--popover": p.surface,
    "--popover-foreground": p.text,
    "--primary": p.accent,
    "--primary-foreground": p.accentForeground,
    "--secondary": p.surfaceRaised,
    "--secondary-foreground": p.text,
    "--muted": p.surfaceRaised,
    "--muted-foreground": p.textMuted,
    "--accent": p.accentSurface,
    "--accent-foreground": p.text,
    "--destructive": p.error,
    "--destructive-foreground": toHex(
      bestForeground(parseColor(p.error) ?? { r: 180, g: 66, b: 54 }),
    ),
    "--border": p.border,
    "--input": p.input,
    "--ring": p.focus,
    "--link": p.link,
    "--sidebar": p.sidebar,
    "--sidebar-foreground": p.sidebarForeground,
    "--sidebar-row-hover": p.sidebarRowHover,
    "--sidebar-row-selected": p.sidebarRowSelected,
    "--code-background": p.codeBackground,
    "--selection": p.selection,
    "--search-match": p.searchMatchBackground,
    "--search-match-foreground": p.searchMatchForeground,
    "--error-surface": p.errorSurface,
  };
}

export type ContrastCheck = {
  label: string;
  foreground: ColorRole;
  background: ColorRole;
  ratio: number;
  minimum: number;
  pass: boolean;
};
const CONTRAST_PAIRS: [string, ColorRole, ColorRole, number][] = [
  ["Text", "text", "canvas", 4.5],
  ["Secondary text", "textMuted", "canvas", 4.5],
  ["Secondary text on fills", "textMuted", "surfaceRaised", 4.5],
  ["Secondary text in menus", "textMuted", "surface", 4.5],
  ["Menu highlight stands out", "accentSurface", "surface", HIGHLIGHT_VISIBLE],
  ["Secondary text on hover", "textMuted", "accentSurface", 4.5],
  ["Secondary text in file list", "textMuted", "sidebar", 4.5],
  ["Secondary text on file hover", "textMuted", "sidebarRowHover", 4.5],
  ["Secondary text on selected file", "textMuted", "sidebarRowSelected", 4.5],
  ["Links", "link", "canvas", 4.5],
  ["Links in table headers", "link", "surfaceRaised", 4.5],
  ["Links on code", "link", "codeBackground", 4.5],
  ["Buttons", "accentForeground", "accent", 4.5],
  ["Menus", "text", "surface", 4.5],
  ["Hover", "text", "accentSurface", 4.5],
  ["File list", "sidebarForeground", "sidebar", 4.5],
  ["Selected file", "sidebarForeground", "sidebarRowSelected", 4.5],
  ["Code", "text", "codeBackground", 4.5],
  ["Secondary text on code", "textMuted", "codeBackground", 4.5],
  ["Selection", "text", "selection", 4.5],
  ["Selection stands out", "selection", "canvas", SELECTION_VISIBLE],
  [
    "Selection on table headers",
    "selection",
    "surfaceRaised",
    SELECTION_VISIBLE,
  ],
  ["Search highlight", "searchMatchForeground", "searchMatchBackground", 4.5],
  ["Errors", "error", "canvas", 4.5],
  ["Delete actions in menus", "error", "surface", 4.5],
  // Also highlighted delete actions in menus.
  ["Error messages", "error", "errorSurface", 4.5],
  ["Focus ring", "focus", "canvas", 3],
  ["Field borders", "input", "canvas", 3],
  ["Focus ring in the file list", "focus", "sidebarRowSelected", 3],
  ["Focus ring in menus and toolbars", "focus", "surface", 3],
];

/** WCAG contrast for the pairs the app actually draws. */
export function contrastReport(p: Palette): ContrastCheck[] {
  const checks = CONTRAST_PAIRS.map(
    ([label, foreground, background, minimum]) => {
      const fg = parseColor(p[foreground]);
      const bg = parseColor(p[background]);
      const ratio = fg && bg ? contrast(fg, bg) : 1;
      return {
        label,
        foreground,
        background,
        ratio,
        minimum,
        pass: ratio >= minimum,
      };
    },
  );
  // What a primary button's label reads against on hover.
  const label = parseColor(p.accentForeground);
  const hover = parseColor(hoverFill(p.accent, p.accentForeground));
  if (label && hover) {
    const ratio = contrast(label, hover);
    checks.push({
      label: "Buttons on hover",
      foreground: "accentForeground",
      background: "accent",
      ratio,
      minimum: 4.5,
      pass: ratio >= 4.5,
    });
  }
  return checks;
}

// Fonts

export type FontPreset = "serif" | "sans" | "mono" | "custom";
export type FontChoice = { preset: FontPreset; custom: string };
export const FONT_STACKS: Record<Exclude<FontPreset, "custom">, string> = {
  serif: 'Literata, Georgia, "Iowan Old Style", "Times New Roman", serif',
  sans: 'Inter, ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
};
const GENERIC_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
]);
const FONT_FAMILY_MAX = 120;

/** Keeps a typed font family list to names that are safe inside CSS. */
export function sanitizeFontFamily(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/[^\p{L}\p{N} ,._'"-]/gu, "").slice(0, FONT_FAMILY_MAX);
}

/** A CSS font-family value: the typed families, then the fallback stack. */
export function fontStack(
  choice: FontChoice,
  fallback: Exclude<FontPreset, "custom">,
): string {
  if (choice.preset !== "custom") return FONT_STACKS[choice.preset];
  const families = sanitizeFontFamily(choice.custom)
    .split(",")
    .map((name) =>
      name
        .trim()
        .replace(/^["']+|["']+$/g, "")
        .replace(/["']/g, ""),
    )
    .filter(Boolean)
    .map((name) =>
      GENERIC_FAMILIES.has(name.toLowerCase())
        ? name.toLowerCase()
        : `"${name}"`,
    );
  return [...families, FONT_STACKS[fallback]].join(", ");
}

// Settings

export type AppearanceSettings = {
  mode: AppearanceMode;
  theme: string;
  custom: ThemeDefinition;
  css: string;
  /** Custom CSS from a restored backup stays off until the writer agrees. */
  cssEnabled: boolean;
  writingFont: FontChoice;
  interfaceFont: FontChoice;
  sourceFont: FontChoice;
  lineHeight: number;
  lineWidth: number;
};

export const FONT_SIZE = { min: 16, max: 28, step: 1, default: 20 };
export const LINE_HEIGHT = { min: 1.4, max: 2.2, step: 0.05, default: 1.85 };
export const LINE_WIDTH = { min: 480, max: 1000, step: 20, default: 660 };
export const CSS_MAX_LENGTH = 20000;

/**
 * Starts a custom theme from another theme's canvas and accent. A built-in
 * theme's hand-picked colors stay with it, so the copy follows its base and
 * starts with no fine-tuning.
 */
export function customThemeFrom(
  theme: ThemeDefinition,
  label = "Custom",
): ThemeDefinition {
  const copy = (v: ThemeVariant): ThemeVariant => ({
    canvas: v.canvas,
    accent: v.accent,
    colors: {},
  });
  return {
    id: CUSTOM_THEME_ID,
    label,
    light: copy(theme.light),
    dark: copy(theme.dark),
  };
}

/**
 * What saved appearance settings without a usable mode mean. New writers
 * start in light, but writing saved before there was a choice followed the
 * system, and still does.
 */
const UNSAVED_MODE: AppearanceMode = "system";

/** How Faden looks for a new writer, and after a reset. */
export function defaultAppearance(): AppearanceSettings {
  return {
    mode: "light",
    theme: DEFAULT_THEME_ID,
    custom: customThemeFrom(BUILT_IN_THEMES[0]),
    css: "",
    cssEnabled: true,
    writingFont: { preset: "serif", custom: "" },
    interfaceFont: { preset: "sans", custom: "" },
    sourceFont: { preset: "mono", custom: "" },
    lineHeight: LINE_HEIGHT.default,
    lineWidth: LINE_WIDTH.default,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

const ROLE_SET: ReadonlySet<string> = new Set(COLOR_ROLES);
/**
 * Valid role colors as hex. A translucent color (T3 Code exports some, like
 * `oklch(1 0 0 / 0.08)`) is blended over the canvas, since Faden draws
 * roles as solid colors.
 */
function sanitizeOverrides(value: unknown, canvas?: string): ColorOverrides {
  const overrides: ColorOverrides = {};
  if (!isRecord(value)) return overrides;
  const base = parseColor(canvas);
  for (const [role, color] of Object.entries(value)) {
    const alpha = colorAlpha(color);
    const solid = parseColor(color);
    const hex =
      alpha < 1 && solid && base
        ? toHex(rounded(mix(base, solid, alpha)))
        : normalizeHex(color);
    if (ROLE_SET.has(role) && hex) overrides[role as ColorRole] = hex;
  }
  return overrides;
}

function sanitizeVariant(value: unknown, fallback: ThemeVariant): ThemeVariant {
  if (!isRecord(value)) return { ...fallback, colors: { ...fallback.colors } };
  const canvas = normalizeHex(value.canvas) ?? fallback.canvas;
  const colors = sanitizeOverrides(value.colors, canvas);
  return {
    canvas,
    accent: normalizeHex(value.accent) ?? fallback.accent,
    colors,
  };
}

function sanitizeLabel(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const label = value.replace(/\s+/g, " ").trim().slice(0, 40);
  return label || fallback;
}

function sanitizeFont(value: unknown, fallback: FontChoice): FontChoice {
  if (!isRecord(value)) return { ...fallback };
  const preset =
    typeof value.preset === "string" &&
    ["serif", "sans", "mono", "custom"].includes(value.preset)
      ? (value.preset as FontPreset)
      : fallback.preset;
  const custom = sanitizeFontFamily(value.custom);
  return {
    preset: preset === "custom" && !custom.trim() ? fallback.preset : preset,
    custom,
  };
}

function sanitizeNumber(
  value: unknown,
  range: { min: number; max: number; default: number },
) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(range.max, Math.max(range.min, value))
    : range.default;
}

/**
 * Reads stored or imported appearance settings. Anything missing or invalid
 * falls back to its default (the mode to UNSAVED_MODE), so older workspaces
 * and backups keep loading and looking as they did.
 */
export function sanitizeAppearance(value: unknown): AppearanceSettings {
  const defaults = { ...defaultAppearance(), mode: UNSAVED_MODE };
  if (!isRecord(value)) return defaults;
  const custom = isRecord(value.custom)
    ? {
        id: CUSTOM_THEME_ID,
        label: sanitizeLabel(value.custom.label, "Custom"),
        light: sanitizeVariant(value.custom.light, defaults.custom.light),
        dark: sanitizeVariant(value.custom.dark, defaults.custom.dark),
      }
    : defaults.custom;
  const theme =
    value.theme === CUSTOM_THEME_ID ||
    BUILT_IN_THEMES.some((t) => t.id === value.theme)
      ? (value.theme as string)
      : defaults.theme;
  return {
    mode:
      typeof value.mode === "string" &&
      ["system", "light", "dark"].includes(value.mode)
        ? (value.mode as AppearanceMode)
        : defaults.mode,
    theme,
    custom,
    css:
      typeof value.css === "string" ? value.css.slice(0, CSS_MAX_LENGTH) : "",
    cssEnabled: value.cssEnabled !== false,
    writingFont: sanitizeFont(value.writingFont, defaults.writingFont),
    interfaceFont: sanitizeFont(value.interfaceFont, defaults.interfaceFont),
    sourceFont: sanitizeFont(value.sourceFont, defaults.sourceFont),
    lineHeight:
      Math.round(sanitizeNumber(value.lineHeight, LINE_HEIGHT) * 100) / 100,
    lineWidth: Math.round(sanitizeNumber(value.lineWidth, LINE_WIDTH)),
  };
}

/** Older workspaces stored only 18–24 in steps of two. */
export function sanitizeFontSize(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= FONT_SIZE.min &&
    value <= FONT_SIZE.max
    ? value
    : null;
}

// Theme files

export const THEME_FILE_VERSION = 1;
export type ThemeFile = {
  version: typeof THEME_FILE_VERSION;
  name: string;
  light: ThemeVariant;
  dark: ThemeVariant;
  css?: string;
};

export function exportTheme(theme: ThemeDefinition, css = ""): string {
  const variant = (v: ThemeVariant): ThemeVariant => ({
    canvas: v.canvas,
    accent: v.accent,
    ...(v.colors && Object.keys(v.colors).length
      ? { colors: { ...v.colors } }
      : {}),
  });
  const file: ThemeFile = {
    version: THEME_FILE_VERSION,
    name: theme.label,
    light: variant(theme.light),
    dark: variant(theme.dark),
    ...(css.trim() ? { css } : {}),
  };
  return JSON.stringify(file, null, 2);
}

export type ImportedTheme = { theme: ThemeDefinition; css: string };

/**
 * Reads a Faden theme file, or a T3 Code style theme (`canvas`, `accent`,
 * `colors` and `variants.light` / `variants.dark`). Colors may be hex or
 * oklch(); unknown roles are ignored.
 */
export function parseThemeFile(text: string): ImportedTheme {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("This file isn't valid JSON.");
  }
  if (!isRecord(data)) throw new Error("This file doesn't contain a theme.");
  const fallback = BUILT_IN_THEMES[0];
  const name = sanitizeLabel(data.name ?? data.label, "Imported theme");
  const css =
    typeof data.css === "string" ? data.css.slice(0, CSS_MAX_LENGTH) : "";
  if (isRecord(data.light) || isRecord(data.dark)) {
    if (
      !normalizeHex(isRecord(data.light) ? data.light.canvas : undefined) &&
      !normalizeHex(isRecord(data.dark) ? data.dark.canvas : undefined)
    )
      throw new Error("The theme needs a canvas color.");
    const light = sanitizeVariant(data.light, fallback.light);
    const dark = sanitizeVariant(data.dark, fallback.dark);
    return { theme: { id: CUSTOM_THEME_ID, label: name, light, dark }, css };
  }
  // T3 Code style: one base appearance with optional per-appearance variants.
  const baseColors = fromT3Roles(isRecord(data.colors) ? data.colors : {});
  // An explicit color for a role wins over the seed, as in T3 Code.
  const canvas = normalizeHex(baseColors.canvas) ?? normalizeHex(data.canvas);
  const accent = normalizeHex(baseColors.accent) ?? normalizeHex(data.accent);
  const declared: Scheme =
    data.appearance === "dark" || data.appearance === "light"
      ? data.appearance
      : canvas && isDark(parseColor(canvas)!)
        ? "dark"
        : "light";
  // Like T3 Code, a missing seed uses the appearance's default.
  // Variants may list roles directly or under `colors`.
  const variants: Record<string, Record<string, unknown>> = {};
  if (isRecord(data.variants))
    for (const [scheme, value] of Object.entries(data.variants))
      if (isRecord(value))
        variants[scheme] = fromT3Roles({
          ...value,
          ...(isRecord(value.colors) ? value.colors : {}),
        });
  const usable =
    canvas ||
    accent ||
    [baseColors, ...Object.values(variants)].some(
      (colors) => Object.keys(sanitizeOverrides(colors)).length > 0,
    );
  if (!usable) throw new Error("The theme has no colors Faden can use.");
  const variantFor = (scheme: Scheme): ThemeVariant | null => {
    const source =
      scheme === declared
        ? { ...baseColors, ...variants[scheme] }
        : variants[scheme];
    if (scheme === declared) {
      const own =
        normalizeHex(variants[scheme]?.canvas) ??
        canvas ??
        fallback[scheme].canvas;
      return {
        canvas: own,
        accent:
          normalizeHex(variants[scheme]?.accent) ??
          accent ??
          fallback[scheme].accent,
        colors: omitBase(sanitizeOverrides(source, own)),
      };
    }
    if (!isRecord(source)) return null;
    // A partial variant still applies its colors over the default canvas.
    const own = normalizeHex(source.canvas) ?? fallback[scheme].canvas;
    return {
      canvas: own,
      accent: normalizeHex(source.accent) ?? accent ?? fallback[scheme].accent,
      colors: omitBase(sanitizeOverrides(source, own)),
    };
  };
  const own = variantFor(declared)!;
  const other = declared === "light" ? "dark" : "light";
  // Without a matching variant, reuse the accent on the default canvas.
  const otherVariant = variantFor(other) ?? {
    canvas: fallback[other].canvas,
    accent: accent ?? fallback[other].accent,
    colors: {},
  };
  return {
    theme: {
      id: CUSTOM_THEME_ID,
      label: name,
      light: keepReadable(declared === "light" ? own : otherVariant),
      dark: keepReadable(declared === "dark" ? own : otherVariant),
    },
    css,
  };
}

/**
 * T3 Code uses some roles a little differently from Faden, so an imported
 * color is kept only while the checks it takes part in still pass; otherwise
 * Faden derives that role.
 */
function keepReadable(variant: ThemeVariant): ThemeVariant {
  const colors = { ...variant.colors };
  const failingWith = (candidate: ColorOverrides) =>
    contrastReport(variantPalette({ ...variant, colors: candidate })).filter(
      (check) => !check.pass,
    );
  for (let failing = failingWith(colors); failing.length;) {
    const suspects = [
      ...new Set(
        failing
          .flatMap((check) => [check.foreground, check.background])
          .filter((role) => role in colors),
      ),
    ];
    if (!suspects.length) break;
    // Drop the one color whose removal fixes the most, keeping the rest.
    let best = suspects[0];
    let bestFailing = Infinity;
    for (const role of suspects) {
      const { [role]: _dropped, ...rest } = colors;
      const count = failingWith(rest).length;
      if (count < bestFailing) {
        best = role;
        bestFailing = count;
      }
    }
    delete colors[best];
    failing = failingWith(colors);
  }
  return { ...variant, colors };
}

/**
 * T3 Code's `error` is a status color for icons and badges; the readable
 * error text is `errorForeground`. Faden's `error` role is text, so it takes
 * `errorForeground`, or is left to derivation.
 */
function fromT3Roles(colors: Record<string, unknown>): Record<string, unknown> {
  const { error: _status, errorForeground, ...rest } = colors;
  return errorForeground === undefined
    ? rest
    : { ...rest, error: errorForeground };
}

function omitBase(colors: ColorOverrides): ColorOverrides {
  const { canvas: _canvas, accent: _accent, ...rest } = colors;
  return rest;
}

/**
 * Custom CSS can change anything on the page, so CSS arriving in a restored
 * backup is kept but switched off unless it matches what is already applied.
 */
export function holdRestoredCss(
  incoming: AppearanceSettings,
  current: AppearanceSettings | undefined,
): { appearance: AppearanceSettings; held: boolean } {
  const active = current?.cssEnabled ? current.css : "";
  if (!incoming.cssEnabled || !incoming.css.trim() || incoming.css === active)
    return { appearance: incoming, held: false };
  return { appearance: { ...incoming, cssEnabled: false }, held: true };
}
