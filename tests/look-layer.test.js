// scripts/look-layer.mjs, run as the app's own build runs it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { preprocessCSS, resolveConfig } from "vite";

const file = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const config = await resolveConfig(
  { configFile: file("vite.config.ts"), logLevel: "error" },
  "build",
);
const built = async (css, name = "src/look.css") =>
  (await preprocessCSS(css, file(name), config)).code.replace(/\s+/g, " ");

test("the look's rules go into its layer, in their order", async () => {
  assert.equal(
    await built(
      ":root .a { color: red } .b { color: blue } @media print { .c { color: green } }",
    ),
    "@layer look { :root .a { color: red } .b { color: blue } } @media print { @layer look { .c { color: green } } }",
  );
});

test("rules in a layer already, and keyframes, stay as they are", async () => {
  for (const css of [
    "@layer components { .a { color: red } }",
    "@media print { @layer components { .a { color: red } } }",
    "@keyframes fade { from { opacity: 0 } }",
  ])
    assert.equal(await built(css), css);
});

test("!important stays outside, where a writer's own can win over it", async () => {
  assert.equal(
    (
      await built(
        ".a { color: red; height: 1px !important } .b { top: 0 !important }",
      )
    ).replaceAll(";", ""),
    ".a { height: 1px !important } @layer look { .a { color: red } } .b { top: 0 !important }",
  );
});

test("the look's layer is the last one, so it wins over Faden's others", () => {
  const css = readFileSync(file("src/theme.css"), "utf8");
  assert.equal(
    css.match(/@layer ([^;{]+);/)[1],
    "theme, base, components, utilities, look",
  );
});
