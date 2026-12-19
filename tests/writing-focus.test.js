import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const {
  DIMMED_MINIMUM,
  defaultFocusSettings,
  dimmedText,
  sanitizeFocusSettings,
} = await loadTs("focusSettings.ts");
const { BUILT_IN_THEMES, variantPalette } = await loadTs("appearance.ts");
const { contrast, parseColor } = await loadTs("color.ts");

test("focus mode's choices are on unless turned off, and older choices are dropped", () => {
  assert.deepEqual(sanitizeFocusSettings(undefined), defaultFocusSettings());
  assert.deepEqual(defaultFocusSettings(), {
    hyperFocus: true,
    fullscreen: true,
  });
  assert.deepEqual(sanitizeFocusSettings({ hyperFocus: "no" }), {
    hyperFocus: true,
    fullscreen: true,
  });
  assert.deepEqual(
    sanitizeFocusSettings({ hyperFocus: false, fullscreen: false }),
    { hyperFocus: false, fullscreen: false },
  );
  // Settings saved while typewriter mode was its own mode (off by default)
  // or dimming its own option still load, with focus mode's defaults.
  assert.deepEqual(
    sanitizeFocusSettings({ typewriter: false, dim: "sentence" }),
    { hyperFocus: true, fullscreen: true },
  );
});

test("dimmed text is readable but clearly quieter in every built-in theme", () => {
  for (const theme of BUILT_IN_THEMES)
    for (const scheme of ["light", "dark"]) {
      const p = variantPalette(theme[scheme]);
      const backgrounds = [p.canvas, p.codeBackground, p.surfaceRaised];
      const dimmed = parseColor(dimmedText(p.text, backgrounds));
      const label = `${theme.label} ${scheme}`;
      for (const bg of backgrounds)
        assert.ok(
          contrast(dimmed, parseColor(bg)) >= DIMMED_MINIMUM,
          `${label}: dimmed text on ${bg}`,
        );
      const page = parseColor(p.canvas);
      const full = contrast(parseColor(p.text), page);
      const quiet = contrast(dimmed, page);
      assert.ok(quiet < full * 0.6, `${label}: ${quiet} vs ${full}`);
    }
});
