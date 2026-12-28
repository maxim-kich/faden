import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const source = ts.transpileModule(
  readFileSync(new URL("../src/wordCount.ts", import.meta.url), "utf8"),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022,
    },
  },
).outputText;
const { countWords } = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
);

test("word count ignores Markdown syntax and link destinations", () => {
  for (const [markdown, words] of [
    ["", 0],
    ["# Opening\n\n- one\n- two", 3],
    ["Some **bold** and _italic_ words.", 5],
    ["Read [the notes](../Research/Notes.md).", 3],
    ["> A quoted line\n>\n> - nested item", 5],
    ["1. First\n2) Second", 2],
    ["---\n\n***", 0],
    ["snake_case stays one word", 4],
    ["|a|b|\n|-|-|\n|x|y|", 4],
    ["```js\nconst n = 1;\n```", 3],
    ["See [[Research/Notes|the notes]] and <https://example.com>.", 4],
    ["It cost $20 — really.", 4],
    // As the visual editor writes text that starts like a mark.
    ["1986\\. A year\n\n\\- one\n\n\\# two\n\n\\---", 5],
    ["&#32;   Indented words\n\n&#9;too", 3],
  ])
    assert.equal(countWords(markdown), words, JSON.stringify(markdown));
});

test("word count stays right when the same or a changed text is counted again", () => {
  // The count of the last text is remembered; a changed text is recounted.
  const text = "Words: ünïcode, 2024, émigré — and 日本語 too. ".repeat(500);
  assert.equal(countWords(text), 3500);
  assert.equal(countWords(text), 3500);
  assert.equal(countWords(`${text} one more`), 3502);
  assert.equal(countWords(text), 3500);
  assert.equal(countWords(""), 0);
});
