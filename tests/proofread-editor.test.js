// A proofread's edits made in the visual editor (src/ui/proofreadPlaces.ts),
// with the real editor in jsdom: plain text typed in place, Markdown syntax
// read anew for its block, all as one undo step, and nothing at all when an
// edit can't be placed exactly.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import ts from "typescript";

const compiled = new Map();
function compile(file) {
  if (compiled.has(file.href)) return compiled.get(file.href);
  const source = ts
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
  const url = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
  compiled.set(file.href, url);
  return url;
}
const load = (path) =>
  import(compile(new URL(`../src/${path}`, import.meta.url)));

async function setup(t) {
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
  for (const key of globals)
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value:
        key === "getComputedStyle"
          ? dom.window.getComputedStyle.bind(dom.window)
          : dom.window[key],
    });
  const editors = [];
  t.after(() => {
    for (const editor of editors) editor.destroy();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    dom.window.close();
  });
  const { baseExtensions } = await load("richExtensions.tsx");
  const places = await load("ui/proofreadPlaces.ts");
  const { Editor } = await import("@tiptap/core");
  const { default: UniqueID } = await import("@tiptap/extension-unique-id");
  const open = (markdown) => {
    // Every block gets its id from the start, as a saved file has them.
    const parser = new Editor({
      extensions: baseExtensions(),
      content: markdown,
      contentType: "markdown",
    });
    let n = 0;
    const withIds = (node) => ({
      ...node,
      ...(["paragraph", "heading", "codeBlock"].includes(node.type)
        ? { attrs: { ...node.attrs, id: `block-${++n}` } }
        : {}),
      ...(node.content ? { content: node.content.map(withIds) } : {}),
    });
    const json = withIds(parser.getJSON());
    parser.destroy();
    const editor = new Editor({
      extensions: [
        ...baseExtensions(),
        UniqueID.configure({ types: ["paragraph", "heading", "codeBlock"] }),
      ],
      content: json,
    });
    editors.push(editor);
    return editor;
  };
  return { open, ...places };
}

const markdownOf = (editor) => editor.markdown.serialize(editor.getJSON());
/** The change that puts `insert` in place of the `nth` `find`. */
function at(markdown, find, insert, nth = 0) {
  let from = -1;
  for (let i = 0; i <= nth; i++) from = markdown.indexOf(find, from + 1);
  assert.ok(from >= 0, `“${find}” is in the text`);
  return { from, to: from + find.length, insert };
}
const ids = (editor) => {
  const found = [];
  editor.state.doc.descendants((node) => {
    if (node.attrs.id) found.push(node.attrs.id);
  });
  return found;
};

function check(editor, applyInEditor, changesFor, expected) {
  const before = markdownOf(editor);
  const changes = changesFor(before);
  assert.ok(applyInEditor(editor, before, changes), "the edits are made");
  // The editor keeps an empty paragraph after a table, as after typing.
  assert.equal(markdownOf(editor).trimEnd(), expected.trimEnd());
  editor.commands.undo();
  assert.equal(
    markdownOf(editor).trimEnd(),
    before.trimEnd(),
    "one undo takes them all back",
  );
}

test("plain fixes and a syntax fix in paragraphs: one step, block ids kept", async (t) => {
  const { open, applyInEditor } = await setup(t);
  const editor = open(
    "First teh para.\n\nThe important words here.\n\nLast teh one.",
  );
  const before = ids(editor);
  check(
    editor,
    applyInEditor,
    (md) => [
      at(md, "teh", "the"),
      { ...at(md, "important", "**"), to: at(md, "important", "").from },
      {
        from: at(md, "important", "").to,
        to: at(md, "important", "").to,
        insert: "**",
      },
      at(md, "teh", "the", 1),
    ],
    "First the para.\n\nThe **important** words here.\n\nLast the one.",
  );
  assert.deepEqual(ids(editor), before);
});

test("in lists, a quote and a table", async (t) => {
  const { open, applyInEditor } = await setup(t);
  const list = open("Intro.\n\n- one teh item\n- two\n  1. nested teh\n\nEnd.");
  check(
    list,
    applyInEditor,
    (md) => [at(md, "teh", "the"), at(md, "teh", "the", 1)],
    "Intro.\n\n- one the item\n- two\n  1. nested the\n\nEnd.",
  );
  // A syntax fix inside a list item reads the list anew.
  check(
    list,
    applyInEditor,
    (md) => [at(md, "two", "*two*")],
    "Intro.\n\n- one teh item\n- *two*\n  1. nested teh\n\nEnd.",
  );

  const quote = open("> A quote with teh slip.\n> And more.\n\nAfter.");
  check(
    quote,
    applyInEditor,
    (md) => [at(md, "teh", "the")],
    markdownOf(quote).replace("teh", "the"),
  );
  check(
    quote,
    applyInEditor,
    (md) => [at(md, "slip", "**slip**")],
    markdownOf(quote).replace("slip", "**slip**"),
  );

  const table = open("| Name | Note |\n| --- | --- |\n| Ann | teh one |\n");
  check(
    table,
    applyInEditor,
    (md) => [at(md, "teh", "the")],
    markdownOf(table).replace("teh", "the"),
  );
});

test("nothing is made when an edit can't be placed exactly", async (t) => {
  const { open, applyInEditor, canApplyInEditor } = await setup(t);
  const editor = open("One teh line.\n\nAnother teh line.");
  const md = markdownOf(editor);
  // Changes for a text the editor doesn't show: refused, nothing changed.
  const other = "Something else entirely, teh.";
  const wrong = [at(other, "teh", "the")];
  assert.equal(canApplyInEditor(editor, other, wrong), false);
  assert.equal(applyInEditor(editor, other, wrong), false);
  assert.equal(markdownOf(editor), md);
  // Overlapping changes: refused as a whole.
  const overlapping = [at(md, "teh line", "the line"), at(md, "line", "row")];
  assert.equal(applyInEditor(editor, md, overlapping), false);
  assert.equal(markdownOf(editor), md);
});

test("Undo takes back exactly the edits, in text the editor writes in its own form, and only while its content is as they left it", async (t) => {
  const { open, applyWithUndo, undoInEditor, canUndoInEditor } = await setup(t);
  // As the file holds it: a final line break, `_` and `* ` the editor
  // writes as `*` and `- `.
  const file = "I recieve teh _letter_.\n\n* one wierd item\n* two\n";
  const editor = open(file);
  const shown = markdownOf(editor);
  const undo = applyWithUndo(editor, file, [
    at(file, "recieve", "receive"),
    at(file, "teh", "the"),
    at(file, "wierd", "weird"),
  ]);
  assert.ok(undo);
  assert.equal(
    markdownOf(editor),
    "I receive the *letter*.\n\n- one weird item\n- two\n\n",
  );
  // Typing that is taken out again leaves the content as it was.
  editor.commands.insertContentAt(editor.state.doc.content.size - 1, "x");
  assert.equal(canUndoInEditor(editor, undo), false);
  assert.equal(undoInEditor(editor, undo), false);
  editor.commands.undo();
  assert.equal(canUndoInEditor(editor, undo), true);
  assert.ok(undoInEditor(editor, undo));
  // The editor adds an empty paragraph after a list at its first edit.
  assert.equal(markdownOf(editor).trimEnd(), shown.trimEnd());
});
