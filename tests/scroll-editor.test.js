// A Scroll in the real editor (src/ui/scrollNodes.ts), in jsdom: whatever
// the writer types, pastes, deletes or undoes, no file gains, loses or
// moves a boundary, and no text moves from one file into another. Each
// file's text is made of its own letter, so text from another file shows.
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

const dom = new JSDOM("<html><body></body></html>", {
  url: "http://localhost",
});
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "DOMParser",
  "MutationObserver",
  "getComputedStyle",
  "KeyboardEvent",
  "Event",
])
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value:
      key === "getComputedStyle"
        ? dom.window.getComputedStyle.bind(dom.window)
        : dom.window[key],
  });
// jsdom draws nothing; ProseMirror asks for sizes when it scrolls.
dom.window.Element.prototype.getClientRects = () => [];
dom.window.Element.prototype.getBoundingClientRect = () => ({
  top: 0,
  left: 0,
  right: 0,
  bottom: 0,
  width: 0,
  height: 0,
});
dom.window.document.elementFromPoint = () => null;

const { baseExtensions } = await load("richExtensions.tsx");
const scroll = await load("ui/scrollNodes.ts");
const { fileBodies, fileAt, textNear } = await load("ui/scrollText.ts");
const commentMark = await load("commentMark.ts");
const { editorContent, readForScroll } = await load("ui/editorContent.ts");
const core = await load("core/scroll.ts");
const { Editor } = await import("@tiptap/core");
const { TextSelection, AllSelection } = await import("@tiptap/pm/state");
const { Slice, Fragment } = await import("@tiptap/pm/model");
const { closeHistory } = await import("@tiptap/pm/history");

const LETTERS = "abcdefgh";
/** A small book: files, some in a folder, whose text is their own letter. */
function workspace(n = 6) {
  const docs = [];
  for (let i = 0; i < n; i++) {
    const l = LETTERS[i];
    docs.push({
      id: `f${i}`,
      title: l.toUpperCase(),
      folder: i < 3 ? "Book" : "Book/Part",
      markdown:
        i % 3 === 0
          ? `# ${l}${l}\n\n${l}${l} ${l}${l}${l}\n\n- ${l}\n- ${l}${l}\n`
          : i % 3 === 1
            ? `${l}${l}${l} ${l}\n\n> ${l}${l}\n`
            : "",
      updated: "",
      comments: [],
      proposals: [],
      translations: {},
      chat: [],
    });
  }
  return { docs, folders: ["Book", "Book/Part"], order: {} };
}

const editors = [];
test.after(() => {
  for (const e of editors) e.destroy();
  dom.window.close();
});

function open(w) {
  // As the Scroll itself (ui/ScrollEditor.tsx) reads and shows its files.
  const parser = new Editor({ extensions: scroll.fileExtensions() });
  editors.push(parser);
  const content = new Map(w.docs.map((d) => [d.id, editorContent(d, parser)]));
  const outline = core.scrollOutline(w, "Book");
  const editor = new Editor({
    extensions: scroll.scrollEditorExtensions(),
    content: core.buildScroll(outline, (id) => content.get(id)),
  });
  editors.push(editor);
  // A file new to the Scroll is read from the workspace as it is then.
  const make = (line) =>
    editor.schema.nodeFromJSON(
      core.lineJson(
        line,
        editorContent(
          w.docs.find((d) => d.id === line.id),
          parser,
        ),
      ),
    );
  return { editor, outline, make, parser };
}

/** Each file's text, by id, and its title. */
function files(editor) {
  const found = {};
  editor.state.doc.forEach((line) => {
    if (line.type.name !== core.SCROLL_FILE) return;
    found[line.attrs.docId] = {
      title: line.firstChild.attrs.title,
      text: line.textBetween(
        line.firstChild.nodeSize,
        line.content.size,
        "\n",
        "\n",
      ),
    };
  });
  return found;
}
const keys = (editor) => {
  const k = [];
  editor.state.doc.forEach((line) => k.push(scroll.lineKey(line)));
  return k;
};

function check(editor, outline, step) {
  assert.deepEqual(
    keys(editor),
    outline.map((l) => l.key),
    `lines kept after ${step}`,
  );
  const letterOf = (id) => LETTERS[Number(id.slice(1))];
  for (const [id, { title, text }] of Object.entries(files(editor))) {
    assert.equal(title, letterOf(id).toUpperCase(), `${id}'s name, ${step}`);
    const stray = text.replace(new RegExp(`[${letterOf(id)}\\s]`, "g"), "");
    assert.equal(stray, "", `${id} holds only its own text after ${step}`);
  }
}

const key = (view, name) =>
  view.someProp("handleKeyDown", (f) =>
    f(view, new dom.window.KeyboardEvent("keydown", { key: name })),
  );
/** The letter of the file typing goes to: the first one the selection is in. */
function letterAt(state) {
  const { from } = state.selection;
  const body = fileBodies(state.doc).find((b) => b.to >= from);
  return body ? LETTERS[Number(body.id.slice(1))] : null;
}
function type(view) {
  const letter = letterAt(view.state);
  if (!letter) return;
  const { from, to } = view.state.selection;
  const handled = view.someProp("handleTextInput", (f) =>
    f(view, from, to, letter, () => view.state.tr.insertText(letter)),
  );
  if (!handled) view.dispatch(view.state.tr.insertText(letter, from, to));
}
/** Pastes text of the target file's letter, wrapped in other files as a
 *  copy from a Scroll would be. */
function paste(view) {
  const letter = letterAt(view.state);
  if (!letter) return;
  const s = view.state.schema;
  const para = () => s.nodes.paragraph.create(null, s.text(letter + letter));
  const slice = new Slice(
    Fragment.from([
      s.nodes.scrollFile.create({ docId: "elsewhere" }, [
        s.nodes.scrollTitle.create({ title: letter }),
        para(),
      ]),
      s.nodes.scrollFile.create({ docId: "f0" }, [
        s.nodes.scrollTitle.create({ title: letter }),
        para(),
      ]),
    ]),
    1,
    1,
  );
  let pasted = slice;
  view.someProp("transformPasted", (f) => {
    pasted = f(pasted, view);
  });
  const handled = view.someProp("handlePaste", (f) =>
    f(view, new dom.window.Event("paste"), pasted),
  );
  if (!handled) view.dispatch(view.state.tr.replaceSelection(pasted));
}

function seeded(seed) {
  return (n) => {
    seed = (seed * 16807) % 2147483647;
    return seed % n;
  };
}
function select(view, random) {
  const { doc } = view.state;
  if (!random(12)) {
    view.dispatch(view.state.tr.setSelection(new AllSelection(doc)));
    return;
  }
  const a = random(doc.content.size + 1),
    b = random(3) ? a + random(40) : random(doc.content.size + 1);
  view.dispatch(
    view.state.tr.setSelection(
      TextSelection.between(
        doc.resolve(Math.min(a, doc.content.size)),
        doc.resolve(Math.min(b, doc.content.size)),
      ),
    ),
  );
}

test("random typing, deleting, pasting and undoing never moves a boundary or text between files", () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const random = seeded(seed * 7919);
    const { editor, outline } = open(workspace());
    const view = editor.view;
    const ops = [
      ["type", () => type(view)],
      ["Backspace", () => key(view, "Backspace")],
      ["Delete", () => key(view, "Delete")],
      ["Enter", () => key(view, "Enter") || editor.commands.enter()],
      ["paste", () => paste(view)],
      [
        "cut",
        () =>
          view.dispatch(
            view.state.tr.deleteSelection().setMeta("uiEvent", "cut"),
          ),
      ],
      ["joinBackward", () => editor.commands.joinBackward()],
      ["joinForward", () => editor.commands.joinForward()],
      ["deleteSelection", () => editor.commands.deleteSelection()],
      [
        "selectAll+delete",
        () => editor.commands.selectAll() && key(view, "Delete"),
      ],
      ["lift", () => editor.commands.lift("blockquote")],
      ["bulletList", () => editor.commands.toggleBulletList()],
      ["heading", () => editor.commands.toggleHeading({ level: 2 })],
      ["undo", () => editor.commands.undo()],
      ["redo", () => editor.commands.redo()],
    ];
    for (let step = 0; step < 400; step++) {
      select(view, random);
      const [name, run] = ops[random(ops.length)];
      // Backspace and Delete through the editor's own keys when no guard
      // takes them.
      if (name === "Backspace" && !run())
        editor.commands.keyboardShortcut("Backspace");
      else if (name === "Delete" && !run())
        editor.commands.keyboardShortcut("Delete");
      else if (name !== "Backspace" && name !== "Delete") run();
      check(editor, outline, `${name} (seed ${seed}, step ${step})`);
    }
  }
});

test("a selection across files deleted keeps both files, and one undo brings it back", () => {
  const { editor, outline } = open(workspace(5));
  const view = editor.view;
  const before = files(editor);
  const body = (id) => fileBodies(view.state.doc).find((b) => b.id === id);
  // From before the last letter of the first file (f3, in the folder Part)
  // to inside the third (f0), all of f4 between them.
  const from = body("f3").to - 4,
    to = body("f0").from + 2;
  view.dispatch(
    view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)),
  );
  assert.equal(scroll.spansFiles(view.state), true);
  key(view, "Backspace");
  check(editor, outline, "the delete");
  const after = files(editor);
  assert.equal(after.f3.text, before.f3.text.slice(0, -1));
  assert.equal(after.f4.text, "", "a file covered whole is emptied, not gone");
  assert.equal(after.f0.text, before.f0.text.slice(1));
  assert.equal(after.f1.text, before.f1.text);
  // The caret is where the selection started.
  assert.equal(view.state.selection.from, from);
  editor.commands.undo();
  assert.deepEqual(files(editor), before);
});

test("undo goes all the way back after cross-file deletes, pastes and a panel reorder", () => {
  const w = workspace(6);
  const { editor, make } = open(w);
  let outline = core.scrollOutline(w, "Book");
  const view = editor.view;
  const opening = files(editor);
  const bodies = () => fileBodies(view.state.doc);
  const selectRange = (from, to) =>
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, from, to),
      ),
    );
  // Edits, each its own undo step.
  const steps = [
    () => {
      selectRange(bodies()[0].to - 2, bodies()[1].from + 2);
      key(view, "Delete");
    },
    () => {
      selectRange(bodies()[1].to - 1, bodies()[3].from + 3);
      paste(view);
    },
    () => {
      selectRange(bodies()[2].from + 1, bodies()[2].from + 1);
      type(view);
    },
  ];
  // History groups changes that come close together; these are apart.
  for (const run of steps) {
    run();
    view.dispatch(closeHistory(view.state.tr));
  }
  // The panel moves the last file, untouched so far, to the top, and
  // renames another.
  w.order = {
    Book: ["/Part", "f2", "f0", "f1"],
  };
  outline = core.scrollOutline(w, "Book");
  const tr = scroll.syncLines(view.state, outline, make);
  assert.ok(tr);
  view.dispatch(tr);
  check(editor, outline, "the reorder");
  // More edits after it, in moved files too.
  selectRange(bodies()[0].from + 1, bodies()[2].to - 1);
  key(view, "Backspace");
  view.dispatch(closeHistory(view.state.tr));
  selectRange(bodies()[4].from, bodies()[4].from);
  type(view);
  check(editor, outline, "edits after the reorder");
  let undos = 0;
  while (editor.can().undo() && undos < 50) {
    editor.commands.undo();
    undos++;
  }
  assert.ok(undos >= 5, `undid ${undos} steps`);
  assert.deepEqual(files(editor), opening);
  check(editor, outline, "undoing everything");
});

test("a file typed in and then moved down in the panel keeps its undo", () => {
  const w = workspace(6);
  const { editor, make } = open(w);
  const view = editor.view;
  const opening = files(editor);
  const body = fileBodies(view.state.doc).find((b) => b.id === "f0");
  view.dispatch(
    view.state.tr.setSelection(
      TextSelection.create(view.state.doc, body.from + 1),
    ),
  );
  type(view);
  assert.notDeepEqual(files(editor), opening);
  // The panel moves the typed-in file below the two after it.
  w.order = { Book: ["f1", "f2", "f0", "/Part"] };
  const outline = core.scrollOutline(w, "Book");
  view.dispatch(scroll.syncLines(view.state, outline, make, new Set(["f0"])));
  check(editor, outline, "the move");
  assert.ok(editor.can().undo());
  editor.commands.undo();
  assert.deepEqual(files(editor), opening);
});

test("a file read again (a restored version) and then moved in the panel can still be undone", () => {
  const w = workspace(6);
  const { editor, make, parser } = open(w);
  const view = editor.view;
  const opening = files(editor);
  // f0's text changed elsewhere, and is read again, as ScrollEditor does;
  // the file then counts as one with undo history of its own.
  const restored = { ...w.docs[0], markdown: "aaaa\n" };
  view.dispatch(
    scroll.readAgain(view.state, [
      { id: "f0", content: editorContent(restored, parser) },
    ]),
  );
  const afterRestore = files(editor);
  assert.notDeepEqual(afterRestore, opening);
  // The panel moves it below the two after it.
  w.order = { Book: ["f1", "f2", "f0", "/Part"] };
  const outline = core.scrollOutline(w, "Book");
  view.dispatch(scroll.syncLines(view.state, outline, make, new Set(["f0"])));
  check(editor, outline, "the move");
  assert.ok(editor.can().undo());
  editor.commands.undo();
  assert.deepEqual(files(editor), opening);
});

test("a place for words is found in the same file only", () => {
  const w = workspace(3);
  // Nothing but a rule in the middle one.
  w.docs[1].markdown = "---\n";
  const { editor } = open(w);
  const { doc } = editor.state;
  const [first, rule, last] = fileBodies(doc);
  // At a file's name and at every edge: that file's own text.
  assert.equal(fileAt(doc, first.from - 1).id, "f0");
  assert.equal(textNear(doc, first.from - 1), first.from + 1);
  assert.equal(textNear(doc, first.to), first.to - 3);
  assert.equal(fileAt(doc, doc.content.size).id, "f2");
  assert.equal(textNear(doc, last.from - 1), last.from + 1);
  // No text there: the place itself, which gets a paragraph in that file.
  assert.equal(textNear(doc, rule.from), rule.from);
  assert.equal(textNear(doc, rule.to), rule.to);
  const said = editor.state.tr.insertText("b", rule.from);
  assert.equal(scroll.sameLines(doc, said.doc), true);
  assert.deepEqual(scroll.changedFiles(doc, said.doc), ["f1"]);
});

test("only the files a change touches are found changed", () => {
  const { editor } = open(workspace(5));
  const view = editor.view;
  const before = view.state.doc;
  const body = (id) => fileBodies(view.state.doc).find((b) => b.id === id);
  view.dispatch(view.state.tr.insertText("a", body("f0").from + 2));
  assert.deepEqual(scroll.changedFiles(before, view.state.doc), ["f0"]);
  const middle = view.state.doc;
  view.dispatch(
    view.state.tr.setSelection(
      TextSelection.create(middle, body("f3").to - 4, body("f0").from + 2),
    ),
  );
  key(view, "Backspace");
  assert.deepEqual(scroll.changedFiles(middle, view.state.doc), [
    "f3",
    "f4",
    "f0",
  ]);
});

test("the panel's changes show without touching other files' text", () => {
  const w = workspace(5);
  const { editor, make } = open(w);
  const view = editor.view;
  // Unsaved typing in the file that will move.
  const b = fileBodies(view.state.doc).find((x) => x.id === "f1");
  view.dispatch(
    view.state.tr
      .setSelection(TextSelection.create(view.state.doc, b.from + 2))
      .insertText("bbb"),
  );
  const typed = files(editor);
  const caretIn = (doc, pos) =>
    fileBodies(doc).find((x) => x.from <= pos && pos <= x.to).id;
  assert.equal(caretIn(view.state.doc, view.state.selection.head), "f1");
  // Moved to the end, one file deleted, one added, one renamed.
  w.docs = w.docs.filter((d) => d.id !== "f3");
  w.docs.push({ ...w.docs[0], id: "f6", title: "G", markdown: "ggg" });
  w.docs.find((d) => d.id === "f2").title = "Cee";
  w.order = { Book: ["f0", "f2", "/Part", "f1"] };
  const outline = core.scrollOutline(w, "Book");
  view.dispatch(scroll.syncLines(view.state, outline, make));
  assert.deepEqual(
    keys(editor),
    outline.map((l) => l.key),
  );
  const now = files(editor);
  assert.equal(now.f1.text, typed.f1.text, "the moved file keeps its typing");
  assert.equal(now.f0.text, typed.f0.text);
  assert.equal(now.f3, undefined);
  assert.equal(now.f6.text, "ggg");
  assert.equal(now.f2.title, "Cee");
  assert.equal(
    caretIn(view.state.doc, view.state.selection.head),
    "f1",
    "the caret stays in its file",
  );
  assert.equal(scroll.syncLines(view.state, outline, make), null);
});

test("each file of a Scroll converts back to its own Markdown", () => {
  const w = workspace(5);
  const { editor, parser } = open(w);
  const markdownOf = (id) => {
    let found = null;
    editor.state.doc.forEach((line) => {
      if (line.attrs.docId === id)
        found = parser.markdown.serialize(core.fileDoc(line.toJSON()));
    });
    return found;
  };
  // Untouched: the same Markdown, as the file's own editor writes it.
  for (const d of w.docs)
    assert.equal(
      markdownOf(d.id).trim(),
      parser.markdown.serialize(editorContent(d, parser)).trim(),
      d.id,
    );
  assert.equal(markdownOf("f1").trim(), "bbb b\n\n> bb");
  const body = fileBodies(editor.state.doc).find((b) => b.id === "f1");
  editor.view.dispatch(editor.state.tr.insertText("!", body.from + 4));
  assert.equal(markdownOf("f1").trim(), "bbb! b\n\n> bb");
});

test("saved comment passages open in a Scroll and stay marked through an edit", () => {
  const w = workspace(3);
  const commented = (word, rest) => ({
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          {
            type: "text",
            text: word,
            marks: [{ type: "comment", attrs: { id: "c1" } }],
          },
          { type: "text", text: rest },
        ],
      },
    ],
  });
  w.docs[0].markdown = "aaa aa";
  w.docs[0].content = commented("aaa", " aa");
  w.docs[1].markdown = "bbb bb";
  w.docs[1].content = commented("bbb", " bb");
  const { editor, parser } = open(w);
  assert.ok(readForScroll(w.docs[0], parser), "the file can be shown");
  const lineOf = (id) => {
    let found = null;
    editor.state.doc.forEach((line) => {
      if (line.attrs.docId === id) found = line;
    });
    return found;
  };
  // Untouched: exactly the saved content.
  const plain = (value) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(
    plain(core.fileDoc(lineOf("f1").toJSON())),
    w.docs[1].content,
  );
  // Edited after the passage: the mark stays on it.
  const body = fileBodies(editor.state.doc).find((b) => b.id === "f0");
  editor.view.dispatch(editor.state.tr.insertText("a", body.to - 1));
  const saved = core.fileDoc(lineOf("f0").toJSON());
  assert.deepEqual(plain(saved.content[0].content[0]), {
    type: "text",
    text: "aaa",
    marks: [{ type: "comment", attrs: { id: "c1" } }],
  });
  assert.equal(parser.markdown.serialize(saved), "aaa aaa");
});

test("a comment in a Scroll is placed in its file's own text, as in that file alone", () => {
  const w = workspace(3);
  const { editor, parser } = open(w);
  const view = editor.view;
  const body = commentMark
    .scrollBodies(view.state.doc)
    .find((b) => b.id === "f1");
  // "bbb" at the start of f1's text, in the Scroll.
  view.dispatch(
    view.state.tr.setSelection(
      TextSelection.create(view.state.doc, body.from + 1, body.from + 4),
    ),
  );
  assert.deepEqual(
    commentMark.selectedBody(view.state.doc, body.from + 1, body.from + 4),
    body,
  );
  const comment = commentMark.markSelection(editor, body);
  assert.equal(comment.quote, "bbb");
  // The same place the file alone gives it.
  const alone = new Editor({
    extensions: scroll.fileExtensions(),
    content: editorContent(w.docs[1], parser),
  });
  editors.push(alone);
  alone.commands.setTextSelection({ from: 1, to: 4 });
  const there = commentMark.markSelection(alone);
  // (The file alone ends with an empty line after its quote: its own
  // editor adds one.)
  assert.deepEqual(
    { ...comment.anchor, suffix: comment.anchor.suffix.trimEnd() },
    { ...there.anchor, suffix: there.anchor.suffix.trimEnd() },
  );
  // And followed there: the file's own scan finds it, another's doesn't.
  const scan = commentMark.scanDoc(view.state.doc, body);
  assert.deepEqual(scan.ranges.get(comment.id), {
    from: comment.anchor.offset,
    to: comment.anchor.offset + 3,
  });
  const other = commentMark.scrollBodies(view.state.doc)[0];
  assert.equal(
    commentMark.scanDoc(view.state.doc, other).ranges.has(comment.id),
    false,
  );
});

test("a selection reaching into a file's name or the next file is across files", () => {
  const { editor } = open(workspace(3));
  const doc = editor.state.doc;
  const [a, b] = commentMark.scrollBodies(doc);
  assert.equal(commentMark.selectedBody(doc, a.to - 1, b.from + 1), "across");
  // From the name line into the text.
  assert.equal(commentMark.selectedBody(doc, b.from - 1, b.from + 1), "across");
  assert.equal(commentMark.selectedBody(doc, a.from, a.to).id, a.id);
});

test("a file read for a Scroll gets its comments' passages back from their words", () => {
  const w = workspace(3);
  const { parser } = open(w);
  // Read from Markdown, as after a version is restored: no marks.
  const doc = {
    ...w.docs[0],
    content: undefined,
    comments: [
      {
        id: "c1",
        text: "Note",
        quote: "aaa",
        created: "",
        updated: "",
        replies: [],
        anchor: { text: "aaa", prefix: "aa\naa ", suffix: "\na", offset: 6 },
      },
    ],
  };
  const read = readForScroll(doc, parser);
  const marked = [];
  const walk = (node) => {
    if (node.marks?.some((m) => m.type === "comment" && m.attrs.id === "c1"))
      marked.push(node.text);
    node.content?.forEach(walk);
  };
  walk(read.content);
  assert.deepEqual(marked, ["aaa"]);
  // The Markdown stays as it is: comments never reach it.
  assert.equal(
    read.serialized,
    parser.markdown.serialize(editorContent(w.docs[0], parser)),
  );
});

test("a saved mark of a comment since deleted is taken off as the file is read", () => {
  const w = workspace(3);
  const { parser } = open(w);
  const doc = {
    ...w.docs[0],
    markdown: "aaa aa",
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "aaa",
              marks: [{ type: "comment", attrs: { id: "gone" } }],
            },
            { type: "text", text: " aa" },
          ],
        },
      ],
    },
    comments: [],
  };
  const read = readForScroll(doc, parser);
  assert.equal(JSON.stringify(read.content).includes("comment"), false);
  assert.equal(read.serialized, "aaa aa");
});

test("a file whose saved content the editor can't read keeps the Scroll from opening", () => {
  const parser = new Editor({ extensions: scroll.fileExtensions() });
  editors.push(parser);
  const doc = (content, markdown = "Text") => ({ markdown, content });
  const paragraph = (marks) => ({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Text", marks }] },
    ],
  });
  assert.ok(
    readForScroll(doc(paragraph([{ type: "bold" }]), "**Text**"), parser),
  );
  // A new, empty file, and one saved empty.
  for (const empty of [
    { markdown: "" },
    { markdown: "", content: { type: "doc", content: [] } },
  ])
    assert.deepEqual(readForScroll(empty, parser)?.serialized, "", "empty");
  assert.equal(
    readForScroll(doc(paragraph([{ type: "unknownMark" }])), parser),
    null,
  );
  assert.equal(
    readForScroll(
      doc({ type: "doc", content: [{ type: "unknownNode" }] }),
      parser,
    ),
    null,
  );
  assert.equal(
    readForScroll({ markdown: "A claim.[^1]\n\n[^1]: Source.\n" }, parser),
    null,
    "Markdown only the source keeps",
  );
});

test("a Scroll opens again in its usual view after every text style is typed in Markdown", () => {
  const parser = new Editor({ extensions: scroll.fileExtensions() });
  editors.push(parser);
  const markdown = [
    "## R&D, by Tom & Jerry",
    "Mr. Smith said [sic] **a *b* c** and `d < e`, [f](g.md).",
    "1. a\n   - b\n     - **c**\n2. d",
    "> q\n>\n> - r",
    "```\nx\n  y\n```",
  ].join("\n\n");
  const read = readForScroll({ markdown }, parser);
  assert.deepEqual(
    read?.content.content.map((block) => block.type),
    ["heading", "paragraph", "orderedList", "blockquote", "codeBlock"],
  );
  // And again from what it wrote.
  assert.deepEqual(
    readForScroll({ markdown: read.serialized }, parser)?.content,
    read.content,
  );
});

test("going to a file puts the caret in its text, not on a rule it starts with", async () => {
  const { fileCaret } = await load("ui/scrollCaret.ts");
  const { GapCursor } = await import("@tiptap/pm/gapcursor");
  const w = workspace(3);
  w.docs[0].markdown = "***\n\nAfter the rule.\n";
  w.docs[1].markdown = "***\n";
  const { editor } = open(w);
  const view = editor.view;
  const lineAt = (id) => {
    let at = -1;
    view.state.doc.forEach((line, offset) => {
      if (line.attrs.docId === id) at = offset;
    });
    return at;
  };
  // A file that opens with a rule: the caret goes into the text after it.
  const caret = fileCaret(view.state.doc, lineAt("f0"));
  assert.ok(caret instanceof TextSelection && caret.empty);
  assert.equal(caret.$head.parent.textContent, "After the rule.");
  view.dispatch(view.state.tr.setSelection(caret));
  view.dispatch(view.state.tr.insertText("X"));
  assert.match(files(editor).f0.text, /^\n*XAfter the rule\.$/);
  assert.equal(
    view.state.doc.nodeAt(lineAt("f0")).child(1).type.name,
    "horizontalRule",
  );
  // A file with only a rule: a caret beside it, the rule not selected.
  const gap = fileCaret(view.state.doc, lineAt("f1"));
  assert.ok(gap instanceof GapCursor);
  assert.ok(gap.empty);
  // No file line there: the end of the Scroll.
  assert.equal(
    fileCaret(view.state.doc, view.state.doc.content.size)?.constructor,
    undefined,
  );
});

test("a file saved before lines were escaped opens as it was, and is written with escapes", () => {
  const parser = new Editor({ extensions: baseExtensions() });
  const content = {
    type: "doc",
    content: ["1986. A year", "- b", "    c", "Plain"].map((text) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    })),
  };
  // Its text as saved then: the Markdown reads as a list and code.
  const markdown = "1986. A year\n\n- b\n\n    c\n\nPlain";
  const read = readForScroll({ markdown, content }, parser);
  assert.deepEqual(read?.content, content);
  assert.equal(
    read.serialized,
    "1986\\. A year\n\n\\- b\n\n&#32;   c\n\nPlain",
  );
  // Once saved so, it opens from its Markdown alone too.
  assert.deepEqual(
    readForScroll({ markdown: read.serialized }, parser)?.content.content.map(
      (block) => block.content[0].text,
    ),
    ["1986. A year", "- b", "    c", "Plain"],
  );
  // Markdown that says something else than the content still isn't opened.
  assert.equal(
    readForScroll({ markdown: markdown + " text", content }, parser),
    null,
  );
  parser.destroy();
});
