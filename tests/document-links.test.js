import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";
const {
  documentPath,
  resolveDocumentLink,
  relativeDocumentLink,
  rewriteDocumentLinks,
  incomingLinks,
  isExternalLink,
  allowedLinkScheme,
  webAddress,
} = await loadTs("documentLinks.ts");
const doc = (id, title, folder = "", markdown = "") => ({
  id,
  title,
  folder,
  markdown,
  updated: "2026-11-17T00:00:00Z",
  comments: [],
  proposals: [],
  translations: {},
  chat: [],
});
test("portable relative paths resolve between folders, Unicode names, spaces and anchors", () => {
  const a = doc("a", "Chapter 1", "Drafts"),
    b = doc("b", "Café notes", "Sources");
  assert.equal(documentPath(a), "Drafts/Chapter 1.md");
  assert.equal(relativeDocumentLink(a, b), "../Sources/Caf%C3%A9%20notes.md");
  assert.equal(
    resolveDocumentLink(relativeDocumentLink(a, b) + "#evidence", a, [a, b]),
    b,
  );
  assert.equal(resolveDocumentLink("#intro", a, [a, b]), a);
  assert.equal(
    resolveDocumentLink("https://example.com/x.md", a, [a, b]),
    null,
  );
  assert.equal(
    resolveDocumentLink("../../Sources/Café notes.md", a, [a, b]),
    null,
  );
});
test("ambiguous and missing links are not silently attached to a file", () => {
  const a = doc("a", "Draft"),
    b = doc("b", "Notes"),
    c = doc("c", "NOTES");
  assert.equal(resolveDocumentLink("notes.md", a, [a, b, c]), null);
  assert.equal(resolveDocumentLink("Notes.md", a, [a, b, c]), b);
  assert.equal(resolveDocumentLink("Missing.md", a, [a, b]), null);
});
test("renaming and moving a file maintains incoming and outgoing references without touching code or metadata", () => {
  const a = doc(
    "a",
    "Draft",
    "Drafts",
    "[Notes](../Notes.md#fact)\n\n`[Notes](../Notes.md)`\n\n```md\n[Notes](../Notes.md)\n```\n",
  );
  const b = doc("b", "Notes", "", "[Draft](Drafts/Draft.md)");
  const moved = { ...b, title: "Research notes", folder: "Sources" };
  const result = rewriteDocumentLinks([a, b], b, moved);
  assert.equal(
    result[0].markdown,
    "[Notes](../Sources/Research%20notes.md#fact)\n\n`[Notes](../Notes.md)`\n\n```md\n[Notes](../Notes.md)\n```\n",
  );
  assert.equal(result[1].markdown, "[Draft](../Drafts/Draft.md)");
  assert.equal(result[1].folder, "Sources");
  assert.equal(result[0].comments, a.comments);
  assert.equal(a.markdown.includes("../Sources"), false);
  assert.equal(result[0].revisions[0].markdown, a.markdown);
});

test("rename keeps exact BOM and mixed line endings, including reference-style links", () => {
  const a = doc(
    "a",
    "Draft",
    "",
    "\ufeff# Draft\r\n\r\n[notes][n]\n\n[n]: Notes.md\r\n",
  );
  const b = doc("b", "Notes");
  const result = rewriteDocumentLinks([a, b], b, { ...b, title: "Details" });
  assert.equal(
    result[0].markdown,
    "\ufeff# Draft\r\n\r\n[notes][n]\n\n[n]: Details.md\r\n",
  );
  assert.equal(
    rewriteDocumentLinks([a, b], b, {
      ...b,
      title: "Other",
      folder: "Sources",
    })[1].markdown,
    "",
  );
});

test("renames update links in containers but preserve nested indented code examples", () => {
  const markdown =
    "- Read [notes](Notes.md).\n\n      [notes](Notes.md)\n\n> Read [notes](Notes.md).\n>\n>     [notes](Notes.md)\n";
  const a = doc("a", "Draft", "", markdown),
    b = doc("b", "Notes");
  const result = rewriteDocumentLinks([a, b], b, { ...b, title: "Evidence" });
  assert.equal(
    result[0].markdown,
    "- Read [notes](Evidence.md).\n\n      [notes](Notes.md)\n\n> Read [notes](Evidence.md).\n>\n>     [notes](Notes.md)\n",
  );
});

test("incoming links find Markdown links and wikilinks but ignore code", () => {
  const target = doc("t", "Notes", "Research");
  const docs = [
    target,
    doc("a", "Draft", "", "See [notes](Research/Notes.md)."),
    doc("b", "Outline", "", "Also [[Research/Notes]]."),
    doc(
      "c",
      "Example",
      "",
      "`[notes](Research/Notes.md)`\n\n```\n[[Research/Notes]]\n```",
    ),
    doc("d", "Other", "Research", "- A list with [the notes](Notes.md)"),
  ];
  assert.deepEqual(
    incomingLinks(target, docs).map((d) => d.id),
    ["a", "b", "d"],
  );
});

test("web and email addresses open outside the app", () => {
  for (const href of ["https://fdn.md", "HTTP://a.b", "mailto:a@b.c"])
    assert.equal(isExternalLink(href), true, href);
  for (const href of [
    "Notes.md",
    "../Book/A.md",
    "#top",
    "ftp://a.b",
    "//a.b",
    "tel:+123",
    " https://fdn.md",
    "",
  ])
    assert.equal(isExternalLink(href), false, href);
});

test("links may use no scheme, or https, http or mailto", () => {
  for (const value of [
    "Notes.md",
    "../Book/A.md",
    "#top",
    "https://fdn.md",
    "http://a.b",
    "MAILTO:a@b.c",
    "",
    // The dialog trims the address first; untrimmed, a leading space hides
    // the scheme.
    " javascript:alert(1)",
  ])
    assert.equal(allowedLinkScheme(value), true, value);
  for (const value of [
    "javascript:alert(1)",
    "data:text/html,x",
    "file:///notes.md",
    "ftp://a.b",
    "faden://app",
    "tel:+123",
  ])
    assert.equal(allowedLinkScheme(value), false, value);
});

test("a typed web address is known without its https://, and a file name isn't taken for one", () => {
  for (const [typed, address] of [
    ["example.com", "https://example.com"],
    [" www.example.co.uk/a?b=1 ", "https://www.example.co.uk/a?b=1"],
    ["http://example.com", "http://example.com"],
    ["mailto:me@example.com", "mailto:me@example.com"],
    ["Notes.md", null],
    ["../Plans/Outline.md", null],
    ["me@example.com", null],
    ["the red door", null],
    ["Chapter 2.5", null],
    ["Mr. Smith", null],
    ["https://", null],
    ["javascript:alert(1)", null],
    ["", null],
  ])
    assert.equal(webAddress(typed), address, typed);
});
