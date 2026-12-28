import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// Keep these pure policy tests in the existing Node test suite without a TS
// runtime loader or a browser. Only this standalone module is transpiled.
const source = readFileSync(
  new URL("../src/markdownPolicy.ts", import.meta.url),
  "utf8",
);
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ES2022,
  },
}).outputText;
// A data module has no parent for resolving the package name.
const moduleSource = compiled.replace(
  'from "marked"',
  `from ${JSON.stringify(import.meta.resolve("marked"))}`,
);
const { sourceOnlyReason, markdownEquivalent } = await import(
  `data:text/javascript;base64,${Buffer.from(moduleSource).toString("base64")}`
);

test("ordinary Markdown permits rich editing and normalizes serializer spelling", () => {
  for (const markdown of [
    "Hello, world.",
    "# Heading\n\n**bold** and _italic_",
    "- one\n- two",
    "[A link](https://example.com)",
    "![alt](photo.png)",
    "|a|b|\n|:-|--:|\n|x|y|",
    "```tex\n$x$\n```",
    "`[[literal]]`",
    "Escaped footnote \\[^literal\\].",
    "It cost $20.",
    "Between $5 and $10, or $5-$10.",
    "A $ sign alone.",
  ])
    assert.equal(sourceOnlyReason(markdown), undefined, markdown);
  for (const [before, after] of [
    ["Hello\nworld.\n", "Hello world.\n\n"],
    ["**bold** and _italic_", "__bold__ and *italic*"],
    ["Heading\n=======", "# Heading"],
    ["- one\n- two", "* one\n\n* two\n"],
    ["```js\nconst n = 1;\n```", "~~~js\nconst n = 1;\n~~~"],
    ["|a|b|\n|:-|--:|\n|x|y|", "| a | b |\n| :--- | ---: |\n| x | y |"],
    ["a\\*b", "a*b"],
    ["Tom & Jerry < 5 > 3", "Tom &amp; Jerry &lt; 5 &gt; 3"],
    ["\\&amp;", "&amp;amp;"],
    ["[TK]", "\\[TK\\]"],
    ["[Well-known, no? 2nd “try”…]", "\\[Well-known, no? 2nd “try”…\\]"],
    ["literal \\[^note\\]", "literal \\[^note\\]\n\n"],
  ])
    assert.equal(
      markdownEquivalent(before, after),
      true,
      `${before} -> ${after}`,
    );
});

test("unsupported syntax stays in source even when marked treats it as text", () => {
  for (const markdown of [
    "<div>Content</div>",
    "Hello <span>world</span>",
    "[label][id]\n\n[id]: /target",
    "[id]: /target",
    "[^note]",
    "- [x] task",
    "$x$",
    "Inline $E = mc^2$ math.",
    "$$\nx\n$$",
    "\\(x\\)",
    "\\[x\\]",
    "\\[ \\frac{a}{b} \\]",
    "\\[ ab_1 \\]",
    "\\[ ab < cd \\]",
    "\\[ab + cd\\]",
    "\\[ab - cd\\]",
    "\\[abc/def\\]",
    "[[wiki]]",
    "{{template}}",
    "::: note\ncontent\n:::",
    "text {#anchor}",
    "==highlight==",
    "---\ntitle: hi\n---",
  ])
    assert.ok(sourceOnlyReason(markdown), markdown);
});

test("semantic differences and unknown syntax cannot pass a round trip", () => {
  for (const [before, after] of [
    ["[label](/one)", "[label](/two)"],
    ['[label](/one "one")', '[label](/one "two")'],
    ["![alt](one.png)", "![alt](two.png)"],
    ["![alt](one.png)", "![other](one.png)"],
    ["# Heading", "## Heading"],
    ["**bold**", "bold"],
    ["2. item", "1. item"],
    ["- item", "1. item"],
    ["a  \nb", "a\nb"],
    ["a\n\nb", "a b"],
    ["&lt;", "&amp;lt;"],
    ["&copy;", "&amp;copy;"],
    ["```js\na\n```", "```js\nb\n```"],
    ["```js\na\n```", "```ts\na\n```"],
    ["|a|b|\n|:-|--:|\n|x|y|", "|a|b|\n|:-|:--|\n|x|y|"],
    ["|a|b|\n|:-|--:|\n|x|y|", "|a|b|\n|:-|--:|\n|x|z|"],
    ["<b>safe</b>", "**safe**"],
    ["[label][id]\n\n[id]: /target", "[label](/target)"],
  ])
    assert.equal(
      markdownEquivalent(before, after),
      false,
      `${before} -> ${after}`,
    );
  assert.equal(markdownEquivalent("$unknown$", "$unknown$"), true);
});
