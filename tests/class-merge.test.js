import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { twMerge } from "tailwind-merge";
import { loadTs } from "./load-ts.js";

const { merge } = await loadTs("lib/classMerge.ts");

/** Every word of the app's code: its classes, and much that isn't one. */
function words() {
  const src = new URL("../src/", import.meta.url);
  const found = new Set();
  for (const file of readdirSync(src, { recursive: true })) {
    if (!/\.tsx?$/.test(file) || file.endsWith("classMerge.ts")) continue;
    const code = readFileSync(new URL(file.replaceAll("\\", "/"), src), "utf8");
    for (const word of code.split(/[\s"`]+/)) if (word) found.add(word);
  }
  return [...found];
}

test("of any two classes in the app, the same one stays as by Tailwind's whole list", () => {
  // The whole list keeps one of two equal classes only if it knows it.
  const isOne = (word, known) => known(`${word} ${word}`) === word;
  const all = words();
  const classes = all.filter((word) => isOne(word, twMerge));
  assert.ok(classes.length > 300, `only ${classes.length} classes found`);
  const others = all.filter(
    (word) => !isOne(word, twMerge) && isOne(word, merge),
  );
  assert.deepEqual(others, [], "no class of Tailwind's");
  const wrong = [];
  for (const first of classes)
    for (const second of classes) {
      if (first === second) continue;
      const both = `${first} ${second}`;
      if (merge(both) !== twMerge(both))
        wrong.push(`${both}: ${merge(both)}, not ${twMerge(both)}`);
    }
  assert.deepEqual(wrong.slice(0, 20), [], `${wrong.length} pairs differ`);
});
