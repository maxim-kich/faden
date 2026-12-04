import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = ts.transpileModule(
  readFileSync(new URL("../src/settingsPatch.ts", import.meta.url), "utf8"),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022,
    },
  },
).outputText;
const { settingsDiff, applySettingsPatch, isEmptyPatch } = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
);

const appearance = {
  mode: "system",
  theme: "margin",
  css: "",
  cssEnabled: true,
  lineHeight: 1.85,
};
const settings = (over = {}, appearanceOver = {}) => ({
  context: "",
  style: "",
  instructions: "",
  language: "",
  openToLibrary: false,
  fontSize: 20,
  appearance: { ...appearance, ...appearanceOver },
  ...over,
});

test("a diff holds only the fields the dialog changed", () => {
  const patch = settingsDiff(
    settings(),
    settings({ fontSize: 22 }, { theme: "ocean" }),
  );
  assert.deepEqual(patch, {
    settings: { fontSize: 22 },
    appearance: { theme: "ocean" },
  });
  assert.equal(isEmptyPatch(settingsDiff(settings(), settings())), true);
});

test("a patch keeps settings that changed elsewhere meanwhile", () => {
  // The dialog changed the theme; a restore changed context, size and CSS.
  const patch = settingsDiff(settings(), settings({}, { theme: "iris" }));
  const restored = settings(
    { context: "Restored", fontSize: 24 },
    { css: ".a{}", theme: "ember" },
  );
  const result = applySettingsPatch(restored, patch, appearance);
  assert.equal(result.context, "Restored");
  assert.equal(result.fontSize, 24);
  assert.equal(result.appearance.css, ".a{}");
  assert.equal(result.appearance.theme, "iris");
});

test("settings without appearance take the fallback before patching", () => {
  const { appearance: _, ...old } = settings();
  const result = applySettingsPatch(
    old,
    { settings: {}, appearance: { mode: "dark" } },
    appearance,
  );
  assert.equal(result.appearance.mode, "dark");
  assert.equal(result.appearance.theme, "margin");
});
