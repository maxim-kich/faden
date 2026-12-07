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

test("an edit whose place can't be confirmed is left out; the others are made", async (t) => {
  const { open, placeableInEditor, applyWithUndo } = await setup(t);
  // Read alone, "[site][1]" is plain text, while the editor shows a link:
  // a syntax fix in that paragraph can't be confirmed.
  const file =
    "See [site][1] and bold me.\n\nAnother adress here.\n\n[1]: http://x.y\n";
  const editor = open(file);
  const changes = [
    at(file, "bold me", "**bold me**"),
    at(file, "adress", "address"),
  ];
  assert.deepEqual(placeableInEditor(editor, file, changes), [false, true]);
  assert.equal(applyWithUndo(editor, file, changes), null, "not all of them");
  assert.ok(applyWithUndo(editor, file, [changes[1]]));
  assert.match(markdownOf(editor), /Another address here\./);
  assert.match(markdownOf(editor), /bold me\./);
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

test("blocks that don't line up are paired in order, and words that could be in two of them are left out", async (t) => {
  const { open, placeableInEditor, applyWithUndo } = await setup(t);
  const para = (text) => ({
    type: "paragraph",
    content: [{ type: "text", text }],
  });
  // Two pasted paragraphs the Markdown reads as one list: in order, each
  // fix goes to its own paragraph.
  let editor = open("Один сабака.\n\nx\n\ny\n\nТри сабака.", (json) => {
    json.content[1] = para("1984. Карова ушла.");
    json.content[2] = para("1985. Карова ушла.");
    return json;
  });
  let md = markdownOf(editor);
  const second = at(md, "Карова", "Корова", 1);
  assert.deepEqual(placeableInEditor(editor, md, [second]), [true]);
  assert.ok(applyWithUndo(editor, md, [second]));
  const texts = [];
  editor.state.doc.forEach((node) => texts.push(node.textContent));
  assert.deepEqual(texts.slice(1, 3), [
    "1984. Карова ушла.",
    "1985. Корова ушла.",
  ]);

  // One reading block left over against two editor blocks that both hold
  // its words: unsure, left out; the others stand.
  editor = open("Один сабака.\n\nx\n\ny\n\nТри сабака.", (json) => {
    json.content[1] = para("1984. Карова ушла.");
    json.content[2] = para("А потом: Карова ушла.");
    return json;
  });
  md = "Один сабака.\n\n1. Карова ушла.\n\nТри сабака.";
  const changes = [
    at(md, "сабака", "собака"),
    at(md, "Карова", "Корова"),
    at(md, "сабака", "собака", 1),
  ];
  assert.deepEqual(placeableInEditor(editor, md, changes), [true, false, true]);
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
    const placed = placeableInEditor(editor, md, [first]);
    if (placed[0]) {
      assert.ok(applyWithUndo(editor, md, [first]));
      assert.equal(textsOf(editor)[1], before[1], "the other paragraph");
      assert.match(textsOf(editor)[0], /Er sagte dass/);
    }
    // With the other paragraph's own fix too: whatever is placed lands in
    // its own paragraph, and an unsure one never costs the other.
    const fresh = open("a\n\nb", (json) => {
      json.content = [P(T("Er sagte das"), BR, T(" gestern")), second];
      return json;
    });
    const both = [first, at(md, "das", "dass", 1)];
    const placedBoth = placeableInEditor(fresh, md, both);
    assert.notDeepEqual(placedBoth, null);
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
  if (placeableInEditor(one, md, [change])[0]) {
    assert.ok(applyWithUndo(one, md, [change]));
    assert.match(textsOf(one)[0], /^Er sagte dass/);
    assert.match(textsOf(one)[0], /Er sagte das gestern\. Ende$/);
  }
});

test("a paragraph that reads like a list never takes the next paragraph's place", async (t) => {
  const { open, placeableInEditor, applyWithUndo, editorMap } = await setup(t);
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
    const listed = content.findIndex((p) =>
      p.content[0].text.startsWith("1984."),
    );
    const fix = at(md, "teh", "the");
    // Drawn, if at all, in its own paragraph.
    const map = editorMap(editor, md);
    const from = map.pos(fix.from, 1);
    if (from !== null)
      assert.equal(editor.state.doc.resolve(from).index(0), listed);
    if (placeableInEditor(editor, md, [fix])[0]) {
      assert.ok(applyWithUndo(editor, md, [fix]));
      const texts = textsOf(editor);
      assert.match(texts[listed], /the cat/);
      assert.match(texts[listed + 1], /teh cat/);
    }
  }
});

test("a fix that would start a line with list or heading syntax never leaves a paragraph the file reads otherwise", async (t) => {
  const { open, placeableInEditor, applyWithUndo } = await setup(t);
  for (const insert of ["1. Cat", "- Cat", "+ Cat", "2) Cat", "# Cat"]) {
    const editor = open("q\n\ncat sat here\n\nr");
    const md = markdownOf(editor);
    const fix = at(md, "cat", insert);
    if (!placeableInEditor(editor, md, [fix])[0]) continue;
    assert.ok(applyWithUndo(editor, md, [fix]), insert);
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
