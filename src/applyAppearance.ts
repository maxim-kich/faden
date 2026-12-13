// Applies appearance settings to the document: theme variables, the dark
// class shadcn components key off, fonts, writing measure and custom CSS.
import { useEffect, useSyncExternalStore } from "react";
import {
  activePalette,
  fontStack,
  paletteVariables,
  sanitizeAppearance,
  sanitizeFontSize,
  schemeFor,
  shadowTint,
  sheetColor,
  commentInk,
  type AppearanceSettings,
  type Scheme,
} from "./appearance";
import { isDark, parseColor } from "./color";
import { dimmedText } from "./focusSettings";
import { flagOn } from "./flags";

// Named before the rename to Faden and kept on purpose: a writer's custom
// CSS can target them. Never rename them; tests/kept-names.test.js pins them.
const THEME_STYLE_ID = "margin-theme";
const CUSTOM_CSS_ID = "margin-custom-css";
// The last saved look, so the next start paints it before the workspace
// finishes loading.
// Named before the rename to Faden and kept on purpose: browsers already store
// the look under it. Never rename it; tests/kept-names.test.js pins it.
const BOOT_KEY = "margin.appearance.v1";

/**
 * Safe mode skips custom CSS, for when a style hides the way back to
 * Settings: open the app with `?safe` in the address.
 */
export const safeMode =
  typeof location !== "undefined" &&
  new URLSearchParams(location.search).has("safe");

const darkQuery = () => window.matchMedia("(prefers-color-scheme: dark)");
function subscribeDark(notify: () => void) {
  const media = darkQuery();
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
}
const systemIsDark = () => darkQuery().matches;

export function useSystemDark(): boolean {
  return useSyncExternalStore(subscribeDark, systemIsDark);
}

/** Puts a style element at the end of <head> so it wins over app styles. */
function styleElement(id: string): HTMLStyleElement {
  let element = document.getElementById(id) as HTMLStyleElement | null;
  if (!element) {
    element = document.createElement("style");
    element.id = id;
  }
  // Keep theme variables before custom CSS, and both after the app styles
  // that Vite may have injected since.
  document.head.appendChild(element);
  return element;
}

export function applyAppearance(
  settings: AppearanceSettings,
  fontSize: number,
  scheme: Scheme,
  /** Only saved settings go to the startup cache, not previews. */
  { remember = false } = {},
) {
  const palette = activePalette(settings, scheme);
  // The new look puts the writing on a sheet of its own color.
  const sheet = flagOn("stone") ? [sheetColor(palette)] : [];
  const variables: Record<string, string> = {
    ...paletteVariables(palette),
    ...(sheet.length
      ? {
          "--paper": sheet[0],
          "--shadow-tint": shadowTint(palette),
          "--comment-ink": commentInk(palette),
        }
      : {}),
    // Writing outside the focus, readable on the page, code and table headers.
    "--text-dimmed": dimmedText(palette.text, [
      ...sheet,
      palette.canvas,
      palette.codeBackground,
      palette.surfaceRaised,
    ]),
    "--font-writing": fontStack(settings.writingFont, "serif"),
    "--font-interface": fontStack(settings.interfaceFont, "sans"),
    "--font-source": fontStack(settings.sourceFont, "mono"),
    "--writing-size": `${fontSize}px`,
    "--writing-line-height": String(settings.lineHeight),
    "--writing-width": `${settings.lineWidth}px`,
  };
  const dark = isDark(parseColor(palette.canvas)!);
  // Values come from sanitized hex colors and font names, so they can't
  // close the rule.
  const theme = styleElement(THEME_STYLE_ID);
  const rules = `:root{${Object.entries(variables)
    .map(([name, value]) => `${name}:${value};`)
    .join("")}color-scheme:${dark ? "dark" : "light"};}`;
  const custom = styleElement(CUSTOM_CSS_ID);
  const css = settings.cssEnabled && !safeMode ? settings.css : "";
  // A new theme lands in one frame: without this, controls with a color
  // transition fade to it after the page has already switched.
  const root = document.documentElement;
  const switching = theme.textContent !== "" && theme.textContent !== rules;
  if (switching) root.setAttribute("data-theme-switching", "");
  if (theme.textContent !== rules) theme.textContent = rules;
  if (custom.textContent !== css) custom.textContent = css;
  root.classList.toggle("dark", dark);
  if (switching) {
    // Apply the new colors while transitions are off, then turn them back on.
    void document.body.offsetHeight;
    root.removeAttribute("data-theme-switching");
  }
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", palette.canvas);
  if (remember) rememberAppearance(settings, fontSize);
}

/** Stores saved settings for the next start's first paint. */
function rememberAppearance(settings: AppearanceSettings, fontSize: number) {
  try {
    localStorage.setItem(BOOT_KEY, JSON.stringify({ settings, fontSize }));
  } catch {
    // Private windows may refuse storage; the next start uses the defaults.
  }
}

/**
 * Removes custom CSS from the page and the startup cache. Used when the
 * workspace can't load, so a style can't hide the recovery screen, and by the
 * turn-off shortcut before a workspace exists.
 */
export function clearCustomCss() {
  const element = document.getElementById(CUSTOM_CSS_ID);
  if (element) element.textContent = "";
  try {
    const raw = localStorage.getItem(BOOT_KEY);
    if (!raw) return;
    const cached = JSON.parse(raw);
    if (cached?.settings) cached.settings.cssEnabled = false;
    localStorage.setItem(BOOT_KEY, JSON.stringify(cached));
  } catch {
    // Without storage there is no cache to correct.
  }
}

/** Applies the cached look from the previous session, before React renders. */
export function applyBootAppearance() {
  try {
    const raw = localStorage.getItem(BOOT_KEY);
    if (!raw) return;
    const cached = JSON.parse(raw);
    const settings = sanitizeAppearance(cached?.settings);
    const fontSize = sanitizeFontSize(cached?.fontSize) ?? 20;
    applyAppearance(
      settings,
      fontSize,
      schemeFor(settings.mode, systemIsDark()),
    );
  } catch {
    // A damaged cache only costs the early paint.
  }
}

/** Applies the workspace's saved appearance and follows the system scheme. */
export function useAppearance(
  settings: AppearanceSettings | undefined,
  fontSize: number | undefined,
  /** Set while another view previews unsaved settings. */
  paused = false,
) {
  const systemDark = useSystemDark();
  useEffect(() => {
    if (!settings || fontSize === undefined) return;
    // Saved changes still reach the startup cache during a preview, so CSS
    // switched off there stays off on the next start.
    if (paused) return rememberAppearance(settings, fontSize);
    applyAppearance(settings, fontSize, schemeFor(settings.mode, systemDark), {
      remember: true,
    });
  }, [settings, fontSize, systemDark, paused]);
}
