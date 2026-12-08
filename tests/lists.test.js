import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const { linesAreList } = await loadTs("core/lists.ts");

const text = "Intro\n\n1. First item\n2. Second\n\n- Bullet\n> 3. Quoted\n";
const at = (s) => text.indexOf(s);

test("a caret in a numbered item is a numbered list, not a bullet list", () => {
  assert.equal(
    linesAreList(text, at("First"), at("First"), "orderedList"),
    true,
  );
  assert.equal(
    linesAreList(text, at("First"), at("First"), "bulletList"),
    false,
  );
});

test("a selection across items counts every line with text it touches", () => {
  assert.equal(
    linesAreList(text, at("First"), at("Second") + 2, "orderedList"),
    true,
  );
  assert.equal(
    linesAreList(text, at("Second"), at("Bullet"), "orderedList"),
    false,
  );
  assert.equal(
    linesAreList(text, at("Intro"), at("First"), "orderedList"),
    false,
  );
});

test("markers count after indentation and quote marks", () => {
  assert.equal(
    linesAreList(text, at("Quoted"), at("Quoted"), "orderedList"),
    true,
  );
  assert.equal(linesAreList("  * Inner", 4, 4, "bulletList"), true);
  assert.equal(linesAreList("a\r\n- b\r\n", 5, 5, "bulletList"), true);
});

test("an empty line is no list", () => {
  assert.equal(linesAreList("\n\n", 1, 1, "bulletList"), false);
});
