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
  // Only empty paragraphs, then text.
  assert.equal(moved("\n\n|&nbsp;", "One."), "One.|");
  assert.equal(moved("One.|", ""), "|");
});

test("a caret whose paragraph was removed goes to the end of the one before", () => {
  const text = "First one.\n\nSecond| here.\n\nThird, last.\n";
  assert.equal(
    moved(text, "First one.\n\nThird, last.\n"),
    "First one.|\n\nThird, last.\n",
  );
  // Wherever in it the caret was, also where the next begins the same way.
  for (const caret of ["|Then a.", "Then| a.", "Then a|.", "Then a.|"])
    assert.equal(
      moved(`One.\n\n${caret}\n\nThen b.\n`, "One.\n\nThen b.\n"),
      "One.|\n\nThen b.\n",
    );
  // The last one, two at once, an item of a list, Windows line ends.
  assert.equal(moved("One.\n\nTwo.|\n", "One.\n"), "One.|\n");
  assert.equal(moved("One.\n\nTwo.\n\nThr|ee.\n", "One.\n"), "One.|\n");
  assert.equal(moved("- a\n- b|b\n- c\n", "- a\n- c\n"), "- a|\n- c\n");
  assert.equal(
    moved("One.\r\n\r\nT|wo.\r\n\r\nThree.\r\n", "One.\r\n\r\nThree.\r\n"),
    "One.|\r\n\r\nThree.\r\n",
  );
  // The writer there went on in the paragraph before.
  assert.equal(
    moved(text, "First one. And more.\n\nThird, last.\n"),
    "First one. And more.|\n\nThird, last.\n",
  );
});

test("a caret whose paragraph was removed goes to the start if none is before", () => {
  assert.equal(moved("On|e.\n\nTwo.\n", "Two.\n"), "|Two.\n");
  assert.equal(moved("On|e.\n\nTwo.\n", ""), "|");
  // Emptied, not removed: an empty paragraph has no words to go to.
  assert.equal(
    moved("On|e.\n\n\n\nTwo.", "\n\n&nbsp;\n\nTwo."),
    "\n\n&nbsp;\n\n|Two.",
  );
});

test("a caret in a paragraph that is still there stays in it", () => {
  // Others removed around it.
  assert.equal(
    moved("One.\n\nTwo.\n\nThr|ee.\n\nFour.\n", "One.\n\nThree.\n"),
    "One.\n\nThr|ee.\n",
  );
  // Joined to the one before, and split.
  assert.equal(moved("One.\n\nTw|o.\n", "One. Two.\n"), "One. Tw|o.\n");
  assert.equal(moved("One. Tw|o.\n", "One.\n\nTwo.\n"), "One.\n\nTw|o.\n");
  // Reworded, with the next one removed.
  assert.equal(
    moved("One.\n\nA lon|g road.\n\nThree.\n", "One.\n\nA very long road.\n"),
    "One.\n\nA very lon|g road.\n",
  );
  // On an empty line below it.
  assert.equal(
    moved("One.\n|\nTwo.\n", "0.\n\nOne.\n\nTwo.\n"),
    "0.\n\nOne.\n|\nTwo.\n",
  );
});

test("a caret on an empty line above the text stays in the text when those lines go", () => {
  const text = "One.\n\nTwo.";
  for (const caret of ["|\n\n", "\n|\n", "\n\n|"])
    assert.equal(moved(caret + text, text), `|${text}`);
  // While they are there, it stays on its line.
  assert.equal(
    moved(`\n|\n${text}`, `\n\n${text} Three.`),
    `\n|\n${text} Three.`,
  );
});

test("a caret always lands inside the new text", () => {
  // The same texts each time: a small generator of its own.
  let seed = 1;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const lines = [
    "",
    "",
    "",
    "&nbsp;",
    " ",
    "One.",
    "One more.",
    "- a",
    "Two.\r",
  ];
  const some = () =>
    Array.from({ length: random(7) }, () => lines[random(lines.length)]);
  for (let i = 0; i < 20000; i++) {
    const old = some();
    const now = random(2) ? some() : [...old];
    now.splice(
      random(now.length + 1),
      random(3),
      ...some().slice(0, random(3)),
    );
    const [before, after] = [old.join("\n"), now.join("\n")];
    for (let offset = 0; offset <= before.length; offset++) {
      const at = movedOffset(before, after, offset);
      assert.ok(
        Number.isInteger(at) && at >= 0 && at <= after.length,
        JSON.stringify({ before, after, offset, at }),
      );
    }
  }
});
