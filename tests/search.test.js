import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync(
  new URL("../src/search.ts", import.meta.url),
  "utf8",
);
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ES2022,
  },
}).outputText;
const {
  searchTerms,
  highlightSearchText,
  searchParagraphs,
  buildSearchSnippet,
  searchDocuments,
} = await import(
  `data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`
);

const doc = (id, title, markdown) => ({
  id,
  title,
  markdown,
  folder: "Drafts",
});

test("document search requires all literal query terms across title and body", () => {
  const docs = [
    doc("1", "Climate notes", "An ocean paragraph."),
    doc("2", "Climate", "Forests only."),
    doc("3", "Ocean", "A CLIMATE paragraph."),
  ];
  assert.deepEqual(searchTerms("  Ocean  CLIMATE ocean "), [
    "ocean",
    "climate",
  ]);
  assert.deepEqual(
    searchDocuments(docs, "climate ocean").map(({ doc }) => doc.id),
    ["1", "3"],
  );
  assert.deepEqual(searchDocuments(docs, "  "), []);
  assert.deepEqual(searchDocuments(docs, "[.*]"), []);
});

test("snippets pick the paragraph with the most matching terms and preserve short text", () => {
  const markdown =
    "Opening paragraph.\n\nOcean water.\n\nClimate affects the ocean.\n\nClosing.";
  assert.equal(
    buildSearchSnippet(markdown, ["climate", "ocean"]),
    "Climate affects the ocean.",
  );
  assert.equal(buildSearchSnippet(markdown, ["opening"]), "Opening paragraph.");
  assert.equal(buildSearchSnippet("", ["missing"]), "");
  assert.equal(
    searchDocuments([doc("1", "Only title", markdown)], "title")[0].snippet,
    "Opening paragraph.",
  );
});

test("long matching paragraphs show context and ellipses only where truncated", () => {
  const middle =
    `${"Before words ".repeat(30)}needle appears ${"after words ".repeat(30)}`.trim();
  const snippet = buildSearchSnippet(middle, ["needle"]);
  assert.ok(snippet.startsWith("…"));
  assert.ok(snippet.endsWith("…"));
  assert.ok(snippet.includes("needle appears"));
  assert.ok(snippet.length <= 182);
  assert.match(snippet, /^…(?:Before|words) /);
  const start = buildSearchSnippet(`needle ${"following words ".repeat(30)}`, [
    "needle",
  ]);
  assert.ok(!start.startsWith("…"));
  assert.ok(start.endsWith("…"));
  const end = buildSearchSnippet(`${"previous words ".repeat(30)}needle`, [
    "needle",
  ]);
  assert.ok(end.startsWith("…"));
  assert.ok(!end.endsWith("…"));
});

test("presentation removes block markers without changing canonical Markdown", () => {
  const markdown =
    "# Heading\n\n> A quoted paragraph.\n\n- [x] Finished task.\n\n```js\nconst value = 1;\n```";
  assert.deepEqual(searchParagraphs(markdown), [
    "Heading",
    "A quoted paragraph.",
    "Finished task.",
    "const value = 1;",
  ]);
  const original = doc("1", "Example", markdown);
  searchDocuments([original], "quoted");
  assert.equal(original.markdown, markdown);
});

test("highlight parts preserve text and treat markup and regex syntax literally", () => {
  const text = "<script> C++ and [.*] c++ </script>";
  const parts = highlightSearchText(text, ["c++", "[.*]"]);
  assert.equal(parts.map(({ text }) => text).join(""), text);
  assert.deepEqual(
    parts.filter(({ match }) => match).map(({ text }) => text),
    ["C++", "[.*]", "c++"],
  );
  assert.deepEqual(
    highlightSearchText("Oceanic ocean", ["ocean", "oceanic"])
      .filter(({ match }) => match)
      .map(({ text }) => text),
    ["Oceanic", "ocean"],
  );
  assert.deepEqual(highlightSearchText("unchanged", []), [
    { text: "unchanged", match: false },
  ]);
});
