import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { loadTs } from "./load-ts.js";

async function richExtensions() {
  const compile = (file) => {
    const compiled = ts
      .transpileModule(readFileSync(file, "utf8"), {
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
        },
      })
      .outputText.replace(/from "([^"]+)"/g, (_, name) => {
        const local = name.startsWith("@/")
          ? new URL(`../src/${name.slice(2)}`, import.meta.url)
          : name.startsWith(".")
            ? new URL(name, file)
            : null;
        if (local) {
          const path = [".tsx", ".ts", ""]
            .map((ext) => new URL(local.href + ext))
            .find((url) => existsSync(url) && !/\/$/.test(url.pathname));
          return `from "${compile(path)}"`;
        }
        return `from ${JSON.stringify(import.meta.resolve(name))}`;
      });
    return `data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`;
  };
  return import(compile(new URL("../src/richExtensions.tsx", import.meta.url)));
}

test("safe clipboard HTML retains an image destination, alt text and title", async (t) => {
  // No resource loading is enabled. The copied fragment itself must contain
  // no img/src attributes, so even an attached clipboard preview cannot fetch.
  const dom = new JSDOM("<html><body></body></html>", {
    url: "http://localhost",
  });
  const globals = [
    "window",
    "document",
    "navigator",
    "HTMLElement",
    "Element",
    "Node",
    "DOMParser",
    "MutationObserver",
    "getComputedStyle",
  ];
  const previous = new Map(
    globals.map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  const editors = [];
  for (const key of globals)
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value:
        key === "getComputedStyle"
          ? dom.window.getComputedStyle.bind(dom.window)
          : dom.window[key],
    });
  t.after(() => {
    for (const editor of editors) editor.destroy();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    dom.window.close();
  });

  const { baseExtensions } = await richExtensions();
  const { Editor } = await import("@tiptap/core");
  const { DOMSerializer } = await import("@tiptap/pm/model");
  const original = new Editor({
    extensions: baseExtensions(),
    content: '![Author image](https://example.invalid/photo.png "Image title")',
    contentType: "markdown",
  });
  editors.push(original);
  const clipboard = document.createElement("div");
  clipboard.appendChild(
    DOMSerializer.fromSchema(original.schema).serializeFragment(
      original.state.doc.content,
    ),
  );
  assert.equal(clipboard.querySelector("img, [src]"), null);
  assert.equal(
    clipboard.querySelector("[data-image-src]")?.getAttribute("data-image-src"),
    "https://example.invalid/photo.png",
  );

  const pasted = new Editor({
    extensions: baseExtensions(),
    content: clipboard.innerHTML,
  });
  editors.push(pasted);
  assert.deepEqual(pasted.getJSON(), original.getJSON());
  assert.equal(pasted.getMarkdown(), original.getMarkdown());
});

/** The editor and the check a switch between the views makes, in jsdom. */
async function switching(t) {
  const dom = new JSDOM("<html><body></body></html>", {
    url: "http://localhost",
  });
  const globals = [
    "window",
    "document",
    "navigator",
    "HTMLElement",
    "Element",
    "Node",
    "DOMParser",
    "MutationObserver",
  ];
  const previous = new Map(
    globals.map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  for (const key of globals)
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: dom.window[key],
    });
  const { baseExtensions } = await richExtensions();
  const { Editor } = await import("@tiptap/core");
  const editor = new Editor({ extensions: baseExtensions() });
  t.after(() => {
    editor.destroy();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    dom.window.close();
  });
  const read = (markdown) =>
    editor.schema.nodeFromJSON(editor.markdown.parse(markdown));
  const write = (node) => editor.markdown.serialize(node.toJSON());
  return { editor, read, write };
}

const { sourceOnlyReason, markdownEquivalent } =
  await loadTs("markdownPolicy.ts");

test("plain prose typed in Markdown opens in the visual editor and survives a lossless round trip", async (t) => {
  const { read, write } = await switching(t);
  for (const prose of [
    "It cost $20.",
    "Between $5 and $10, or $5-$10.",
    "- Budget: $1,200\n- Rent: $800",
    "Tom & Jerry",
    "# R&D",
    "a < b, 5 > 3 -> done",
    "Tom &amp; Jerry &lt;3",
    "https://example.com/?a=1&b=2",
    "[TK] He said [sic] it.",
    "\\[TK\\] He said \\[sic\\] it.",
  ]) {
    assert.equal(sourceOnlyReason(prose), undefined, prose);
    const output = write(read(prose));
    assert.ok(markdownEquivalent(prose, output), `${prose} -> ${output}`);
    // What the visual editor wrote opens there again, after an edit in
    // Markdown.
    assert.equal(sourceOnlyReason(output), undefined, output);
    assert.equal(write(read(output)), output);
  }
  // Read as other words than they mean: these stay in Markdown.
  for (const kept of ["&copy; 2026", "Tom&nbsp;Jerry"])
    assert.equal(markdownEquivalent(kept, write(read(kept))), false, kept);
});

test("a paragraph that starts with a short word and a full stop is no list", async (t) => {
  const { read, write } = await switching(t);
  for (const prose of [
    "Mr. Smith came in.",
    "Dr. No",
    "So. What now?",
    "A. Smith went home.",
    "I. Introduction",
  ]) {
    assert.equal(read(prose).toString(), `doc(paragraph("${prose}"))`);
    assert.equal(write(read(prose)), prose);
  }
});

// In Markdown as a writer types it, and what the visual editor shows for it.
const STYLES = [
  ...[1, 2, 3, 4, 5, 6].map((n) => [
    `${"#".repeat(n)} Title`,
    'heading("Title")',
  ]),
  ["Title\n===", 'heading("Title")'],
  [
    "# A **b** *i* `c`",
    'heading("A ", bold("b"), " ", italic("i"), " ", code("c"))',
  ],
  [
    "* a\n* b",
    'bulletList(listItem(paragraph("a")), listItem(paragraph("b")))',
  ],
  [
    "3. a\n4. b",
    'orderedList(listItem(paragraph("a")), listItem(paragraph("b")))',
  ],
  [
    "- a\n  - b\n    - c\n- d",
    'bulletList(listItem(paragraph("a"), bulletList(listItem(paragraph("b"), bulletList(listItem(paragraph("c")))))), listItem(paragraph("d")))',
  ],
  [
    "1. a\n   - b\n   - c\n2. d",
    'orderedList(listItem(paragraph("a"), bulletList(listItem(paragraph("b")), listItem(paragraph("c")))), listItem(paragraph("d")))',
  ],
  [
    "- a\n  1. b\n     1. c",
    'bulletList(listItem(paragraph("a"), orderedList(listItem(paragraph("b"), orderedList(listItem(paragraph("c")))))))',
  ],
  [
    "1. a\n\n   more\n2. b",
    'orderedList(listItem(paragraph("a"), paragraph("more")), listItem(paragraph("b")))',
  ],
  [
    "1. a\n   ```js\n   x\n     y\n   ```",
    'orderedList(listItem(paragraph("a"), codeBlock("x\\n  y")))',
  ],
  [
    "- **a**: b\n- [c](d.md) *e*",
    'bulletList(listItem(paragraph(bold("a"), ": b")), listItem(paragraph(link("c"), " ", italic("e"))))',
  ],
  [
    "1. **a** b\n2. [c](d.md) *e*",
    'orderedList(listItem(paragraph(bold("a"), " b")), listItem(paragraph(link("c"), " ", italic("e"))))',
  ],
  [
    "> a\n>\n> - b\n> - c",
    'blockquote(paragraph("a"), bulletList(listItem(paragraph("b")), listItem(paragraph("c"))))',
  ],
  ["> a\n>\n> > b", 'blockquote(paragraph("a"), blockquote(paragraph("b")))'],
  [
    "- a\n\n  > b",
    'bulletList(listItem(paragraph("a"), blockquote(paragraph("b"))))',
  ],
  ["```js\nx\n\n  *y*\n```", 'codeBlock("x\\n\\n  *y*")'],
  ["`a*b*`", 'paragraph(code("a*b*"))'],
  ["__a__ _b_", 'paragraph(bold("a"), " ", italic("b"))'],
  ["***a*** ~~b~~", 'paragraph(bold(italic("a")), " ", strike("b"))'],
  [
    "**a *b* c** d",
    'paragraph(bold("a "), bold(italic("b")), bold(" c"), " d")',
  ],
  ["[**a** b](https://example.com)", 'paragraph(link(bold("a")), link(" b"))'],
  ["a  \nb", 'paragraph("a", hardBreak, "b")'],
];

test("every text style comes through the switch, from Markdown and back", async (t) => {
  const { read, write } = await switching(t);
  for (const [markdown, shown] of STYLES) {
    assert.equal(sourceOnlyReason(markdown), undefined, markdown);
    const page = read(markdown);
    assert.equal(page.toString(), `doc(${shown})`, markdown);
    const back = write(page);
    assert.ok(markdownEquivalent(markdown, back), `${markdown} -> ${back}`);
    // And again, after an edit on the usual page and one in Markdown.
    assert.ok(read(back).eq(page), `${markdown} -> ${back}`);
  }
  // All of them in one file.
  const all = STYLES.map(([markdown]) => markdown).join("\n\ntext\n\n");
  assert.ok(markdownEquivalent(all, write(read(all))));
  assert.ok(read(write(read(all))).eq(read(all)));
  // Nothing is renumbered unsaid: a list from 0 can't be written back.
  assert.equal(markdownEquivalent("0. a", write(read("0. a"))), false);
  // Checkboxes are Markdown's alone: such a file stays there.
  assert.match(sourceOnlyReason("- [ ] a\n- [x] b"), /^Task lists need/);
});
