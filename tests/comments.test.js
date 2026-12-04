import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import ts from "typescript";

// Loads src/ modules (TS and TSX) for Node, as editor-preservation does.
function compile(file) {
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
}
const load = (path) =>
  import(compile(new URL(`../src/${path}`, import.meta.url)));

/** A DOM for TipTap, restored after the test. */
function withDom(t) {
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
    "CSS",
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
          : key === "CSS"
            ? { escape: (s) => s.replace(/["\\]/g, "\\$&") }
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
  return editors;
}

async function setup(t) {
  const editors = withDom(t);
  const { baseExtensions } = await load("richExtensions.tsx");
  const marks = await load("commentMark.ts");
  const { Editor } = await import("@tiptap/core");
  const scans = [];
  const hub = {
    add() {},
    activate() {},
    scanned: (_editor, scan) => scans.push(scan),
  };
  const make = (content, contentType = "markdown") => {
    const editor = new Editor({
      element: document.createElement("div"),
      extensions: [...baseExtensions(), marks.CommentMark.configure({ hub })],
      content,
      contentType,
    });
    editors.push(editor);
    return editor;
  };
  /** Selects the first occurrence of `words` and comments on it. */
  const commentOn = (editor, words) => {
    const { text, position } = marks.scanDoc(editor.state.doc);
    const at = text.indexOf(words);
    assert.ok(at >= 0, `“${words}” is in the text`);
    editor.commands.setTextSelection({
      from: position(at, "from"),
      to: position(at + words.length, "to"),
    });
    return marks.markSelection(editor);
  };
  const where = (editor, comment) => {
    const scan = marks.scanDoc(editor.state.doc);
    const r = scan.ranges.get(comment.id);
    return r ? scan.text.slice(r.from, r.to) : null;
  };
  return { ...marks, make, commentOn, where, scans };
}

const sample = `# A chapter

The rain came in **sideways** that night, and Mara counted the boats.

- one list item
- another with *emphasis* and [a link](https://example.com)

> A quotation, set apart.

Last line with \`code\` in it.
`;

test("a comment's highlight writes nothing into the Markdown", async (t) => {
  const { make, commentOn } = await setup(t);
  const editor = make(sample);
  const before = editor.getMarkdown();
  for (const words of [
    "rain came in sideways",
    "sideways that",
    "Mara counted the boats.\none list",
    "emphasis and a link",
    "quotation",
    "line with code in",
  ])
    assert.ok(commentOn(editor, words), words);
  assert.equal(editor.getMarkdown(), before);
  assert.doesNotMatch(editor.getMarkdown(), /comment/);
  // The saved editor content keeps the marks, so a reload needs no search.
  assert.match(JSON.stringify(editor.getJSON()), /"type":"comment"/);
});

test("the HTML that leaves the editor has no comments; a dragged passage keeps its own", async (t) => {
  const { make, commentOn } = await setup(t);
  const editor = make("Some **bold words** here.");
  commentOn(editor, "words here");
  editor.commands.selectAll();
  const content = editor.state.selection.content();
  const { dom, slice } = editor.view.serializeForClipboard(content);
  assert.doesNotMatch(dom.innerHTML, /comment/);
  assert.match(dom.innerHTML, /<strong>bold words<\/strong> here\./);
  // What a drag within the editor moves.
  assert.match(JSON.stringify(slice.toJSON()), /"type":"comment"/);
});

test("a passage keeps its comment as the text around and inside it changes", async (t) => {
  const { make, commentOn, where } = await setup(t);
  const editor = make(sample);
  const c = commentOn(editor, "Mara counted the boats");
  assert.equal(c.quote, "Mara counted the boats");
  // Typing before the passage moves it.
  editor.commands.insertContentAt(1, "Prologue: ");
  // Typing inside it grows it.
  const { text, position } = (await load("commentMark.ts")).scanDoc(
    editor.state.doc,
  );
  editor.commands.insertContentAt(
    position(text.indexOf("the boats"), "from"),
    "all ",
  );
  assert.equal(where(editor, c), "Mara counted all the boats");
  // Typing right after it doesn't.
  const after = (await load("commentMark.ts")).scanDoc(editor.state.doc);
  const end = after.ranges.get(c.id).to;
  editor.commands.insertContentAt(after.position(end, "to"), " again");
  assert.equal(where(editor, c), "Mara counted all the boats");
});

test("deleting a passage orphans its comment; undo and redo bring it back and take it again", async (t) => {
  const { make, commentOn, where, scanDoc, applyScan } = await setup(t);
  const editor = make(sample);
  const c = commentOn(editor, "counted the boats");
  let comments = [c];
  const scan = scanDoc(editor.state.doc);
  const r = scan.ranges.get(c.id);
  editor.commands.deleteRange({
    from: scan.position(r.from - 5, "from"),
    to: scan.position(r.to, "to"),
  });
  comments = applyScan(comments, scanDoc(editor.state.doc));
  assert.equal(comments[0].orphaned, true);
  assert.equal(comments[0].quote, "counted the boats");
  editor.commands.undo();
  assert.equal(where(editor, c), "counted the boats");
  comments = applyScan(comments, scanDoc(editor.state.doc));
  assert.equal(comments[0].orphaned, undefined);
  editor.commands.redo();
  assert.equal(where(editor, c), null);
  assert.equal(
    applyScan(comments, scanDoc(editor.state.doc))[0].orphaned,
    true,
  );
});

test("undo after commenting undoes the writing, not the comment", async (t) => {
  const { make, commentOn, where } = await setup(t);
  const editor = make("First words.\n");
  editor.commands.insertContentAt(editor.state.doc.content.size - 1, " More.");
  const c = commentOn(editor, "First");
  editor.commands.undo();
  assert.equal(editor.getMarkdown().trim(), "First words.");
  assert.equal(where(editor, c), "First");
});

test("comments find their passage again after the Markdown changed elsewhere", async (t) => {
  const { make, commentOn, attachComments, applyScan, scanDoc, where } =
    await setup(t);
  const editor = make(sample);
  const kept = commentOn(editor, "counted the boats");
  const edited = commentOn(editor, "A quotation, set apart");
  const gone = commentOn(editor, "another with emphasis");
  const comments = applyScan([kept, edited, gone], scanDoc(editor.state.doc));
  // Edited in the source view: text added before, a word changed inside a
  // passage, one passage deleted. The editor reloads from Markdown.
  const markdown = sample
    .replace("# A chapter", "# A chapter\n\nA new opening paragraph.")
    .replace("A quotation, set apart.", "A quotation, kept apart.")
    .replace(
      "- another with *emphasis* and [a link](https://example.com)\n",
      "",
    );
  const reloaded = make(markdown);
  const next = attachComments(reloaded, comments);
  assert.equal(where(reloaded, kept), "counted the boats");
  assert.equal(where(reloaded, edited), "A quotation, kept apart");
  assert.equal(where(reloaded, gone), null);
  assert.deepEqual(
    next.map((c) => !!c.orphaned),
    [false, false, true],
  );
  assert.equal(next[2].quote, "another with emphasis");
  assert.equal(reloaded.getMarkdown(), make(markdown).getMarkdown());
});

test("a repeated phrase is matched by its context, and an orphan doesn't latch onto a stray copy", async (t) => {
  const { make, commentOn, attachComments, applyScan, scanDoc, where } =
    await setup(t);
  const text = "The door was open.\n\nShe left. The door was open.\n";
  const editor = make(text);
  const { position, text: plain } = scanDoc(editor.state.doc);
  const second = plain.lastIndexOf("The door");
  editor.commands.setTextSelection({
    from: position(second, "from"),
    to: position(second + 8, "to"),
  });
  const c = applyScan(
    [editor.commands && (await load("commentMark.ts")).markSelection(editor)],
    scanDoc(editor.state.doc),
  )[0];
  assert.equal(c.anchor.offset, second);
  const reloaded = make("Intro.\n\n" + text);
  attachComments(reloaded, [c]);
  const scan = scanDoc(reloaded.state.doc);
  assert.equal(scan.ranges.get(c.id).from, scan.text.lastIndexOf("The door"));

  // Its passage deleted, the comment stays orphaned when the same words
  // appear somewhere unrelated.
  const lone = commentOn(make("A cat sat here quietly.\n"), "cat");
  const orphan = { ...lone, orphaned: true };
  const elsewhere = make("Completely different words, and a cat.\n");
  assert.equal(attachComments(elsewhere, [orphan])[0].orphaned, true);
  assert.equal(where(elsewhere, orphan), null);
  // …but returns when its passage does (an older version restored).
  const restored = make("A cat sat here quietly.\n");
  assert.equal(attachComments(restored, [orphan])[0].orphaned, undefined);
  assert.equal(where(restored, orphan), "cat");
});

test("highlights of deleted comments are dropped and pasted copies don't duplicate a comment", async (t) => {
  const { make, commentOn, attachComments, scanDoc, removeCommentMark } =
    await setup(t);
  const editor = make(sample);
  const a = commentOn(editor, "rain came");
  const b = commentOn(editor, "quotation");
  const content = editor.getJSON();
  const reopened = make(content, "json");
  attachComments(reopened, [a]);
  assert.deepEqual([...scanDoc(reopened.state.doc).ranges.keys()], [a.id]);
  removeCommentMark(reopened, a.id);
  assert.equal(scanDoc(reopened.state.doc).ranges.size, 0);
  assert.ok(b);
});

test("a comment over any formatting boundary leaves the Markdown byte for byte", async (t) => {
  const { make, scanDoc, markSelection } = await setup(t);
  const doc = `# Title with **bold** words

Plain then **a bold phrase here** and *an italic run* with ~~struck words~~ and \`inline code\` and [a linked phrase](https://example.com/x "Title") then ***both marks*** end.

Second paragraph has _underscored_ and __strong__ text.

- first item with **bold**
- second item [link](https://example.com)
  - nested *item*

1. numbered **one**
2. numbered two

> quoted **bold** and *italic*

| Head **one** | Head two |
| --- | --- |
| cell *with* text | cell [link](https://example.com) |

Last line.
`;
  const ranges = [
    "a bold",
    "phrase here** and",
    "bold phrase",
    "then a bold phrase here and an",
    "italic",
    "an italic run with struck",
    "struck",
    "words and inline",
    "code and a linked",
    "and a linked",
    "linked phrase",
    "phrase then both",
    "both",
    "marks end",
    "underscored and strong",
    "Title with bold",
    "item with bold\nsecond item link",
    "link\nnested item",
    "one\nnumbered two",
    "quoted bold and italic",
    "Head one",
    "one\nHead two",
    "with text",
    "text\ncell link",
    "end.\nSecond paragraph",
  ].map((r) => r.replace(/\*\*/g, ""));
  const original = make(doc).getMarkdown();
  for (const words of ranges) {
    const editor = make(doc);
    const { text, position } = scanDoc(editor.state.doc);
    const at = text.indexOf(words);
    assert.ok(at >= 0, `“${words}” is in the text`);
    editor.commands.setTextSelection({
      from: position(at, "from"),
      to: position(at + words.length, "to"),
    });
    assert.ok(markSelection(editor), words);
    assert.equal(editor.getMarkdown(), original, `comment on “${words}”`);
  }
  // And with every one of them at once, overlapping.
  // Inline code takes no other marks, so a comment can't sit on code
  // alone (a passage that includes code is fine, as above).
  {
    const editor = make(doc);
    const { text, position } = scanDoc(editor.state.doc);
    const at = text.indexOf("inline");
    editor.commands.setTextSelection({
      from: position(at, "from"),
      to: position(at + 6, "to"),
    });
    assert.equal(markSelection(editor), null);
    assert.equal(editor.getMarkdown(), original);
  }
  const all = make(doc);
  for (const words of ranges) {
    const { text, position } = scanDoc(all.state.doc);
    const at = text.indexOf(words);
    all.commands.setTextSelection({
      from: position(at, "from"),
      to: position(at + words.length, "to"),
    });
    markSelection(all);
  }
  assert.equal(all.getMarkdown(), original);
  // Saved with the marks and opened again, still the same Markdown.
  assert.equal(make(all.getJSON(), "json").getMarkdown(), original);
});

test("a file read again from disk brings its comments along to find their passages", async (t) => {
  const { make, commentOn, attachComments, applyScan, scanDoc, where } =
    await setup(t);
  const { carriedComments } = await load("commentAnchors.ts");
  const editor = make("A paragraph about boats.\n\nAnother about rain.\n");
  const boats = commentOn(editor, "boats");
  const rain = commentOn(editor, "about rain");
  const comments = applyScan([boats, rain], scanDoc(editor.state.doc));
  const docs = [
    { fileHandle: "h1", fileHash: "old-hash", comments },
    { fileHandle: "h2", fileHash: "other", comments: [] },
  ];
  // Changed by another program (same path, new text): copies come along.
  const changed = carriedComments(docs, { handle: "h1", hash: "new-hash" });
  assert.deepEqual(
    changed.map((c) => c.text),
    comments.map((c) => c.text),
  );
  assert.ok(changed.every((c, i) => c.id !== comments[i].id));
  // Building the import twice gives the same ids.
  assert.deepEqual(
    carriedComments(docs, { handle: "h1", hash: "new-hash" }).map((c) => c.id),
    changed.map((c) => c.id),
  );
  const opened = make("A paragraph about boats, rewritten.\n");
  const next = attachComments(opened, changed);
  assert.equal(where(opened, next[0]), "boats");
  assert.equal(next[1].orphaned, true);
  assert.equal(next[1].quote, "about rain");
  // Moved or renamed outside Faden: a new path, but the text Faden knew.
  assert.equal(
    carriedComments(docs, { handle: "h9", hash: "old-hash" }).length,
    2,
  );
  // An unrelated file brings nothing.
  assert.deepEqual(carriedComments(docs, { handle: "h9", hash: "x" }), []);
});

test("comments stored before threads load, their replies given ids", async () => {
  const { validComment, migrateComment } = await load("commentAnchors.ts");
  const stored = {
    id: "c1",
    quote: "a passage",
    text: "A note",
    author: "You",
    resolved: false,
    replies: [{ author: "You", text: "An early reply" }],
    created: "2026-11-20T10:00:00.000Z",
    updated: "2026-11-20T10:00:00.000Z",
    anchor: { text: "a passage", prefix: "", suffix: "", offset: 0 },
  };
  assert.ok(validComment(stored));
  const loaded = migrateComment(stored);
  assert.equal(loaded.replies[0].text, "An early reply");
  assert.equal(typeof loaded.replies[0].id, "string");
  // Loading again keeps the same id.
  assert.equal(migrateComment(loaded).replies[0].id, loaded.replies[0].id);
  assert.ok(
    !validComment({ ...stored, replies: [{ author: "You", text: 1 }] }),
  );
  assert.ok(
    !validComment({
      ...stored,
      replies: [{ author: "You", text: "x", created: 5 }],
    }),
  );
});

test("a note's time reads as in a chat: the time today, then Yesterday, then a date", async () => {
  const { messageTime } = await load("commentAnchors.ts");
  const now = new Date(2026, 10, 27, 15, 30);
  const at = (d, h = 9, m = 5) => new Date(2026, 10, d, h, m).toISOString();
  assert.equal(
    messageTime(at(27), now),
    new Date(2026, 10, 27, 9, 5).toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    }),
  );
  // Just after midnight is still today; late last night is yesterday.
  assert.doesNotMatch(messageTime(at(27, 0, 1), now), /Yesterday/);
  assert.equal(messageTime(at(26, 23, 59), now), "Yesterday");
  const older = messageTime(at(18), now);
  assert.equal(
    older,
    new Date(2026, 10, 18).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    }),
  );
  assert.match(messageTime(new Date(2025, 11, 30).toISOString(), now), /2025/);
});

test("a grouped reply's time fits its narrow column", async () => {
  const { shortMessageTime } = await load("commentAnchors.ts");
  const now = new Date(2026, 10, 27, 15, 30);
  const today = shortMessageTime(
    new Date(2026, 10, 27, 10, 5).toISOString(),
    now,
  );
  assert.match(today, /10.05/);
  assert.doesNotMatch(today, /AM|PM/i);
  assert.equal(
    shortMessageTime(new Date(2026, 10, 26, 22, 0).toISOString(), now),
    new Date(2026, 10, 26).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    }),
  );
});

test("on a phone, a thread quotes its passage inside its sentence", async () => {
  const { quoteInSentence, anchorAt } = await load("commentAnchors.ts");
  const text =
    "The first sentence ends here. Then the passage sits in the middle of this one. And a third.";
  const from = text.indexOf("passage");
  const quote = quoteInSentence(anchorAt(text, from, from + 7));
  assert.deepEqual(quote, {
    before: "Then the ",
    passage: "passage",
    after: " sits in the middle of this one.",
  });
  // Context cut mid-sentence is cut at a word and marked.
  const long =
    "This sentence goes on for a long while before it reaches the word passage and then it keeps going on and on without stopping";
  const at = long.indexOf("passage");
  const cut = quoteInSentence(anchorAt(long, at, at + 7));
  assert.match(cut.before, /^…\S/);
  assert.match(cut.after, /\S…$/);
  assert.ok(
    long.includes(cut.before.slice(1) + "passage" + cut.after.slice(0, -1)),
  );
  // A line break ends the sentence too.
  const lines = "A heading\nThe passage here";
  const l = lines.indexOf("passage");
  assert.deepEqual(quoteInSentence(anchorAt(lines, l, l + 7)), {
    before: "The ",
    passage: "passage",
    after: " here",
  });
});
