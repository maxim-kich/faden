import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import ts from "typescript";

const compile = (file) =>
  ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022,
    },
  }).outputText;
const asModule = (source) =>
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const colorUrl = asModule(compile("../src/color.ts"));
const color = await import(colorUrl);
const appearance = await import(
  asModule(
    compile("../src/appearance.ts").replace(
      'from "./color"',
      `from ${JSON.stringify(colorUrl)}`,
    ),
  )
);
const {
  BUILT_IN_THEMES,
  COLOR_ROLES,
  contrastReport,
  defaultAppearance,
  derivePalette,
  exportTheme,
  fontStack,
  isWorkedOn,
  paletteVariables,
  parseThemeFile,
  sanitizeAppearance,
  sanitizeFontSize,
  variantPalette,
  activePalette,
  schemeFor,
  holdRestoredCss,
} = appearance;

test("colors parse from hex and oklch and convert back losslessly", () => {
  assert.equal(color.normalizeHex("#ABC"), "#aabbcc");
  assert.equal(color.normalizeHex(" #42694A "), "#42694a");
  assert.equal(color.normalizeHex("oklch(1 0 0)"), "#ffffff");
  assert.equal(color.normalizeHex("oklch(0% 0 0)"), "#000000");
  assert.equal(color.normalizeHex("red"), null);
  assert.equal(color.normalizeHex("#12345"), null);
  assert.equal(color.normalizeHex(42), null);
  for (const hex of ["#42694a", "#fcfbf8", "#1b4ed8", "#ae552a"]) {
    const rgb = color.parseColor(hex);
    assert.equal(color.toHex(color.oklchToRgb(color.rgbToOklch(rgb))), hex);
  }
  const white = color.parseColor("#fff");
  const black = color.parseColor("#000");
  assert.equal(Math.round(color.contrast(white, black)), 21);
  assert.equal(color.contrast(white, white), 1);
});

test("every built-in theme is readable in light and dark mode", () => {
  assert.ok(BUILT_IN_THEMES.length >= 5);
  for (const theme of BUILT_IN_THEMES)
    for (const scheme of ["light", "dark"]) {
      const palette = variantPalette(theme[scheme]);
      assert.deepEqual(Object.keys(palette).sort(), [...COLOR_ROLES].sort());
      const failing = contrastReport(palette).filter((c) => !c.pass);
      assert.deepEqual(failing, [], `${theme.id} ${scheme}`);
      const dark = color.isDark(color.parseColor(palette.canvas));
      assert.equal(dark, scheme === "dark", `${theme.id} ${scheme} canvas`);
    }
});

test("derived palettes stay readable for any canvas and accent", () => {
  const samples = [
    ["#808080", "#808080"],
    ["#ffff00", "#ffff00"],
    ["#000000", "#ffffff"],
    ["#ffffff", "#000000"],
    ["#ff0000", "#00ff00"],
    ["#777777", "#0000ff"],
    ["#0a0a40", "#ff00ff"],
    ["#f0e0ff", "#f0e0ff"],
    ["#555555", "#ffffff"],
    ["#333333", "#ffffff"],
    ["#e8e8e8", "#000000"],
    ["#4846e5", "#86a825"],
    ["#000000", "#991b1b"],
    ["#000000", "#0000ff"],
    ["#000000", "#000000"],
  ];
  for (const [canvas, accent] of samples) {
    const { palette } = derivePalette(canvas, accent);
    // Every color derived from any canvas and accent must read well.
    const failing = contrastReport(palette).filter((c) => !c.pass);
    assert.deepEqual(failing, [], `${canvas} / ${accent}`);
  }
});

test("a switch that is on stands out, with a readable thumb", () => {
  const P = color.parseColor;
  const palettes = [
    ...BUILT_IN_THEMES.flatMap((t) => [t.light, t.dark].map(variantPalette)),
    ...[
      ["#fcfbf8", "#f0e0ff"],
      ["#808080", "#808080"],
      ["#000000", "#000000"],
      ["#ffffff", "#ffff00"],
    ].map(([canvas, accent]) => derivePalette(canvas, accent).palette),
  ];
  for (const palette of palettes) {
    const vars = paletteVariables(palette);
    const on = P(vars["--accent-visible"]);
    for (const bg of [palette.canvas, palette.surface, palette.surfaceRaised])
      assert.ok(
        color.contrast(on, P(bg)) >= 3,
        `${vars["--accent-visible"]} on ${bg}`,
      );
    assert.ok(color.contrast(P(vars["--accent-visible-foreground"]), on) >= 3);
  }
  // An "on" switch is the Faden theme's accent.
  const margin = variantPalette(BUILT_IN_THEMES[0].light);
  assert.equal(paletteVariables(margin)["--accent-visible"], margin.accent);
});

test("an accent close to the canvas still gives readable links, focus and buttons", () => {
  const { palette } = derivePalette("#ffffff", "#ffff00");
  assert.equal(palette.accent, "#ffff00");
  for (const label of [
    "Links",
    "Focus ring",
    "Focus ring in the file list",
    "Buttons",
  ])
    assert.ok(
      contrastReport(palette).find((c) => c.label === label).pass,
      label,
    );
});

test("Delete in a dialog and the error message's buttons read at 4.5:1 at rest and under the pointer in every theme", () => {
  // The rules for the red buttons, as dialogs.css writes them.
  const css = readFileSync(
    new URL("../src/ui/dialogs.css", import.meta.url),
    "utf8",
  );
  const rules = [
    ...css.matchAll(
      /([^{}]*(?:data-variant="destructive"|\.error-banner > \[data-slot="button"\])[^{}]*)\{([^}]*)\}/g,
    ),
  ];
  assert.ok(rules.length >= 4);
  const fill = (body) => body.match(/(?:^|;)\s*background:\s*([^;]+);/)?.[1];
  const ink = (body) => body.match(/(?:^|;)\s*color:\s*([^;]+);/)?.[1];
  const fills = new Set();
  for (const [, , body] of rules) {
    fills.add(fill(body) ?? "inherited");
    const text = ink(body);
    if (text) assert.equal(text.trim(), "var(--destructive)");
  }
  // Each fill is the error surface, or none on a message that has it.
  for (const value of fills)
    assert.ok(
      ["var(--error-surface)", "transparent", "inherited"].includes(
        value.trim(),
      ),
      value,
    );
  const check = (palette, label) => {
    const vars = paletteVariables(palette);
    const ratio = color.contrast(
      color.parseColor(vars["--destructive"]),
      color.parseColor(vars["--error-surface"]),
    );
    assert.ok(ratio >= 4.5, `${label}: ${ratio.toFixed(2)}`);
  };
  for (const theme of BUILT_IN_THEMES)
    for (const scheme of ["light", "dark"])
      check(variantPalette(theme[scheme]), `${theme.id} ${scheme}`);
  for (const [canvas, accent] of [
    ["#fcfbf8", "#42694a"],
    ["#000000", "#991b1b"],
    ["#777777", "#0000ff"],
    ["#f0e0ff", "#f0e0ff"],
  ])
    check(derivePalette(canvas, accent).palette, `${canvas} / ${accent}`);
});

test("secondary text reads on every surface it sits on", () => {
  for (const theme of BUILT_IN_THEMES)
    for (const scheme of ["light", "dark"]) {
      const labels = contrastReport(variantPalette(theme[scheme]))
        .filter((c) => c.foreground === "textMuted")
        .map((c) => [c.background, c.pass]);
      assert.ok(labels.length >= 5);
      assert.ok(
        labels.every(([, pass]) => pass),
        `${theme.id} ${scheme}`,
      );
    }
});

test("a mid-tone canvas is nudged to a readable light or dark canvas", () => {
  const mid = derivePalette("#808080", "#42694a");
  assert.equal(mid.canvasAdjusted, true);
  assert.notEqual(mid.palette.canvas, "#808080");
  const plain = derivePalette("#fcfbf8", "#42694a");
  assert.equal(plain.canvasAdjusted, false);
  assert.equal(plain.palette.canvas, "#fcfbf8");
  assert.equal(plain.palette.accent, "#42694a");
});

test("the Faden light theme keeps its hand-picked colors", () => {
  const palette = variantPalette(BUILT_IN_THEMES[0].light);
  assert.equal(palette.canvas, "#ebe9e4");
  assert.equal(palette.text, "#1f1e1b");
  assert.equal(palette.accent, "#1f1e1b");
  assert.equal(palette.sidebar, "#e3e0da");
  const vars = paletteVariables(palette);
  assert.equal(vars["--background"], "#ebe9e4");
  assert.equal(vars["--primary"], "#1f1e1b");
  assert.equal(vars["--sidebar"], "#e3e0da");
});

test("overrides replace single roles for one appearance only", () => {
  const settings = {
    ...defaultAppearance(),
    theme: "custom",
    custom: {
      id: "custom",
      label: "Mine",
      light: {
        canvas: "#ffffff",
        accent: "#1b4ed8",
        colors: { link: "#123456" },
      },
      dark: { canvas: "#111111", accent: "#7aa2ff", colors: {} },
    },
  };
  assert.equal(activePalette(settings, "light").link, "#123456");
  assert.notEqual(activePalette(settings, "dark").link, "#123456");
  assert.equal(schemeFor("system", true), "dark");
  assert.equal(schemeFor("system", false), "light");
  assert.equal(schemeFor("light", true), "light");
});

test("stored appearance falls back to defaults field by field", () => {
  // A new writer starts in light; saved writing without a mode keeps
  // following the system, as it did before.
  assert.equal(defaultAppearance().mode, "light");
  const unsaved = { ...defaultAppearance(), mode: "system" };
  assert.deepEqual(sanitizeAppearance(undefined), unsaved);
  assert.deepEqual(sanitizeAppearance("dark"), unsaved);
  for (const mode of ["light", "dark", "system"])
    assert.equal(sanitizeAppearance({ mode }).mode, mode);
  const result = sanitizeAppearance({
    mode: "dark",
    theme: "no-such-theme",
    css: 5,
    lineHeight: 9,
    lineWidth: "wide",
    writingFont: { preset: "custom", custom: "Iowan Old Style; } body { x" },
    interfaceFont: { preset: "custom", custom: "   " },
    sourceFont: "mono",
    custom: {
      label: "  My   theme ",
      light: {
        canvas: "not a color",
        accent: "#ABC",
        colors: { text: "#000", bogus: "#fff", link: "blue" },
      },
      dark: null,
    },
  });
  assert.equal(result.mode, "dark");
  assert.equal(result.theme, "margin");
  assert.equal(result.css, "");
  assert.equal(result.lineHeight, 2.2);
  assert.equal(result.lineWidth, 660);
  assert.equal(result.writingFont.preset, "custom");
  assert.doesNotMatch(result.writingFont.custom, /[;{}]/);
  assert.equal(result.interfaceFont.preset, "sans");
  assert.deepEqual(result.sourceFont, { preset: "mono", custom: "" });
  assert.equal(result.custom.label, "My theme");
  assert.equal(
    result.custom.light.canvas,
    defaultAppearance().custom.light.canvas,
  );
  assert.equal(result.custom.light.accent, "#aabbcc");
  assert.deepEqual(result.custom.light.colors, { text: "#000000" });
  assert.equal(
    result.custom.dark.canvas,
    defaultAppearance().custom.dark.canvas,
  );
  assert.equal(
    sanitizeAppearance({ css: "x".repeat(30000) }).css.length,
    20000,
  );
  assert.equal(sanitizeAppearance({ theme: "custom" }).theme, "custom");
});

test("text sizes from older workspaces still load and odd sizes are rejected", () => {
  for (const size of [18, 20, 22, 24, 16, 28, 17])
    assert.equal(sanitizeFontSize(size), size);
  for (const size of [15, 29, 20.5, "20", null])
    assert.equal(sanitizeFontSize(size), null);
});

test("custom font names are quoted and keep a fallback stack", () => {
  assert.match(fontStack({ preset: "serif", custom: "" }, "serif"), /Literata/);
  assert.equal(
    fontStack(
      { preset: "custom", custom: "Iowan Old Style, 'Palatino', serif" },
      "serif",
    )
      .split(", ")
      .slice(0, 3)
      .join(", "),
    '"Iowan Old Style", "Palatino", serif',
  );
  const hostile = fontStack(
    { preset: "custom", custom: 'x"; } body { color: red' },
    "sans",
  );
  assert.doesNotMatch(hostile, /[;{}]/);
  assert.match(hostile, /Inter/);
});

test("themes round-trip through export and import", () => {
  const theme = {
    id: "custom",
    label: "Night shift",
    light: {
      canvas: "#fafafa",
      accent: "#336699",
      colors: { link: "#224466" },
    },
    dark: { canvas: "#101418", accent: "#88bbee", colors: {} },
  };
  const file = exportTheme(theme, "body { letter-spacing: 0 }");
  const parsed = parseThemeFile(file);
  assert.equal(parsed.theme.label, "Night shift");
  assert.deepEqual(parsed.theme.light, theme.light);
  assert.deepEqual(parsed.theme.dark, theme.dark);
  assert.equal(parsed.css, "body { letter-spacing: 0 }");
  assert.equal(JSON.parse(exportTheme(theme)).css, undefined);
});

test("T3 Code style theme files import with variants", () => {
  const parsed = parseThemeFile(
    JSON.stringify({
      name: "Grove",
      appearance: "light",
      colors: {
        canvas: "oklch(0.972369 0.005497 157.15)",
        accent: "oklch(0.523295 0.112292 158.089)",
        surface: "#ffffff",
        terminalBackground: "#000000",
      },
      variants: {
        dark: {
          canvas: "oklch(0.260865 0.02152 162.75)",
          accent: "oklch(0.796228 0.133058 157.319)",
          text: "#eeeeee",
        },
      },
    }),
  );
  assert.equal(parsed.theme.label, "Grove");
  assert.match(parsed.theme.light.canvas, /^#[0-9a-f]{6}$/);
  assert.deepEqual(parsed.theme.light.colors, { surface: "#ffffff" });
  assert.deepEqual(parsed.theme.dark.colors, { text: "#eeeeee" });
  assert.ok(color.isDark(color.parseColor(parsed.theme.dark.canvas)));
  // A single-appearance theme still gets a usable second variant.
  const single = parseThemeFile(
    JSON.stringify({ canvas: "#101010", accent: "#ff8800" }),
  );
  assert.equal(single.theme.dark.canvas, "#101010");
  assert.equal(single.theme.light.accent, "#ff8800");
});

test("broken theme files explain what is wrong", () => {
  assert.throws(() => parseThemeFile("{"), /valid JSON/);
  assert.throws(() => parseThemeFile("[]"), /doesn't contain a theme/);
  assert.throws(() => parseThemeFile('{"name":"x"}'), /no colors/);
  assert.throws(() => parseThemeFile('{"light":{"canvas":"nope"}}'), /canvas/);
});

test("hostile or odd stored values never throw and fall back", () => {
  assert.equal(sanitizeAppearance({ mode: { toString: null } }).mode, "system");
  assert.equal(sanitizeAppearance({ mode: ["light"] }).mode, "system");
  assert.equal(
    sanitizeAppearance({ writingFont: { preset: { toString: null } } })
      .writingFont.preset,
    "serif",
  );
  assert.equal(sanitizeAppearance({ cssEnabled: "no" }).cssEnabled, true);
  assert.equal(sanitizeAppearance({ cssEnabled: false }).cssEnabled, false);
});

test("T3 Code partial variants and explicit colors are kept", () => {
  const parsed = parseThemeFile(
    JSON.stringify({
      name: "Partial",
      canvas: "#fafafa",
      accent: "#111111",
      colors: { accent: "#2266cc" },
      variants: { dark: { text: "#f0f0f0" } },
    }),
  );
  assert.equal(parsed.theme.light.accent, "#2266cc");
  assert.deepEqual(parsed.theme.dark.colors, { text: "#f0f0f0" });
  assert.ok(color.isDark(color.parseColor(parsed.theme.dark.canvas)));
  assert.equal(parsed.theme.dark.accent, "#2266cc");
  const nested = parseThemeFile(
    JSON.stringify({
      canvas: "#ffffff",
      accent: "#2266cc",
      variants: {
        light: { canvas: "#f8f8f0" },
        dark: { colors: { canvas: "#101010", link: "#99ccff" } },
      },
    }),
  );
  assert.equal(nested.theme.light.canvas, "#f8f8f0");
  assert.equal(nested.theme.dark.canvas, "#101010");
  assert.deepEqual(nested.theme.dark.colors, { link: "#99ccff" });
});

test("custom CSS in a restored backup is held until turned on", () => {
  const current = { ...defaultAppearance(), css: ".a{}" };
  const same = holdRestoredCss(
    { ...defaultAppearance(), css: ".a{}" },
    current,
  );
  assert.equal(same.held, false);
  assert.equal(same.appearance.cssEnabled, true);
  const other = holdRestoredCss(
    { ...defaultAppearance(), css: "body{display:none}" },
    current,
  );
  assert.equal(other.held, true);
  assert.equal(other.appearance.cssEnabled, false);
  assert.equal(other.appearance.css, "body{display:none}");
  assert.equal(holdRestoredCss(defaultAppearance(), current).held, false);
  // CSS that was switched off stays off without a warning.
  assert.equal(holdRestoredCss({ ...other.appearance }, current).held, false);
});

test("a custom theme copied from a built-in follows its canvas and accent", () => {
  const custom = defaultAppearance().custom;
  assert.deepEqual(custom.light.colors, {});
  assert.deepEqual(custom.dark.colors, {});
  assert.equal(custom.light.accent, BUILT_IN_THEMES[0].light.accent);
  const palette = variantPalette({ ...custom.light, accent: "#aa2266" });
  assert.notEqual(palette.link, variantPalette(BUILT_IN_THEMES[0].light).link);
});

test("T3 Code themes without seeds use the appearance defaults", () => {
  const parsed = parseThemeFile(
    JSON.stringify({
      version: 1,
      appearance: "dark",
      colors: { text: "#eeeeee" },
    }),
  );
  assert.equal(parsed.theme.dark.canvas, BUILT_IN_THEMES[0].dark.canvas);
  assert.deepEqual(parsed.theme.dark.colors, { text: "#eeeeee" });
  const accentOnly = parseThemeFile(JSON.stringify({ accent: "#2266cc" }));
  assert.equal(accentOnly.theme.light.accent, "#2266cc");
  assert.equal(accentOnly.theme.light.canvas, BUILT_IN_THEMES[0].light.canvas);
});

test("button hover fills keep the label at least as readable", async () => {
  for (const accent of [
    "#42694a",
    "#767676",
    "#8fbf98",
    "#ffff00",
    "#000080",
  ]) {
    const { palette } = derivePalette("#fcfbf8", accent);
    const vars = paletteVariables(palette);
    const label = color.parseColor(palette.accentForeground);
    const rest = color.contrast(label, color.parseColor(palette.accent));
    const hover = color.contrast(
      label,
      color.parseColor(vars["--primary-hover"]),
    );
    assert.ok(hover >= rest, accent);
  }
});

test("seedless T3 Code themes with colors only in a variant import", () => {
  const parsed = parseThemeFile(
    JSON.stringify({
      appearance: "dark",
      colors: { terminalSelection: "#333333" },
      variants: { light: { text: "#111111" } },
    }),
  );
  assert.deepEqual(parsed.theme.light.colors, { text: "#111111" });
});

test("extreme oklch values never produce broken colors", () => {
  for (const value of [
    "oklch(0.5 1e308 1e308)",
    "oklch(0.5 99999 720)",
    "oklch(1e308 0.1 30)",
    "oklch(0.7 0.4 -0)",
  ]) {
    const hex = color.normalizeHex(value);
    assert.ok(hex === null || /^#[0-9a-f]{6}$/.test(hex), `${value} -> ${hex}`);
  }
  const restored = sanitizeAppearance({
    theme: "custom",
    custom: {
      light: {
        canvas: "#ffffff",
        accent: "#336699",
        colors: { canvas: "oklch(0.5 1e308 1e308)" },
      },
    },
  });
  for (const v of Object.values(activePalette(restored, "light")))
    assert.match(v, /^#[0-9a-f]{6}$/);
});

test("button hover never lowers a fine-tuned label's contrast", () => {
  for (const [accent, label] of [
    ["#ffffff", "#767676"],
    ["#000000", "#8a8a8a"],
    ["#42694a", "#ffffff"],
    ["#8fbf98", "#171717"],
  ]) {
    const palette = {
      ...derivePalette("#fcfbf8", accent).palette,
      accent,
      accentForeground: label,
    };
    const hover = paletteVariables(palette)["--primary-hover"];
    const rest = color.contrast(
      color.parseColor(label),
      color.parseColor(accent),
    );
    const hovered = color.contrast(
      color.parseColor(label),
      color.parseColor(hover),
    );
    assert.ok(hovered >= rest - 1e-9, `${accent}/${label}`);
    const check = contrastReport(palette).find(
      (c) => c.label === "Buttons on hover",
    );
    assert.equal(check.pass, hovered >= 4.5);
  }
});

test("links stay readable on table headers too", () => {
  for (const [canvas, accent] of [
    ["#252525", "#c834b9"],
    ["#fcfbf8", "#9fbf3f"],
  ]) {
    const { palette } = derivePalette(canvas, accent);
    const check = contrastReport(palette).find(
      (c) => c.label === "Links in table headers",
    );
    assert.ok(check.pass, `${canvas}/${accent} ${check.ratio}`);
  }
});

test("a selection stays visible when the accent matches the canvas", () => {
  for (const [canvas, accent] of [
    ["#ffffff", "#ffffff"],
    ["#101010", "#101010"],
    ["#fcfbf8", "#fcfbf8"],
  ]) {
    const { palette } = derivePalette(canvas, accent);
    const stand = contrastReport(palette).find(
      (c) => c.label === "Selection stands out",
    );
    const read = contrastReport(palette).find((c) => c.label === "Selection");
    const headers = contrastReport(palette).find(
      (c) => c.label === "Selection on table headers",
    );
    assert.ok(
      stand.pass && read.pass && headers.pass,
      `${canvas}: ${stand.ratio} ${read.ratio}`,
    );
  }
});

test("T3 Code error colors map to readable error text", () => {
  const parsed = parseThemeFile(
    JSON.stringify({
      canvas: "#fafafa",
      accent: "#2266cc",
      colors: { error: "#ff0000", errorForeground: "#a00000" },
      variants: { dark: { canvas: "#1f1a24", error: "#9d174d" } },
    }),
  );
  assert.equal(parsed.theme.light.colors.error, "#a00000");
  assert.equal(parsed.theme.dark.colors.error, undefined);
  const dark = variantPalette(parsed.theme.dark);
  assert.ok(contrastReport(dark).find((c) => c.label === "Errors").pass);
});

test("links stay readable when their text is inline code", () => {
  for (const [canvas, accent] of [
    ["#000000", "#777777"],
    ["#fcfbf8", "#42694a"],
    ["#1b1d1a", "#8fbf98"],
  ]) {
    const { palette } = derivePalette(canvas, accent);
    assert.ok(
      contrastReport(palette).find((c) => c.label === "Links on code").pass,
      canvas,
    );
  }
  const overridden = {
    ...derivePalette("#000000", "#777777").palette,
    codeBackground: "#767676",
  };
  assert.equal(
    contrastReport(overridden).find((c) => c.label === "Links on code").pass,
    false,
  );
});

test("translucent imported colors are blended over the canvas", () => {
  assert.equal(color.colorAlpha("oklch(1 0 0 / 0.08)"), 0.08);
  assert.equal(color.colorAlpha("oklch(1 0 0 / 50%)"), 0.5);
  assert.equal(color.colorAlpha("#ffffff"), 1);
  const parsed = parseThemeFile(
    JSON.stringify({
      appearance: "dark",
      canvas: "#111111",
      accent: "#7aa2ff",
      colors: { text: "#eeeeee", surface: "oklch(1 0 0 / 0.08)" },
    }),
  );
  // About 8% white over #111111, not opaque white (or derived, if the
  // import check dropped it).
  const surface = color.parseColor(variantPalette(parsed.theme.dark).surface);
  assert.ok(color.luminance(surface) < 0.05);
  const report = contrastReport(variantPalette(parsed.theme.dark));
  assert.ok(report.find((c) => c.label === "Menus").pass);
});

test("imported T3 Code colors that break a contrast check are dropped", () => {
  const parsed = parseThemeFile(
    JSON.stringify({
      appearance: "dark",
      canvas: "#111111",
      accent: "#7aa2ff",
      // T3's `input` is a fill; as Faden's field border it would vanish.
      colors: { input: "#151515", text: "#eeeeee", codeBackground: "#202020" },
    }),
  );
  assert.equal(parsed.theme.dark.colors.input, undefined);
  assert.equal(parsed.theme.dark.colors.text, "#eeeeee");
  const failing = contrastReport(variantPalette(parsed.theme.dark)).filter(
    (c) => !c.pass,
  );
  assert.deepEqual(failing, []);
  // Faden's own theme files keep exactly what the writer chose.
  const own = parseThemeFile(
    JSON.stringify({
      version: 1,
      name: "Mine",
      light: { canvas: "#ffffff", accent: "#225588" },
      dark: {
        canvas: "#111111",
        accent: "#7aa2ff",
        colors: { input: "#151515" },
      },
    }),
  );
  assert.equal(own.theme.dark.colors.input, "#151515");
});

test("the Faden theme is readable warm greys", () => {
  const FADEN = BUILT_IN_THEMES[0];
  for (const scheme of ["light", "dark"]) {
    const failing = contrastReport(variantPalette(FADEN[scheme])).filter(
      (c) => !c.pass,
    );
    assert.deepEqual(failing, [], `faden ${scheme}`);
  }
  // Warm greys: nothing leans toward green (oklch hue 100 to 175).
  for (const scheme of ["light", "dark"])
    for (const [role, value] of Object.entries(variantPalette(FADEN[scheme]))) {
      const { C, h } = color.rgbToOklch(color.parseColor(value));
      assert.ok(C < 0.004 || h < 100 || h > 175, `${scheme} ${role} ${value}`);
    }
  // And nothing the screen is given from them: hover fills and the like.
  for (const scheme of ["light", "dark"])
    for (const [name, value] of Object.entries(
      paletteVariables(variantPalette(FADEN[scheme])),
    )) {
      const rgb = color.parseColor(value);
      if (!rgb) continue;
      const { C, h } = color.rgbToOklch(rgb);
      assert.ok(C < 0.004 || h < 100 || h > 175, `${scheme} ${name} ${value}`);
    }
  // The file list's hover is no more yellow-green than the file list.
  const light = variantPalette(FADEN.light);
  const hue = (value) => color.rgbToOklch(color.parseColor(value)).h;
  assert.ok(hue(light.sidebarRowHover) <= hue(light.sidebar) + 2);
  assert.equal(BUILT_IN_THEMES[0].label, "Faden");
  assert.equal(BUILT_IN_THEMES.filter((t) => t.label === "Faden").length, 1);
  assert.ok(!BUILT_IN_THEMES.some((t) => t.label === "Stone"));
  // The saved id stays, so a writer on the default theme keeps it.
  assert.equal(defaultAppearance().theme, "margin");
  assert.equal(sanitizeAppearance({ theme: "margin" }).theme, "margin");
  assert.equal(
    activePalette({ ...defaultAppearance(), theme: "margin" }, "light").canvas,
    "#ebe9e4",
  );
});

test("the sheet keeps text and links readable", () => {
  const { sheetColor } = appearance;
  const FADEN = BUILT_IN_THEMES[0];
  const samples = [
    ["#000000", "#0000ff"],
    ["#191816", "#eceae5"],
    ["#ebe9e4", "#1f1e1b"],
    ["#1b1d1a", "#8fbf98"],
  ];
  for (const [canvas, accent] of samples) {
    const palette = variantPalette({ canvas, accent });
    const sheet = color.parseColor(sheetColor(palette));
    for (const role of ["text", "textMuted", "link"])
      assert.ok(
        color.contrast(color.parseColor(palette[role]), sheet) >= 4.5,
        `${canvas} ${accent} ${role}`,
      );
  }
  assert.equal(sheetColor(variantPalette(FADEN.dark)), "#272624");
  assert.notEqual(sheetColor(variantPalette(FADEN.light)), "#ebe9e4");
});

test("every theme's sheet and shadows take the theme's own hue", () => {
  const { sheetColor, shadowTint } = appearance;
  const FADEN = BUILT_IN_THEMES[0];
  const oklch = (value) => color.rgbToOklch(color.parseColor(value));
  // Faden keeps the colors it was drawn with.
  assert.equal(sheetColor(variantPalette(FADEN.light)), "#fefdfa");
  assert.equal(shadowTint(variantPalette(FADEN.light)), "#282012");
  const variants = [
    ...BUILT_IN_THEMES.flatMap((t) => [t.light, t.dark]),
    // Custom pages: pure white, black, cool, pink, green, mid grey.
    { canvas: "#ffffff", accent: "#ffff00" },
    { canvas: "#000000", accent: "#0000ff" },
    { canvas: "#002b36", accent: "#b58900" },
    { canvas: "#ffe0f0", accent: "#ff00aa" },
    { canvas: "#e8f5e9", accent: "#2e7d32" },
    { canvas: "#808080", accent: "#808080" },
  ];
  for (const variant of variants) {
    const p = variantPalette(variant);
    const name = `${variant.canvas} ${variant.accent}`;
    const sheet = color.parseColor(sheetColor(p));
    const on = (role) => color.contrast(color.parseColor(p[role]), sheet);
    // What lies on the sheet stays as readable as Settings checks it.
    for (const role of ["text", "textMuted", "link"])
      assert.ok(on(role) >= 4.5, `${name} ${role}`);
    assert.ok(on("focus") >= 3, `${name} focus`);
    assert.ok(on("selection") >= 1.25, `${name} selection`);
    // A light sheet is no more colorful than its page, and never cream on
    // a cool or neutral page.
    const page = oklch(p.canvas);
    const paper = oklch(sheetColor(p));
    if (!color.isDark(color.parseColor(p.canvas))) {
      assert.ok(paper.C <= Math.max(page.C, 0.0025), `${name} sheet chroma`);
      if (page.C < 0.001) assert.ok(paper.C < 0.002, `${name} neutral sheet`);
    }
    // Shadows: never green, grey on a grey page, cool on a cool one.
    const shade = oklch(shadowTint(p));
    assert.ok(shade.C < 0.004 || shade.h < 100 || shade.h > 175, name);
    if (page.C < 0.001) assert.ok(shade.C < 0.004, `${name} grey shadow`);
    if (page.C > 0.002 && page.h > 200 && page.h < 300)
      assert.ok(shade.h > 200 && shade.h < 300, `${name} cool shadow`);
  }
});

test("the shadows are warm or neutral, never green", () => {
  const theme = readFileSync(
    new URL("../src/theme.css", import.meta.url),
    "utf8",
  );
  // Every color written in a shadow: #rrggbb(aa) or rgb(r g b / a).
  const colors = (text) =>
    [
      ...text.matchAll(/#([0-9a-f]{6})(?:[0-9a-f]{2})?\b/gi),
      ...text.matchAll(/rgba?\((\d+)[ ,]+(\d+)[ ,]+(\d+)/g),
    ].map((m) =>
      m.length === 2
        ? color.parseColor(`#${m[1]}`)
        : { r: +m[1], g: +m[2], b: +m[3] },
    );
  const green = (rgb) => {
    const { C, h } = color.rgbToOklch(rgb);
    return C >= 0.004 && h >= 100 && h <= 175;
  };
  // The look's own shadow tokens.
  const tokens = [...theme.matchAll(/:root(?:\.dark)? \{([^}]*)\}/g)]
    .map((m) => m[1])
    .join("\n");
  assert.ok(tokens.includes("--shadow-float"));
  // A shadow may take its color from another of the look's variables, as
  // --shade: read that variable's own colors in its place.
  const declared = new Map(
    [...tokens.matchAll(/(--[\w-]+):([^;]*);/g)].map((m) => [m[1], m[2]]),
  );
  const resolved = (value, depth = 0) =>
    value.replace(/var\(\s*(--[\w-]+)\s*\)/g, (whole, name) =>
      declared.has(name) && depth < 4
        ? resolved(declared.get(name), depth + 1)
        : whole,
    );
  assert.ok(resolved("var(--shade)").includes("rgb("));
  for (const [, name, value] of tokens.matchAll(/(--shadow-[\w-]+):([^;]*);/g))
    for (const rgb of colors(resolved(value)))
      assert.ok(!green(rgb), `${name} ${JSON.stringify(rgb)}`);
  // The theme's own shade, set from appearance.ts, is checked by the test
  // of shadowTint: never green.
  // Elsewhere a shadow either takes a token the look sets (its fallback is
  // the old look's) or names no green of its own.
  const set = new Set(
    [...tokens.matchAll(/(--shadow-[\w-]+):/g)].map((m) => m[1]),
  );
  const files = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? files(new URL(`${entry.name}/`, dir))
        : entry.name.endsWith(".css")
          ? [new URL(entry.name, dir)]
          : [],
    );
  for (const file of files(new URL("../src/", import.meta.url))) {
    const css = readFileSync(file, "utf8");
    for (const [, value] of css.matchAll(/box-shadow:([^;]*);/g)) {
      const own = value.replace(
        /var\(\s*(--shadow-[\w-]+)\s*,((?:[^()]|\([^()]*\))*)\)/g,
        (whole, name) => {
          assert.ok(set.has(name), `${file.pathname}: ${name} isn't set`);
          return "";
        },
      );
      for (const rgb of colors(own))
        assert.ok(!green(rgb), `${file.pathname}: ${value.trim()}`);
    }
  }
});

test("the open thread's passage keeps its words at 4.5:1 in every theme, and its marker is never green", () => {
  const { commentInk, sheetColor, COMMENT_MARK_ACTIVE } = appearance;
  // The share of the marker the CSS paints: the open thread's strength
  // (commentHighlight.css) times the margin's factor (commentsMargin.css).
  const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
  const active = +read("../src/commentHighlight.css").match(
    /--comment-mark-active:\s*([\d.]+)%/,
  )[1];
  const factor = +read("../src/ui/commentsMargin.css").match(
    /var\(--comment-ink[^)]*\)\s*calc\(var\(--comment-mark\)\s*\*\s*([\d.]+)\)/,
  )[1];
  assert.ok(Math.abs(COMMENT_MARK_ACTIVE - (active / 100) * factor) < 1e-9);
  const variants = [
    ...BUILT_IN_THEMES.flatMap((t) => [t.light, t.dark]),
    // Custom pages: pure white, black, cool, pink, green, mid grey.
    { canvas: "#ffffff", accent: "#ffff00" },
    { canvas: "#000000", accent: "#0000ff" },
    { canvas: "#002b36", accent: "#b58900" },
    { canvas: "#ffe0f0", accent: "#ff00aa" },
    { canvas: "#e8f5e9", accent: "#2e7d32" },
    { canvas: "#808080", accent: "#808080" },
    // Dark green pages, toward which the marker is taken.
    { canvas: "#005500", accent: "#aabbcc" },
    { canvas: "#0b2a12", accent: "#88cc99" },
    { canvas: "#103b1e", accent: "#f0e0a0" },
    { canvas: "#002200", accent: "#ffffff" },
  ];
  for (const variant of variants) {
    const p = variantPalette(variant);
    const name = `${variant.canvas} ${variant.accent}`;
    const sheet = color.parseColor(sheetColor(p));
    const ink = color.parseColor(commentInk(p));
    const painted = color.mix(sheet, ink, COMMENT_MARK_ACTIVE);
    assert.ok(
      color.contrast(color.parseColor(p.text), painted) >= 4.5,
      `${name} text on the open passage`,
    );
    const { C, h } = color.rgbToOklch(ink);
    assert.ok(C < 0.004 || h < 100 || h > 175, `${name} marker ${h}`);
  }
});

test("only a custom theme the writer worked on counts as worked on", () => {
  const workedOn = (custom, theme = "margin") => isWorkedOn({ theme, custom });
  const { custom } = defaultAppearance();
  assert.equal(workedOn(custom), false);
  assert.equal(workedOn({ ...custom, label: "Renamed" }), false);
  assert.equal(
    workedOn({ ...custom, light: { ...custom.light, accent: "#224466" } }),
    true,
  );
  // As saved by a workspace from before Faden's own colors changed.
  const old = sanitizeAppearance({
    custom: {
      id: "custom",
      label: "Custom",
      light: { canvas: "#fcfbf8", accent: "#42694a", colors: {} },
      dark: { canvas: "#1b1d1a", accent: "#8fbf98", colors: {} },
    },
  }).custom;
  assert.equal(workedOn(old), false);
  // In use, the old colors are the writer's choice; today's can be had again.
  assert.equal(workedOn(old, "custom"), true);
  assert.equal(workedOn(custom, "custom"), false);
  // Made with Customize, or changed in any color: its base is gone.
  assert.equal(workedOn({ ...old, label: "Faden custom" }), true);
  for (const scheme of ["light", "dark"])
    for (const change of [
      { canvas: "#ffffff" },
      { accent: "#224466" },
      { colors: { text: "#000000" } },
    ])
      assert.equal(
        workedOn({ ...old, [scheme]: { ...old[scheme], ...change } }),
        true,
      );
});
