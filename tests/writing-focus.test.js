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

test("typewriter mode is sanitized, and older dimming choices are dropped", () => {
  assert.deepEqual(sanitizeFocusSettings(undefined), defaultFocusSettings());
  assert.deepEqual(defaultFocusSettings(), { typewriter: false });
  assert.deepEqual(sanitizeFocusSettings({ typewriter: "yes" }), {
    typewriter: false,
  });
  // Settings saved while dimming was its own option still load.
  assert.deepEqual(
    sanitizeFocusSettings({ typewriter: true, dim: "sentence" }),
    { typewriter: true },
  );
  assert.deepEqual(sanitizeFocusSettings({ dim: "paragraph" }), {
    typewriter: false,
  });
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
