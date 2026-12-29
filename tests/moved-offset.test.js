import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const { movedOffset } = await loadTs("core/movedOffset.ts");
/** The caret is the `|` in `before`; the result is shown the same way. */
const moved = (before, after) => {
  const at = movedOffset(before.replace("|", ""), after, before.indexOf("|"));
  return `${after.slice(0, at)}|${after.slice(at)}`;
};

test("a caret stays at its words when the text around them changed elsewhere", () => {
  assert.equal(moved("One |two.", "One two. Three."), "One |two. Three.");
  assert.equal(moved("One |two.", "Zero. One two."), "Zero. One |two.");
  assert.equal(moved("One old|er two.", "One new two."), "One new| two.");
  assert.equal(moved("|One.", "One. Two."), "|One. Two.");
});

test("a caret at the end stays at the end", () => {
  assert.equal(moved("One.|", "One. Two."), "One. Two.|");
  assert.equal(moved("One.|\n", "One.\n\nTwo.\n"), "One.\n\nTwo.\n|");
  assert.equal(moved("|", "One."), "One.|");
  assert.equal(moved("One.|", ""), "|");
});
