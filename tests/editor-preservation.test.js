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
    "1986\\. A year\n\n\\# x\n\n\\- x\n\n\\---",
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

/** Pieces of a document as JSON, for what is typed or pasted on the page. */
const paragraph = (...lines) => ({
  type: "paragraph",
  content: lines.flatMap((text, i) => [
    ...(i ? [{ type: "hardBreak" }] : []),
    { type: "text", text },
  ]),
});
const list = (type, ...content) => ({
  type,
  content: [{ type: "listItem", content }],
});
const { escapeLineStarts, withoutLineEscapes } =
  await loadTs("core/lineStarts.ts");

test("text that starts like a Markdown mark stays text", async (t) => {
  const { editor, read, write } = await switching(t);
  const page = (...content) =>
    editor.schema.nodeFromJSON({ type: "doc", content });
  const stays = (doc, markdown) => {
    assert.equal(write(doc), markdown);
    assert.ok(read(markdown).eq(doc), `${markdown} -> ${read(markdown)}`);
    assert.equal(write(read(markdown)), markdown);
    assert.equal(sourceOnlyReason(markdown), undefined, markdown);
  };
  for (const [text, first, second = first] of [
    ["1. a", "1\\. a"],
    ["# x", "\\# x"],
    ["###### x", "\\###### x"],
    ["#", "\\#"],
    ["- x", "\\- x"],
    ["+ x", "\\+ x"],
    ["-", "\\-"],
    ["---", "\\---"],
    ["- - -", "\\- - -"],
    ["  - x", "  \\- x"],
    // Marks only at the start of a paragraph, or only below other text.
    ["1986. A year", "1986\\. A year", "1986. A year"],
    ["12) x", "12\\) x", "12) x"],
    ["1986.", "1986\\.", "1986."],
    ["    x", "&#32;   x", null],
    ["\tx", "&#9;x", null],
    ["--", "--", "\\--"],
    ["=", "=", "\\="],
    ["===", "===", "\\==="],
    ["|---|", "|---|", "\\|---|"],
    // Escaped as before.
    ["* x", "\\* x"],
    ["> x", "&gt; x"],
    ["```", "\\`\\`\\`"],
    ["~~~", "\\~\\~\\~"],
    // No marks: no signs.
    ...[
      "Mr. Smith",
      "3.5 km",
      "1986.A",
      "-5 degrees",
      "+1",
      "–",
      "— x",
      "#hashtag",
      "####### x",
      "1234567890. x",
      "| a | b |",
      ":-)",
      "= x",
      "a - b # c 1. d",
    ].map((text) => [text, text]),
  ]) {
    stays(page(paragraph(text)), first);
    stays(
      page({ type: "blockquote", content: [paragraph(text)] }),
      `> ${first}`,
    );
    if (second !== null) stays(page(paragraph("a", text)), `a  \n${second}`);
  }
  // In a list, a line of an item could also end it.
  stays(page(list("bulletList", paragraph("- x"))), "- \\- x");
  stays(page(list("bulletList", paragraph("--"))), "- \\--");
  stays(
    page(list("orderedList", paragraph("a", "1986. b"))),
    "1. a  \n1986\\. b",
  );
  stays(
    page(list("bulletList", paragraph("a"), paragraph("b", "- c"))),
    "- a\n\n  b  \n  \\- c",
  );
  // Two lines like a table's, and text with a style.
  stays(page(paragraph("a | b", "--- | ---")), "a | b  \n\\--- | ---");
  // As the page has always read and written a number behind a bullet.
  stays(page(list("bulletList", paragraph("1986. A year"))), "- 1986. A year");
  stays(
    page(
      list("bulletList", paragraph("1. a"), list("bulletList", paragraph("b"))),
    ),
    "- 1\\. a\n  - b",
  );
});

test("any text is read again as it was written, with escapes only where it needs them", async (t) => {
  const { editor, read, write } = await switching(t);
  // The same texts in every run.
  let seed = 205;
  const random = (n) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 8) % n;
  };
  const pick = (from) => from[random(from.length)];
  const START = [
    ...["1.", "1986.", "7)", "#", "##", "#tag", "-", "+", "--", "---", "==="],
    ...[
      "=",
      ":--",
      ":-:",
      "|---|",
      "|",
      "*",
      "**",
      "_",
      ">",
      "`",
      "```",
      "~~~",
    ],
    ...["&", "<b>", "[a]", "Mr.", "3.5", "-5", "–", "a", "Word", "\\", "!"],
  ];
  const line = () =>
    [
      pick(["", "", "", "", "    ", "\t"]) + pick(START),
      ...Array.from({ length: random(3) }, () =>
        pick([...START, "word", "and", "so."]),
      ),
    ].join(" ");
  const text = (breaks = [0, 0, 1, 2, 6]) =>
    paragraph(
      line(),
      // Behind a line break, indentation is only space. A line of Markdown
      // can also go on in the next without one.
      ...Array.from({ length: pick(breaks) }, () => line().trimStart()).reduce(
        (lines, next) =>
          random(3) || !lines.length
            ? [...lines, next]
            : [...lines.slice(0, -1), `${lines.at(-1)}\n${next}`],
        [],
      ),
    );
  // A third line of a list item can end the list whatever is escaped: the
  // reader looks at the second one without its first two letters.
  const item = () => text([0, 0, 1]);
  const block = () =>
    pick([
      () => [text()],
      () => [{ type: "blockquote", content: [text(), text()] }],
      () => [list("bulletList", item()), paragraph("Between")],
      () => [list("orderedList", item(), item()), paragraph("Between")],
      () => [
        list("bulletList", item(), list("orderedList", item())),
        paragraph("Between"),
      ],
    ])();
  let escaped = 0;
  for (let i = 0; i < 3000; i++) {
    const doc = editor.schema.nodeFromJSON({
      type: "doc",
      content: [...block(), ...block()],
    });
    const markdown = write(doc);
    const back = read(markdown);
    assert.ok(back.eq(doc), `${doc}\n${markdown}\n${back}`);
    assert.equal(write(back), markdown);
    // Where it was read again as it was before, not a letter is different.
    const before = withoutLineEscapes(() => write(doc));
    if (read(before).eq(doc)) assert.equal(markdown, before);
    else escaped++;
  }
  assert.ok(escaped > 500 && escaped < 2900, `${escaped} needed escapes`);
});

test("a long paragraph costs no more per line than a short one", async () => {
  const { MarkdownManager } = await import("@tiptap/markdown");
  const { instance } = new MarkdownManager();
  /** The letters read again to write a paragraph of so many lines. */
  const cost = (count, line, place) => {
    let letters = 0;
    escapeLineStarts(Array(count).fill(line).join("  \n"), place, (text) => {
      letters += text.length;
      return instance.lexer(text);
    });
    return letters;
  };
  for (const line of ["1986. A year went by", "# x", "- x", "==="])
    for (const place of ["block", "later", { mark: "- ", alone: true }]) {
      const [short, long] = [100, 1000].map((n) => cost(n, line, place));
      assert.ok(short > 0, line);
      // Ten times the lines; a hundred times the letters if each line were
      // read with all that is above it.
      assert.ok(long < short * 12, `${line}: ${short}, then ${long}`);
    }
});
