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
  const { CommentMark } = await load("commentMark.ts");
  const { Editor } = await import("@tiptap/core");
  const { default: UniqueID } = await import("@tiptap/extension-unique-id");
  const open = (markdown, change = (json) => json) => {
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
    const json = change(withIds(parser.getJSON()));
    parser.destroy();
    const editor = new Editor({
      extensions: [
        ...baseExtensions(),
        UniqueID.configure({ types: ["paragraph", "heading", "codeBlock"] }),
        CommentMark.configure({ hub: null }),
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
  // The proofread works on the Markdown the editor writes of the file.
  const shown = markdownOf(editor);
  const undo = applyWithUndo(editor, shown, [
    at(shown, "recieve", "receive"),
    at(shown, "teh", "the"),
    at(shown, "wierd", "weird"),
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

test("in a file with a reference link, a formatting fix and a plain fix are both made on the editor's writing of it", async (t) => {
  const { open, placeableInEditor, applyWithUndo } = await setup(t);
  const file =
    "See [site][1] and bold me.\n\nAnother adress here.\n\n[1]: http://x.y\n";
  const editor = open(file);
  // The proofread works on the Markdown the editor writes of the file.
  const md = markdownOf(editor);
  const changes = [
    at(md, "bold me", "**bold me**"),
    at(md, "adress", "address"),
  ];
  assert.deepEqual(placeableInEditor(editor, md, changes), [true, true]);
  assert.ok(applyWithUndo(editor, md, changes));
  assert.match(markdownOf(editor), /\*\*bold me\*\*/);
  assert.match(markdownOf(editor), /Another address here\./);
});

test("a syntax fix in a block with a comment is left out, keeping the comment; one below an empty paragraph is made", async (t) => {
  const { open, applyWithUndo, placeableInEditor } = await setup(t);
  const comments = (editor) => {
    const found = [];
    editor.state.doc.descendants((node) => {
      for (const m of node.marks)
        if (m.type.name === "comment") found.push([m.attrs.id, node.text]);
    });
    return found;
  };
  // A comment on "important".
  const commented = open("The important teh words.\n\nLast one.", (json) => {
    const p = json.content[0];
    p.content = [
      { type: "text", text: "The " },
      {
        type: "text",
        text: "important",
        marks: [{ type: "comment", attrs: { id: "c1" } }],
      },
      { type: "text", text: " teh words." },
    ];
    return json;
  });
  let md = markdownOf(commented);
  // Reading the block anew would drop the comment's mark: left out. A
  // plain fix in the same block is still typed in place.
  const changes = [at(md, "teh", "the"), at(md, "words", "**words**")];
  assert.deepEqual(placeableInEditor(commented, md, changes), [true, false]);
  assert.ok(applyWithUndo(commented, md, [changes[0]]));
  assert.equal(
    markdownOf(commented).trimEnd(),
    "The important the words.\n\nLast one.",
  );
  assert.deepEqual(comments(commented), [["c1", "important"]]);

  // Enter pressed twice: an empty paragraph the Markdown doesn't have.
  const spaced = open("First.\n\nThe second one.", (json) => {
    json.content.splice(1, 0, { type: "paragraph" });
    return json;
  });
  md = markdownOf(spaced);
  assert.ok(applyWithUndo(spaced, md, [at(md, "second", "*second*")]));
  assert.match(markdownOf(spaced), /The \*second\* one\./);
  assert.equal(spaced.state.doc.child(1).content.size, 0, "still there");
});

test("a paragraph with spaces at its start or end, as typing or pasting leaves, takes its plain fixes", async (t) => {
  const { open, placeableInEditor, applyWithUndo } = await setup(t);
  // A space typed before Enter, and spaces pasted in front: the editor keeps
  // them, while the Markdown's reading of the paragraph leaves them out.
  const editor = open(
    "Я очень хочу приехать но.\n\nВторой абзац, тут ошибкка.",
    (json) => {
      json.content[0].content[0].text += "  ";
      json.content[1].content[0].text = "  " + json.content[1].content[0].text;
      return json;
    },
  );
  const md = markdownOf(editor);
  const changes = [
    at(md, "приехать", "приехать,"),
    at(md, "ошибкка", "ошибка"),
  ];
  assert.deepEqual(placeableInEditor(editor, md, changes), [true, true]);
  assert.ok(applyWithUndo(editor, md, changes));
  const texts = [];
  editor.state.doc.forEach((node) => texts.push(node.textContent));
  assert.deepEqual(texts.slice(0, 2), [
    "Я очень хочу приехать, но.  ",
    "  Второй абзац, тут ошибка.",
  ]);
});

test("a fixed word keeps its link or comment, at the end, the start or the middle of it, and Undo puts it back", async (t) => {
  const { open, applyWithUndo, undoInEditor } = await setup(t);
  const marked = (editor, type) => {
    const found = [];
    editor.state.doc.descendants((node) => {
      if (node.isText && node.marks.some((m) => m.type.name === type))
        found.push(node.text);
    });
    return found.join("|");
  };
  for (const [type, attrs] of [
    ["link", { href: "https://x.y" }],
    ["comment", { id: "c1" }],
  ])
    for (const [words, fixed] of [
      ["link teh", "link the"],
      ["teh link", "the link"],
      ["one teh link", "one the link"],
    ]) {
      const editor = open("see x after", (json) => {
        json.content[0].content = [
          { type: "text", text: "see " },
          { type: "text", text: words, marks: [{ type, attrs }] },
          { type: "text", text: " after" },
        ];
        return json;
      });
      const md = markdownOf(editor);
      const undo = applyWithUndo(editor, md, [at(md, "teh", "the")]);
      assert.ok(undo, `${type}: ${words}`);
      assert.equal(marked(editor, type), fixed, `${type}: ${words}`);
      assert.equal(editor.state.doc.textContent, `see ${fixed} after`);
      assert.ok(undoInEditor(editor, undo));
      assert.equal(marked(editor, type), words, `${type}: ${words}, undone`);
    }
});

test("a fix in a word only partly under a comment is left out", async (t) => {
  const { open, placeableInEditor } = await setup(t);
  const editor = open("see tehx after", (json) => {
    json.content[0].content = [
      { type: "text", text: "see te" },
      {
        type: "text",
        text: "hx",
        marks: [{ type: "comment", attrs: { id: "c1" } }],
      },
      { type: "text", text: " after" },
    ];
    return json;
  });
  const md = markdownOf(editor);
  assert.deepEqual(placeableInEditor(editor, md, [at(md, "tehx", "thex")]), [
    false,
  ]);
});

test("a paragraph ending with a non-breaking space takes its plain fixes", async (t) => {
  const { open, placeableInEditor } = await setup(t);
  const editor = open("Hello teh world.", (json) => {
    json.content[0].content[0].text += " ";
    return json;
  });
  const md = markdownOf(editor);
  assert.deepEqual(placeableInEditor(editor, md, [at(md, "teh", "the")]), [
    true,
  ]);
});

test("in a paragraph the editor shows a little differently, plain fixes are placed by their words, only where they are found exactly once", async (t) => {
  const { open, placeableInEditor, applyWithUndo, editorMap } = await setup(t);
  // Pasted as a paragraph, written to Markdown as "1984. …", which the
  // Markdown reads as a numbered list item: the texts don't line up.
  const editor = open(
    "Первый абзац с ошибкка.\n\nx\n\nПоследний, тут сабака.",
    (json) => {
      json.content[1] = {
        type: "paragraph",
        content: [{ type: "text", text: "1984. Год, когда карова ушла." }],
      };
      return json;
    },
  );
  const md = markdownOf(editor);
  assert.match(md, /^1984\. Год/m);
  const changes = [
    at(md, "ошибкка", "ошибка"),
    at(md, "карова", "корова"),
    at(md, "сабака", "собака"),
  ];
  assert.deepEqual(placeableInEditor(editor, md, changes), [true, true, true]);
  // It is drawn there too.
  const map = editorMap(editor, md);
  const from = map.pos(changes[1].from, 1);
  const to = map.pos(changes[1].to, -1);
  assert.equal(editor.state.doc.textBetween(from, to), "карова");
  assert.ok(applyWithUndo(editor, md, changes));
  const texts = [];
  editor.state.doc.forEach((node) => texts.push(node.textContent));
  assert.deepEqual(texts.slice(0, 3), [
    "Первый абзац с ошибка.",
    "1984. Год, когда корова ушла.",
    "Последний, тут собака.",
  ]);
});

test("in a text that doesn't line up, paragraphs whose words read alike take their fixes in order", async (t) => {
  const { open, placeableInEditor, editorMap, applyWithUndo } = await setup(t);
  const para = (text) => ({
    type: "paragraph",
    content: [{ type: "text", text }],
  });
  // Two pasted paragraphs that both read "Карова ушла.": the words occur
  // twice on each side, so each fix goes to its own occurrence.
  let editor = open("Один сабака.\n\nx\n\ny\n\nТри сабака.", (json) => {
    json.content[1] = para("1984. Карова ушла.");
    json.content[2] = para("1985. Карова ушла.");
    return json;
  });
  let md = markdownOf(editor);
  const second = at(md, "Карова", "Корова", 1);
  assert.deepEqual(placeableInEditor(editor, md, [second]), [true]);
  assert.ok(applyWithUndo(editor, md, [second]));
  assert.deepEqual(textsOf(editor).slice(1, 3), [
    "1984. Карова ушла.",
    "1985. Корова ушла.",
  ]);

  // On the editor's own writing of it, every fix is placed, each in its
  // own paragraph: the paragraph that merely holds the same words too.
  editor = open("Один сабака.\n\nx\n\ny\n\nТри сабака.", (json) => {
    json.content[1] = para("1984. Карова ушла.");
    json.content[2] = para("А потом: Карова ушла.");
    return json;
  });
  md = markdownOf(editor);
  const changes = [
    at(md, "сабака", "собака"),
    at(md, "Карова", "Корова"),
    at(md, "Карова", "Корова", 1),
    at(md, "сабака", "собака", 1),
  ];
  assert.deepEqual(placeableInEditor(editor, md, changes), [
    true,
    true,
    true,
    true,
  ]);
  const map = editorMap(editor, md);
  assert.equal(
    editor.state.doc.resolve(map.pos(changes[1].from, 1)).index(0),
    1,
  );
  assert.equal(
    editor.state.doc.resolve(map.pos(changes[2].from, 1)).index(0),
    2,
  );
});

test("paragraphs with line breaks in them take fixes on every line, but never a change of a line break", async (t) => {
  const { open, placeableInEditor, applyWithUndo, editorMap } = await setup(t);
  for (const [name, file] of [
    [
      "hard breaks",
      "this is just fun!  \nYou haven't seen my real work setup.\n\nYou already know they can:  \n– ignore your requirments  \n– never test thier work  \n– have the worst tsate\n",
    ],
    [
      "backslash breaks",
      "this is just fun!\\\nYou haven't seen my real work setup.\n\nYou already know they can:\\\n– ignore your requirments\\\n– never test thier work\\\n– have the worst tsate\n",
    ],
    [
      "soft breaks",
      "this is just fun!\nYou haven't seen my real work setup.\n\nYou already know they can:\n- ignore your requirments\n- never test thier work\n- have the worst tsate\n",
    ],
  ]) {
    const editor = open(file);
    const md = markdownOf(editor);
    const changes = [
      at(md, "this", "This"),
      at(md, "requirments", "requirements"),
      at(md, "thier", "their"),
      at(md, "tsate", "taste"),
    ];
    assert.deepEqual(
      placeableInEditor(editor, md, changes),
      [true, true, true, true],
      `${name}: ${JSON.stringify(md)}`,
    );
    // Drawn where they are.
    const map = editorMap(editor, md);
    for (const c of changes)
      assert.equal(
        editor.state.doc.textBetween(map.pos(c.from, 1), map.pos(c.to, -1)),
        md.slice(c.from, c.to),
        name,
      );
    // Taking away the spaces or backslash of a line break is never made.
    const end = md.indexOf("fun!") + "fun!".length;
    const brk = md.slice(end, md.indexOf("\n", end) + 1);
    if (brk.trim() !== "")
      assert.deepEqual(
        placeableInEditor(editor, md, [
          { from: end - 4, to: end + brk.length - 1, insert: "fun!" },
        ]),
        [false],
        name,
      );
    assert.ok(applyWithUndo(editor, md, changes), name);
    assert.match(editor.state.doc.textContent, /This is just fun!/);
    assert.match(editor.state.doc.textContent, /worst taste/);
  }
});

// The cases a review found: a fix must never land in another paragraph, or
// at another place in its own, and one unsure fix never costs the others.
const T = (text) => ({ type: "text", text });
const BR = { type: "hardBreak" };
const P = (...content) => ({ type: "paragraph", content });
const textsOf = (editor) => {
  const texts = [];
  editor.state.doc.forEach((node) => texts.push(node.textContent));
  return texts;
};

test("a space typed after a line break never sends a fix to another paragraph or another place", async (t) => {
  const { open, placeableInEditor, applyWithUndo } = await setup(t);
  for (const second of [
    P(T("Er sagte das gestern"), BR, T(" nicht")),
    P(T("1985. Er sagte das gestern nicht.")),
  ]) {
    const editor = open("a\n\nb", (json) => {
      json.content = [P(T("Er sagte das"), BR, T(" gestern")), second];
      return json;
    });
    const md = markdownOf(editor);
    const before = textsOf(editor);
    const first = at(md, "das", "dass");
    // The space after the break is left out on the editor's side as the
    // Markdown's reading leaves it out: the paragraph lines up, and the fix
    // is made there and nowhere else.
    assert.deepEqual(placeableInEditor(editor, md, [first]), [true]);
    assert.ok(applyWithUndo(editor, md, [first]));
    assert.deepEqual(textsOf(editor), [
      before[0].replace("das", "dass"),
      before[1],
    ]);
    // With the other paragraph's own fix too: whatever is placed lands in
    // its own paragraph, and an unsure one never costs the other.
    const fresh = open("a\n\nb", (json) => {
      json.content = [P(T("Er sagte das"), BR, T(" gestern")), second];
      return json;
    });
    const both = [first, at(md, "das", "dass", 1)];
    const placedBoth = placeableInEditor(fresh, md, both);
    assert.deepEqual(placedBoth, [true, true]);
    const made = both.filter((_, i) => placedBoth[i]);
    if (made.length) assert.ok(applyWithUndo(fresh, md, made));
    const after = textsOf(fresh);
    assert.equal(/dass/.test(after[0]), placedBoth[0], "first paragraph");
    assert.equal(/dass/.test(after[1]), placedBoth[1], "second paragraph");
    assert.ok(!/dass.*dass/.test(after[0]) && !/dass.*dass/.test(after[1]));
  }
  // In one paragraph: the first "das" never lands on the second.
  const one = open("a", (json) => {
    json.content = [
      P(T("Er sagte das"), BR, T(" gestern. Dann: Er sagte das gestern. Ende")),
    ];
    return json;
  });
  const md = markdownOf(one);
  const change = at(md, "das", "dass");
  assert.deepEqual(placeableInEditor(one, md, [change]), [true]);
  assert.ok(applyWithUndo(one, md, [change]));
  assert.equal(
    textsOf(one)[0],
    "Er sagte dass gestern. Dann: Er sagte das gestern. Ende",
  );
});

test("a paragraph that reads like a list never takes the next paragraph's place", async (t) => {
  const { open, placeableInEditor, editorMap, applyWithUndo } = await setup(t);
  for (const content of [
    [P(T("1984. teh cat")), P(T("teh cat"))],
    [
      P(T("q")),
      P(T("1984. I saw teh cat today.")),
      P(T("I saw teh cat today.")),
      P(T("r")),
    ],
  ]) {
    const editor = open("a", (json) => {
      json.content = content;
      return json;
    });
    const md = markdownOf(editor);
    // Both read "… teh cat …": the words occur twice on each side, so each
    // fix goes to its own occurrence, drawn and made there.
    const listed = content.findIndex((p) =>
      p.content[0].text.startsWith("1984."),
    );
    for (const n of [0, 1]) {
      const fresh = open("a", (json) => {
        json.content = content;
        return json;
      });
      const fix = at(md, "teh", "the", n);
      const from = editorMap(fresh, md).pos(fix.from, 1);
      assert.equal(fresh.state.doc.resolve(from).index(0), listed + n);
      assert.deepEqual(placeableInEditor(fresh, md, [fix]), [true]);
      assert.ok(applyWithUndo(fresh, md, [fix]));
      const texts = textsOf(fresh);
      assert.match(texts[listed + n], /the cat/);
      assert.match(texts[listed + 1 - n], /teh cat/);
    }
  }
});

test("a fix that would start a line with list or heading syntax never leaves a paragraph the file reads otherwise", async (t) => {
  const { open, placeableInEditor, applyWithUndo } = await setup(t);
  for (const insert of ["1. Cat", "- Cat", "+ Cat", "2) Cat", "# Cat"]) {
    const editor = open("q\n\ncat sat here\n\nr");
    const md = markdownOf(editor);
    const fix = at(md, "cat", insert);
    // Made by reading the paragraph anew, so the editor shows the list
    // or heading the saved text reads.
    assert.deepEqual(placeableInEditor(editor, md, [fix]), [true], insert);
    assert.ok(applyWithUndo(editor, md, [fix]), insert);
    assert.notEqual(editor.state.doc.child(1).type.name, "paragraph", insert);
    // What the editor shows is what the saved text reads.
    const saved = markdownOf(editor);
    const reread = open(saved);
    assert.deepEqual(
      reread.getJSON().content.map((n) => n.type),
      editor.getJSON().content.map((n) => n.type),
      insert,
    );
  }
});

/** The owner's writing, as the visual editor held it: paragraphs of lines
 *  joined by line breaks, spaces before or after the breaks as typing and
 *  pasting leave them, and empty paragraphs around a quote. */
function ownersText({ before = "", after = "", empties = 1 } = {}) {
  const lines = (...ls) =>
    P(
      ...ls.flatMap((l, i) => [
        ...(i ? [BR] : []),
        T((i ? after : "") + l + (i < ls.length - 1 ? before : "")),
      ]),
    );
  const E = { type: "paragraph" };
  return [
    lines(
      "I build JEV-judge to find out if my boss is toxic",
      "I'm getting a message from CEO of the company.",
    ),
    ...Array(empties).fill(E),
    {
      type: "blockquote",
      content: [
        P(
          T(
            '"Please! I want to be clear! I don\'t want to see any initiatives from you, you are wasting company time and money"',
          ),
        ),
      ],
    },
    ...Array(empties).fill(E),
    lines(
      "For the context: it was right after I did small personal presentation about my love for science, determinism, philosophy and personal story of meeting my wief",
      "And not randomly, but it was part of the regular team building where everyone presents their hobbies, job unrelated Idea, private travels, etc.",
      "Am I right or am I right?",
      "Being a very dramatic person, I always struggle to understand if I'm overreacting and at the same time I randomly tend to underestimate toxicity from management.",
      "So my toxicity compass is not perfect. And being a lead/manager myself always led to to doubt.",
    ),
  ];
}
/** Its slips, as the proofread found them, and two at a line's end: a
 *  missing full stop, and a misspelled last word. */
const ownersFixes = (md) => {
  const end = md.indexOf("toxic") + "toxic".length;
  return [
    { from: end, to: end, insert: "." },
    at(md, "CEO", "the CEO"),
    at(md, "small", "a small"),
    ...(md.includes("wief") ? [at(md, "wief", "wife.")] : []),
    at(md, "Idea", "idea"),
    at(md, "to to", "to"),
  ];
};

test("the owner's writing takes every fix in the visual editor, whatever spaces its line breaks have", async (t) => {
  const { open, placeableInEditor, plainPlaces, applyWithUndo } =
    await setup(t);
  for (const before of ["", " ", "  "])
    for (const after of ["", " "])
      for (const empties of [0, 1, 3]) {
        const editor = open("a", (json) => {
          json.content = ownersText({ before, after, empties });
          return json;
        });
        const md = markdownOf(editor);
        const fixes = ownersFixes(md);
        const name = JSON.stringify({ before, after, empties });
        assert.deepEqual(
          placeableInEditor(editor, md, fixes),
          fixes.map(() => true),
          name,
        );
        // Drawn on their words.
        plainPlaces(editor, md, fixes).forEach((place, i) =>
          assert.equal(
            editor.state.doc.textBetween(place.from, place.to),
            md.slice(fixes[i].from, fixes[i].to),
            name,
          ),
        );
        assert.ok(applyWithUndo(editor, md, fixes), name);
        // Exactly the fixes, and nothing else: the spaces at the line
        // breaks stay where they were.
        let expected = md;
        for (const f of [...fixes].sort((a, b) => b.from - a.from))
          expected =
            expected.slice(0, f.from) + f.insert + expected.slice(f.to);
        assert.equal(markdownOf(editor).trimEnd(), expected.trimEnd(), name);
      }
  // With backslash line breaks, as the source view writes them.
  const md =
    'I build JEV-judge to find out if my boss is toxic\\\nI\'m getting a message from CEO of the company.\n\n> "Please! I want to be clear!"\n\nFor the context: I did small presentation.\\\nAnd job unrelated Idea, etc.\\\nAnd being a lead always led to to doubt.\n';
  const editor = open(md);
  const shown = markdownOf(editor);
  const fixes = ownersFixes(shown);
  assert.deepEqual(
    placeableInEditor(editor, shown, fixes),
    fixes.map(() => true),
  );
});

test("in every short document built from alike paragraphs, a fix lands exactly where it belongs or isn't made", async (t) => {
  const {
    open,
    plainPlaces,
    placeableInEditor,
    applyWithUndo,
    undoInEditor,
    editorMap,
  } = await setup(t);
  const s = "Ich habe das Hause gesehen.";
  const marked = (type, attrs) => [{ type, ...(attrs ? { attrs } : {}) }];
  // Kinds of paragraph that read alike, as pasting and typing leave them.
  const shapes = {
    X: () => P(T(s)),
    L: () => P(T(`1984. ${s}`)),
    E: () => ({ type: "paragraph" }),
    W: () => P(T("Ich habe das"), BR, T(" Hause gesehen.")),
    N: () => P(T(`${s}\u00a0`)),
    n: () => P(T(`${s}\u202f`)),
    S: () => P(T(`${s} `)),
    C: () =>
      P(
        T("Ich "),
        { ...T("habe"), marks: marked("comment", { id: "c" }) },
        T(" das Hause gesehen."),
      ),
    M: () =>
      P(
        T("Ich habe das "),
        { ...T("Hause"), marks: marked("comment", { id: "m" }) },
        T(" gesehen."),
      ),
    A: () =>
      P(
        T("Ich habe das "),
        { ...T("Hause"), marks: marked("link", { href: "https://e.com" }) },
        T(" gesehen."),
      ),
    I: () => ({
      type: "bulletList",
      content: [{ type: "listItem", content: [P(T(s))] }],
    }),
    H: () => ({ type: "heading", attrs: { level: 2 }, content: [T(s)] }),
    Q: () => ({ type: "blockquote", content: [P(T(s))] }),
    Y: () => P(T(s), BR, T(" mehr")),
    B: () => P(T("Ich habe  "), BR, T(" das Hause gesehen.")),
    K: () => P(T("Ich habe das Hause  "), BR, T("gesehen.")),
    // A line after Shift+Enter that the Markdown reads as a list item.
    J: () => P(T("Er sagte"), BR, T("- so das Hause gesehen.")),
    G: () => P(T("Er kam am"), BR, T("3. Mai, das Hause gesehen.")),
    D: () => P(T("Wir haben das Hause verkauft.")),
  };
  // What each kind reads as: a fix in a paragraph that reads like no other
  // in its document must be placed. Every kind but these reads as `s`.
  const reads = { D: "D", Y: "Y", J: "J", G: "G", E: "" };
  // Formatting fixes read the paragraph anew, which can't keep a comment,
  // a pasted "1984. " or spaces the Markdown drops: those are left out.
  const formatsAnew = new Set([..."XAIHQD"]);
  // In the test suite, 2–3 paragraphs of the kinds that have caught faults:
  // twins that differ by a trailing space, a pasted "1984.", spaces around
  // a line break and right after a word before one, an empty paragraph, a
  // comment. By hand, PROOFREAD_SWEEP=wide tries every kind and
  // PROOFREAD_SWEEP=deep eight kinds up to 4 paragraphs; run each alone,
  // with node --max-old-space-size=1024, and PROOFREAD_SHARD=k/n to split.
  const sweep = process.env.PROOFREAD_SWEEP;
  const names =
    sweep === "wide"
      ? Object.keys(shapes)
      : sweep === "deep"
        ? [..."XLEWNKID"]
        : [..."XNLBEMKJ"];
  const most = sweep === "deep" ? 4 : 3;
  const docs = [];
  const grow = (prefix) => {
    if (prefix.length >= 2) docs.push(prefix);
    if (prefix.length < most) for (const n of names) grow(prefix + n);
  };
  grow("");
  // By hand, PROOFREAD_SHARD=k/n tries every n-th document from the k-th,
  // to keep each run small.
  const [k, n] = (process.env.PROOFREAD_SHARD ?? "0/1").split("/").map(Number);
  const tried = docs.filter((_, i) => i % n === k);
  // One editor, its content set for each document: fast, and light.
  const editor = open("a");
  // A fresh state for each document, with the same plugins: the undo
  // history doesn't grow with every document tried.
  const { EditorState } = await import("@tiptap/pm/state");
  const load = (name) => {
    const doc = editor.schema.nodeFromJSON({
      type: "doc",
      content: [...name].map((n) => shapes[n]()),
    });
    editor.view.updateState(
      EditorState.create({ doc, plugins: editor.state.plugins }),
    );
  };

  // Each paragraph's text: a fix of formatting splits the text, not the
  // paragraph.
  const texts = () => {
    const all = [];
    editor.state.doc.descendants((node) => {
      if (!node.isTextblock) return true;
      all.push(node.textContent);
      return false;
    });
    // The editor adds an empty paragraph after a last quote, list or
    // heading once it is edited.
    return all.join("|").replace(/\|+$/, "");
  };
  // A plain fix and a fix of formatting, which reads its block anew.
  const kinds = [
    { insert: "Haus", text: "Haus" },
    { insert: "*Haus*", text: "Haus" },
  ];
  let cases = 0;
  let made = 0;
  // Documents whose blocks couldn't be found in the editor's own writing.
  let unfound = 0;
  const wrong = [];
  wrong.push = function (...items) {
    // Only the first few are kept in full; the rest are counted.
    for (const item of items)
      Array.prototype.push.call(this, this.length < 50 ? item : "…");
    return this.length;
  };
  for (const name of tried) {
    load(name);
    const md = markdownOf(editor);
    if (!editorMap(editor, md).ranges) unfound++;
    const original = texts();
    const shown = [];
    editor.state.doc.descendants((node, pos) => {
      if (!node.isText) return;
      for (
        let i = node.text.indexOf("Hause");
        i >= 0;
        i = node.text.indexOf("Hause", i + 1)
      )
        shown.push(pos + i);
    });
    const words = [];
    for (let i = md.indexOf("Hause"); i >= 0; i = md.indexOf("Hause", i + 1))
      words.push(i);
    if (words.length !== shown.length) {
      wrong.push(
        `${name}: ${words.length} in the Markdown, ${shown.length} shown`,
      );
      continue;
    }
    const fix = (w, k) => ({
      from: words[w],
      to: words[w] + 5,
      insert: kinds[k].insert,
      w,
    });
    const intended = (ws) => {
      let seen = 0;
      return original.replace(/Hause/g, (x) =>
        ws.includes(seen++) ? "Haus" : x,
      );
    };
    // Drawn, if at all, exactly on its own word: as the review draws it
    // (plainPlaces) and as the line beside the text finds it (map.pos).
    const plainFixes = words.map((_, w) => fix(w, 0));
    plainPlaces(editor, md, plainFixes).forEach((place, w) => {
      if (place && (place.from !== shown[w] || place.to !== shown[w] + 5))
        wrong.push(
          `${name}: word ${w} drawn at ${place.from}, belongs at ${shown[w]}`,
        );
    });
    const map = editorMap(editor, md);
    plainFixes.forEach((f, w) => {
      const from = map.pos(f.from, 1);
      const to = map.pos(f.to, -1);
      if (
        (from !== null && from !== shown[w]) ||
        (to !== null && to !== shown[w] + 5)
      )
        wrong.push(
          `${name}: word ${w} found at ${from}-${to}, belongs at ${shown[w]}`,
        );
    });
    // Comments and the words they cover, to see they keep their place.
    const comments = () => {
      const found = new Map();
      editor.state.doc.descendants((node) => {
        for (const m of node.marks)
          if (m.type.name === "comment")
            found.set(m.attrs.id, (found.get(m.attrs.id) ?? "") + node.text);
      });
      return [...found].map(([id, text]) => `${id}:${text}`).join(",");
    };
    const commentsBefore = comments();
    // The Markdown a little different from what the editor shows, in the
    // first paragraph (a comma after its first "Ich"): whatever is placed
    // changes exactly its own word in the editor.
    const ich = md.indexOf("Ich ");
    if (ich >= 0) {
      const odd = md.slice(0, ich + 3) + "," + md.slice(ich + 3);
      const shift = (at) => (at > ich ? at + 1 : at);
      words.forEach((_, w) => {
        const f = {
          from: shift(words[w]),
          to: shift(words[w]) + 5,
          insert: "Haus",
        };
        cases++;
        if (!placeableInEditor(editor, odd, [f])[0]) return;
        made++;
        assert.ok(applyWithUndo(editor, odd, [f]));
        if (texts() !== intended([w]))
          wrong.push(`${name} (Markdown differs): ${w} made ${texts()}`);
        load(name);
      });
    }
    const singles = words.flatMap((_, w) => kinds.map((_, k) => fix(w, k)));
    const alone = new Map(
      singles.map((f) => [f, placeableInEditor(editor, md, [f])[0]]),
    );
    // Never "never placed": in a paragraph that reads like no other, a
    // plain fix is placed, and a formatting fix where it can be read anew.
    const kindOf = [...name].filter((n) => n !== "E");
    const key = (n) => reads[n] ?? "s";
    singles.forEach((f) => {
      const shape = kindOf[f.w];
      const unique = kindOf.filter((n) => key(n) === key(shape)).length === 1;
      const must = f.insert === "Haus" || formatsAnew.has(shape);
      if (unique && must && !alone.get(f))
        wrong.push(`${name}: ${f.w}${f.insert} in ${shape} not placed`);
    });
    const sets = singles.map((f) => [f]);
    for (const a of singles)
      for (const b of singles) if (a.w < b.w) sets.push([a, b]);
    for (const set of sets) {
      cases++;
      const placed = placeableInEditor(editor, md, set);
      // A fix's place doesn't depend on another's: placed together as
      // alone, never lost because of the other.
      if (!placed || placed.some((p, i) => p !== alone.get(set[i]))) {
        wrong.push(
          `${name}: ${set.map((f) => `${f.w}${f.insert}`)} placed ${placed}, alone ${set.map((f) => alone.get(f))}`,
        );
        continue;
      }
      const ok = set.filter((_, i) => placed[i]);
      if (!ok.length) continue;
      made++;
      // All at once, as Accept all: the very Markdown intended (so marks
      // such as the italic are right too), comments where they were, and
      // Undo brings back exactly what was there.
      const undo = applyWithUndo(editor, md, ok);
      assert.ok(undo);
      const label = `${name}: ${ok.map((f) => `${f.w}${f.insert}`)}`;
      if (texts() !== intended(ok.map((f) => f.w)))
        wrong.push(`${label} made ${texts()}`);
      let expected = md;
      for (const f of [...ok].sort((a, b) => b.from - a.from))
        expected = expected.slice(0, f.from) + f.insert + expected.slice(f.to);
      if (markdownOf(editor).trimEnd() !== expected.trimEnd())
        wrong.push(`${label} wrote ${JSON.stringify(markdownOf(editor))}`);
      // A comment covers the same words, the fixed one fixed.
      const sameWords = (c) => c.replace(/Haus(?!e)/g, "Hause");
      if (sameWords(comments()) !== sameWords(commentsBefore))
        wrong.push(
          `${label} moved comments: ${comments()} were ${commentsBefore}`,
        );
      if (
        !undoInEditor(editor, undo) ||
        markdownOf(editor).trimEnd() !== md.trimEnd() ||
        comments() !== commentsBefore
      )
        wrong.push(`${label} undone to ${JSON.stringify(markdownOf(editor))}`);
      load(name);
      if (ok.length < 2) continue;
      // One by one, as accepting each: the second against the text the
      // first left, its place moved by the first's change.
      assert.ok(applyWithUndo(editor, md, [ok[0]]));
      const now = markdownOf(editor);
      const shift = now.length - md.length;
      const second = {
        ...ok[1],
        from: ok[1].from + shift,
        to: ok[1].to + shift,
      };
      if (
        now.slice(second.from, second.to) === "Hause" &&
        placeableInEditor(editor, now, [second])[0]
      ) {
        assert.ok(applyWithUndo(editor, now, [second]));
        if (texts() !== intended(ok.map((f) => f.w)))
          wrong.push(
            `${name}: one by one ${ok.map((f) => `${f.w}${f.insert}`)} made ${texts()}`,
          );
      } else if (texts() !== intended([ok[0].w]))
        wrong.push(
          `${name}: first of ${ok.map((f) => `${f.w}${f.insert}`)} made ${texts()}`,
        );
      load(name);
    }
  }
  t.diagnostic(
    `${tried.length} documents, ${cases} cases, ${made} made, ${wrong.length} wrong, ${unfound} without the block table`,
  );
  assert.deepEqual(wrong.slice(0, 20), []);
  assert.ok(made > cases / 5, `${made} of ${cases}`);
});

test("a fix on the last word before a line break's spaces leaves the spaces where they are", async (t) => {
  const { open, placeableInEditor, plainPlaces, applyWithUndo } =
    await setup(t);
  for (const space of [" ", "  ", "\t", " ", " "]) {
    const doc = () =>
      open("a", (json) => {
        json.content = [
          P(T(`Ich habe das eins zwei${space}`), BR, T("Haus gesehen.")),
        ];
        return json;
      });
    let editor = doc();
    const md = markdownOf(editor);
    const end = md.indexOf("zwei") + 4;
    for (const [what, change] of [
      ["an insertion after the word", { from: end, to: end, insert: "." }],
      ["the word replaced", at(md, "zwei", "zwo")],
      ["a word deleted", { from: end - 5, to: end, insert: "" }],
    ]) {
      editor = doc();
      const name = `${JSON.stringify(space)}: ${what}`;
      assert.deepEqual(placeableInEditor(editor, md, [change]), [true], name);
      const place = plainPlaces(editor, md, [change])[0];
      assert.equal(
        editor.state.doc.textBetween(place.from, place.to),
        md.slice(change.from, change.to),
        name,
      );
      assert.ok(applyWithUndo(editor, md, [change]), name);
      assert.equal(
        markdownOf(editor),
        md.slice(0, change.from) + change.insert + md.slice(change.to),
        name,
      );
    }
  }
});

test("an insertion at the edge of bold, italic or a link is made exactly or not at all", async (t) => {
  const { open, placeableInEditor, applyWithUndo } = await setup(t);
  for (const file of ["a **wor** b", "a *wor* b", "a [wor](https://e.com) b"]) {
    for (const inside of [true, false]) {
      const editor = open(file);
      const md = markdownOf(editor);
      // Right after "wor": inside the mark's syntax, or after it closes.
      const end = md.indexOf("wor") + 3;
      const at_ = inside ? end : md.indexOf(" b");
      const change = { from: at_, to: at_, insert: "d" };
      const placed = placeableInEditor(editor, md, [change])[0];
      if (!placed) continue;
      assert.ok(applyWithUndo(editor, md, [change]), file);
      assert.equal(
        markdownOf(editor).trimEnd(),
        (md.slice(0, at_) + "d" + md.slice(at_)).trimEnd(),
        `${file}, ${inside ? "inside" : "after"}`,
      );
    }
  }
});

test("a plain fix is placed whatever else differs in its paragraph, and only there", async (t) => {
  const { open, placeableInEditor, applyWithUndo, plainPlaces } =
    await setup(t);
  // Files from elsewhere whose paragraph reads a little differently in
  // the editor than in the Markdown, in another line or near the fix.
  const differences = [
    ["a lone star", "Die Lehrer*innen kamen."],
    ["a web address", "Mehr auf https://example.com dazu."],
    ["a single-tilde strike", "Er ~sagte~ es."],
    ["an escape", "Fünf \\* drei."],
    ["an entity", "Tom &amp; Jerry."],
    ["an autolink", "Siehe <https://example.com>."],
  ];
  let placed = 0;
  for (const [what, line] of differences)
    for (const near of [false, true]) {
      const lines = near
        ? [`So my toxicity ${line} compass is not perfect.`, "The end."]
        : [line, "So my toxicity compass is not perfect.", "The end."];
      const file =
        lines.join("  \n") + "\n\nSo my toxicity compass is not perfect.\n";
      const editor = open(file);
      // The proofread works on the editor's own writing of the file.
      const md = markdownOf(editor);
      const before = textsOf(editor);
      const fix = at(md, "toxicity", "toxic");
      const name = `${what}${near ? ", near" : ""}`;
      assert.deepEqual(placeableInEditor(editor, md, [fix]), [true], name);
      placed++;
      const place = plainPlaces(editor, md, [fix])[0];
      assert.equal(
        editor.state.doc.textBetween(place.from, place.to),
        "toxicity",
        name,
      );
      assert.ok(applyWithUndo(editor, md, [fix]), name);
      assert.deepEqual(
        textsOf(editor),
        [before[0].replace("toxicity", "toxic"), ...before.slice(1)],
        name,
      );
    }
  t.diagnostic(`${placed} of ${differences.length * 2} placed`);
});

test("a fix that can't be made in the visual editor says why, with where the two texts first differ", async (t) => {
  const { open, whyNotPlaced } = await setup(t);
  const editor = open("a", (json) => {
    json.content = [
      P(T("Ich habe das Hause gesehen.")),
      P(T("Ich habe das Hause gesehen.")),
    ];
    return json;
  });
  const md = markdownOf(editor);
  // Placeable: no reason.
  assert.equal(whyNotPlaced(editor, md, at(md, "Hause", "Haus")), null);
  // A Markdown that isn't the editor's writing of its content: its blocks
  // can't be found in it, said so, with the Markdown's paragraph shown and
  // its unusual characters as code points.
  const odd = md.replace("das Hause", "das\u200bHause");
  const why = whyNotPlaced(editor, odd, at(odd, "Hause", "Haus"));
  assert.match(why.rule, /can.t be found/);
  assert.match(why.markdown, /\[U\+200B\]/);
  assert.equal(why.editor, null);
  // Formatting: its own rule.
  const bold = whyNotPlaced(editor, odd, at(odd, "Hause", "**Hause**"));
  assert.match(bold.rule, /formatting/);

  // In a footnote definition, which the Markdown reader doesn't read as
  // text: said so, and not drawn at the next paragraph's start.
  const { editorMap } = await setup(t);
  const file = "Erst hier.\n\n[^1]: Ein Fusnote steht.\n\nDanach kommt mehr.\n";
  const notes = open(file);
  const fix = at(file, "Fusnote", "Fußnote");
  assert.match(
    whyNotPlaced(notes, file, fix).rule,
    /aren’t read as text|aren't read as text/,
  );
  assert.equal(editorMap(notes, file).pos(fix.from, 1), null);
});

test("in documents opened from a file, a fix lands exactly where it belongs or isn't made", async (t) => {
  const { open, plainPlaces, placeableInEditor, applyWithUndo, editorMap } =
    await setup(t);
  // Paragraphs as a file from elsewhere has them, where the app's Markdown
  // reader and the editor each see something the other doesn't, and lines
  // the reader splits differently (a wrapped "3. ", "- ", "# ", "> ").
  const shapes = {
    X: "Ich habe das Hause gesehen.",
    F: "Ich habe[^1] das Hause gesehen.",
    D: "[^1]: Ich habe das Hause gesehen.",
    T: "Ich <Name> habe das Hause gesehen.",
    S: "Die Lehrer*innen haben das Hause gesehen.",
    U: "Ich habe https://e.com das Hause gesehen.",
    W: "Ich habe [[Ziel|Wort]] das Hause gesehen.",
    R: "Ich habe [x][ref] das Hause gesehen.",
    N: "Ich habe&nbsp;das Hause gesehen.",
    B: "Ich habe<br>das Hause gesehen.",
    K: "Ich habe ~x~ das Hause gesehen.",
    M: "Er kam am\n3. Mai, das Hause gesehen.",
    L: "Er sagte\n- so das Hause gesehen.",
    H: "Er sagte\n# so das Hause gesehen.",
    Q: "Er sagte\n> so das Hause gesehen.",
    E: "Wir haben das Hause verkauft.",
  };
  const names = Object.keys(shapes);
  const sweep = process.env.PROOFREAD_SWEEP;
  const docs = [];
  for (const a of names)
    for (const b of names) {
      docs.push(a + b);
      for (const c of names) docs.push(a + b + c);
    }
  // In the suite, every two-paragraph document and a sample of the longer
  // ones; by hand (PROOFREAD_SWEEP=wide) all of them.
  const tried = docs.filter(
    (name, i) => sweep === "wide" || name.length === 2 || i % 20 === 0,
  );
  const editor = open("a");
  const { EditorState } = await import("@tiptap/pm/state");
  const load = (md) =>
    editor.view.updateState(
      EditorState.create({
        doc: editor.schema.nodeFromJSON(editor.markdown.parse(md)),
        plugins: editor.state.plugins,
      }),
    );
  const texts = () => {
    const all = [];
    editor.state.doc.descendants((node) => {
      if (!node.isTextblock) return true;
      all.push(node.textContent);
      return false;
    });
    return all.join("|").replace(/\|+$/, "");
  };
  let cases = 0;
  let made = 0;
  let singles = 0;
  let unfound = 0;
  const wrong = [];
  for (const name of tried) {
    const file = [...name].map((n) => shapes[n]).join("\n\n") + "\n";
    load(file);
    // The proofread works on the editor's own writing of the file.
    const md = markdownOf(editor);
    if (!editorMap(editor, md).ranges) unfound++;
    const original = texts();
    const shown = [];
    editor.state.doc.descendants((node, pos) => {
      if (!node.isText) return;
      for (
        let i = node.text.indexOf("Hause");
        i >= 0;
        i = node.text.indexOf("Hause", i + 1)
      )
        shown.push(pos + i);
    });
    const fixes = [];
    for (let i = md.indexOf("Hause"); i >= 0; i = md.indexOf("Hause", i + 1))
      fixes.push({ from: i, to: i + 5, insert: "Haus", k: fixes.length });
    if (fixes.length !== shown.length) {
      wrong.push(`${name}: ${fixes.length} written, ${shown.length} shown`);
      continue;
    }
    const intended = (ks) => {
      let seen = 0;
      return original.replace(/Hause/g, (x) =>
        ks.includes(seen++) ? "Haus" : x,
      );
    };
    const map = editorMap(editor, md);
    const places = plainPlaces(editor, md, fixes);
    const alone = fixes.map((f) => placeableInEditor(editor, md, [f])[0]);
    fixes.forEach((f, k) => {
      cases++;
      singles++;
      // Drawn, if at all, exactly on its own word.
      for (const pos of [places[k]?.from, map.pos(f.from, 1)])
        if (pos != null && pos !== shown[k])
          wrong.push(`${name}: ${k} drawn at ${pos}, belongs at ${shown[k]}`);
      if (!alone[k]) return;
      made++;
      assert.ok(applyWithUndo(editor, md, [f]));
      if (texts() !== intended([k]))
        wrong.push(`${name}: ${k} made ${texts()}`);
      load(file);
    });
    // In pairs, each placed as alone.
    for (let a = 0; a < fixes.length; a++)
      for (let b = a + 1; b < fixes.length; b++) {
        cases++;
        const both = placeableInEditor(editor, md, [fixes[a], fixes[b]]);
        if (!both || both[0] !== alone[a] || both[1] !== alone[b])
          wrong.push(
            `${name}: ${a},${b} placed ${both}, alone ${alone[a]},${alone[b]}`,
          );
      }
  }
  t.diagnostic(
    `${tried.length} documents, ${cases} cases, ${made} of ${singles} single fixes placed, ${wrong.length} wrong, ${unfound} without the block table`,
  );
  assert.deepEqual(wrong.slice(0, 20), []);
});

test("a fix in a file never lands in a footnote or a twin the Markdown reader can't see the same way", async (t) => {
  const { open, placeableInEditor, applyWithUndo } = await setup(t);
  for (const [file, word, fixed, which] of [
    [
      "Sie sagte[^1] das gestern.\n\nAnderes hier.\n\n[^1]: Sie sagte das gestern.\n",
      "gestern",
      "heute",
      0,
    ],
    [
      "Die Lehrer*innen kommen morgen.\n\nWeiter.\n\n[^1]: Die Lehrerinnen kommen morgen.\n",
      "kommen",
      "gehen",
      0,
    ],
    [
      "Er nickte* leise.\n\nEr nickte leise.\n\nEr nickte leise.\n\nEr nickte<br>leise.\n",
      "leise",
      "laut",
      1,
    ],
  ]) {
    const editor = open(file);
    const before = [];
    editor.state.doc.forEach((node) => before.push(node.textContent));
    let from = -1;
    for (let n = 0; n <= which; n++) from = file.indexOf(word, from + 1);
    const fix = { from, to: from + word.length, insert: fixed };
    if (!placeableInEditor(editor, file, [fix])[0]) continue;
    assert.ok(applyWithUndo(editor, file, [fix]), file);
    const after = [];
    editor.state.doc.forEach((node) => after.push(node.textContent));
    // Only the paragraph the fix is in changed.
    const p = file.slice(0, from).split("\n\n").length - 1;
    assert.deepEqual(
      after,
      before.map((text, i) => (i === p ? text.replace(word, fixed) : text)),
      file,
    );
  }
});

test("one paragraph that the Markdown splits differently costs no fix anywhere", async (t) => {
  const { open, placeableInEditor, applyWithUndo } = await setup(t);
  for (const file of [
    "Erster Absatz mit Fehler hier.\n\nZweiter Absatz, ganz anders.\n\nEr kam am\n3. Mai zurück, sagte sie.\n\nVierter Absatz mit Fehler da.\n",
    "Erster Absatz mit Fehler hier.\n\nZweiter Absatz, ganz anders.\n\nEr sagte\n> so nicht.\n\nVierter Absatz mit Fehler da.\n",
    "Er sagte\n> so nicht.\n\nGleich hier.\n\nGleich hier.\n\nEr kam am\n3. Mai.\n",
  ]) {
    const editor = open(file);
    const md = markdownOf(editor);
    const words = ["Fehler", "hier", "sagte", "Mai"];
    const fixes = [];
    for (const w of words)
      for (let i = md.indexOf(w); i >= 0; i = md.indexOf(w, i + 1))
        fixes.push({ from: i, to: i + w.length, insert: `${w}x`, w });
    // Every fix is placed, and each makes exactly its own word.
    assert.deepEqual(
      placeableInEditor(editor, md, fixes),
      fixes.map(() => true),
      file,
    );
    for (const f of fixes) {
      const one = open(file);
      assert.ok(applyWithUndo(one, md, [f]));
      assert.equal(
        markdownOf(one).trimEnd(),
        (md.slice(0, f.from) + f.insert + md.slice(f.to)).trimEnd(),
        `${file}: ${f.w}`,
      );
    }
  }
});

test("a switch between the stored form and the editor's keeps every suggestion whose own words are the same", async (t) => {
  const { open } = await setup(t);
  const { fineChanges } = await load("core/fineChanges.ts");
  const { applyChanges, mapExact } = await load("core/textChanges.ts");
  const word = /\p{L}+/gu;
  // Carries each word of `from` over to `to`, as the engine carries a
  // suggestion: lost once a change touches it.
  const kept = (from, to) => {
    const changes = fineChanges(from, to);
    assert.equal(applyChanges(from, changes), to);
    return [...from.matchAll(word)].filter((m) => {
      const range = mapExact(changes, {
        from: m.index,
        to: m.index + m[0].length,
      });
      return range && to.slice(range.from, range.to) === m[0];
    }).length;
  };
  const stored = {
    bullets: Array.from(
      { length: 40 },
      (_, i) => `* item number ${i} has words`,
    ).join("\n"),
    setext: "Title of it\n===========\n\nSome __bold words__ and more.\n\n"
      .repeat(3)
      .trim(),
    italic: Array.from(
      { length: 300 },
      (_, i) => `Paragraph ${i} has _one italic_ word in it.`,
    ).join("\n\n"),
    breaks: "A line ends here  \nand goes on  \nto the end.",
    emphasis: "Some text.\n\n_teh_ typo after the short word.",
    table: "| a | b |\n|---|---|\n| _teh_ typo after the short word. | x |",
    quoted: "> * _teh_ typo after the short word.\n>   more\n> * two",
    numbered: "Title\n=====\n\n1) one\n2) _teh_ word\n\nEnd.",
  };
  for (const [name, markdown] of Object.entries(stored)) {
    const written = markdownOf(open(markdown));
    if (name !== "breaks") assert.notEqual(written, markdown, name);
    const words = [...markdown.matchAll(word)].length;
    assert.equal(kept(markdown, written), words, `${name}, to the editor's`);
    assert.equal(kept(written, markdown), words, `${name}, to the stored`);
  }
});

test("the comparison of two forms gives back the other text exactly, with the fewest changed characters", async () => {
  const { fineChanges } = await load("core/fineChanges.ts");
  const { applyChanges } = await load("core/textChanges.ts");
  // The fewest changed characters, by the textbook table.
  const fewest = (a, b) => {
    let row = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++)
        next[j] =
          a[i - 1] === b[j - 1]
            ? row[j - 1]
            : 1 + Math.min(row[j], next[j - 1]);
      row = next;
    }
    return row[b.length];
  };
  // As the browser's editor writes it, with an empty line more between
  // blocks: each "teh" stays untouched, both ways.
  const stored =
    "_teh_ typo after the short word.\n\n| a | b |\n|---|---|\n| _teh_ typo after the short word. | x |\n\n> * _teh_ typo after the short word.\n> * two\n";
  const written =
    "*teh* typo after the short word.\n\n\n| a                                | b   |\n| -------------------------------- | --- |\n| *teh* typo after the short word. | x   |\n\n\n> - *teh* typo after the short word.\n> - two\n\n";
  for (const [a, b] of [
    [stored, written],
    [written, stored],
  ]) {
    const changes = fineChanges(a, b);
    assert.equal(applyChanges(a, changes), b);
    for (const m of a.matchAll(/teh/g))
      assert.ok(
        !changes.some((c) => c.from < m.index + 3 && c.to > m.index),
        JSON.stringify(changes),
      );
  }
  let seed = 7;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const piece = () =>
    Array.from({ length: random(12) }, () => "ab_*\n -#x"[random(10)]).join("");
  for (let n = 0; n < 3000; n++) {
    const a = piece() + piece();
    const b = piece() + a.slice(random(a.length + 1)) + piece();
    const changes = fineChanges(a, b);
    assert.equal(applyChanges(a, changes), b, JSON.stringify([a, b]));
    const cost = changes.reduce(
      (n, c) => n + c.to - c.from + c.insert.length,
      0,
    );
    // Exact within a line; lines are compared first, so across lines it
    // may cost more, never less.
    if (!a.includes("\n") && !b.includes("\n"))
      assert.equal(cost, fewest(a, b), JSON.stringify([a, b]));
    else assert.ok(cost >= fewest(a, b));
  }
});
