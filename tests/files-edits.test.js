import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";
const {
  patchDoc,
  addFile,
  planRename,
  planMoveFolder,
  addImported,
  deleteFile,
  deleteFolder,
  addFolder,
} = await loadTs("core/files.ts");
const { treeChildren } = await loadTs("treeOrder.ts");
const { uniqueTitle } = await loadTs("core/names.ts");
const { HISTORY_TARGET } = await loadTs("history.ts");
// workspace.ts reads the desktop bridge from `window` when it loads.
globalThis.window ??= {};
const { makeDoc } = await loadTs("workspace.ts");

const doc = (id, title, folder = "", markdown = "") => ({
  ...makeDoc(title, folder, markdown),
  id,
  updated: "2026-11-17T00:00:00Z",
});
const workspace = (docs, folders = [], extra = {}) => ({
  version: 1,
  docs,
  folders,
  sources: [],
  settings: {},
  activeId: docs[0]?.id ?? "",
  chat: [],
  ...extra,
});
// Two automatic versions that together pass the history cap: keeping them
// within it drops the older one.
const big = "x".repeat(Math.ceil(HISTORY_TARGET / 2) + 1000);
const overCap = () => [
  { id: "old", markdown: big, at: "2026-11-01T00:00:00Z" },
  { id: "new", markdown: big, at: "2026-11-02T00:00:00Z" },
];
const versions = (w, id) =>
  w.docs.find((d) => d.id === id).revisions.map((r) => r.id);

test("uniqueTitle numbers a name already taken in the folder from 2", () => {
  const docs = [
    doc("a", "Notes"),
    doc("b", "notes 2"),
    doc("c", "Draft", "Book"),
  ];
  assert.equal(uniqueTitle(docs, "Draft", "", makeDoc), "Draft");
  assert.equal(uniqueTitle(docs, "Draft", "Book", makeDoc), "Draft 2");
  // Ignoring case, and past every number taken.
  assert.equal(uniqueTitle(docs, "NOTES", "", makeDoc), "NOTES 3");
  assert.equal(uniqueTitle([], "Notes", "", makeDoc), "Notes");
});

test("patchDoc changes one document and leaves the others as they were", () => {
  const a = doc("a", "A"),
    b = doc("b", "B");
  const w = workspace([a, b]);
  const next = patchDoc(w, "a", (d) => ({ ...d, markdown: "Changed" }));
  assert.notEqual(next, w);
  assert.equal(next.docs[0].markdown, "Changed");
  assert.equal(next.docs[1], b);
  assert.equal(w.docs[0].markdown, "");
  // No such document: a new workspace with the same documents.
  const none = patchDoc(w, "missing", () => assert.fail("not called"));
  assert.deepEqual(none.docs, w.docs);
});

test("patchDoc keeps history within its cap only when the history changed", () => {
  const w = workspace([{ ...doc("a", "A"), revisions: overCap() }]);
  const text = patchDoc(w, "a", (d) => ({ ...d, markdown: "Changed" }));
  assert.deepEqual(versions(text, "a"), ["old", "new"]);
  const history = patchDoc(w, "a", (d) => ({
    ...d,
    revisions: [...d.revisions],
  }));
  assert.deepEqual(versions(history, "a"), ["new"]);
});

test("addFile adds the document, its folders once each, and opens it", () => {
  const w = workspace([doc("a", "A")], ["Book"]);
  const d = doc("n", "New", "Book/Part one");
  const next = addFile(w, d, "Book/Part one");
  assert.deepEqual(
    next.docs.map((x) => x.id),
    ["a", "n"],
  );
  assert.equal(next.docs[1], d);
  assert.deepEqual(next.folders, ["Book", "Book/Part one"]);
  assert.equal(next.activeId, "n");
  assert.deepEqual(addFile(w, d, "").folders, ["Book"]);
});

test("addFile keeps history within its cap only when given versions", () => {
  const w = workspace([{ ...doc("a", "A"), revisions: overCap() }]);
  const d = doc("n", "New");
  assert.deepEqual(versions(addFile(w, d, ""), "a"), ["old", "new"]);
  assert.deepEqual(versions(addFile(w, d, "", []), "a"), ["old", "new"]);
  const fork = { ...d, revisions: [{ id: "r", markdown: "", at: d.updated }] };
  assert.deepEqual(versions(addFile(w, fork, "", fork.revisions), "a"), [
    "new",
  ]);
});

test("planRename finds nothing to rename for a missing file", () => {
  assert.equal(planRename(workspace([doc("a", "A")]), "missing", "B"), null);
});

test("planRename refuses a name with a slash or a folder that isn't relative", () => {
  const w = workspace([doc("a", "A")]);
  const message = {
    ok: false,
    error: "Use a file name without slashes, and a relative folder path.",
  };
  assert.deepEqual(planRename(w, "a", "B/C"), message);
  assert.deepEqual(planRename(w, "a", "   "), message);
  assert.deepEqual(planRename(w, "a", ".md"), message);
  assert.deepEqual(planRename(w, "a", "B", "/Book"), message);
  assert.deepEqual(planRename(w, "a", "B", "Book/"), message);
});

test("planRename refuses a name another file in the folder has, ignoring case", () => {
  const w = workspace([
    doc("a", "A", "Book"),
    doc("b", "B", "Book"),
    doc("c", "C"),
  ]);
  const message = {
    ok: false,
    error: "A file with that name already exists in this folder.",
  };
  assert.deepEqual(planRename(w, "a", "b"), message);
  assert.deepEqual(planRename(w, "c", "B", "book"), message);
  // Its own name in another case is a change, not a clash.
  assert.equal(planRename(w, "a", "a").after.title, "a");
});

test("planRename does nothing for the same name; spaces and .md are trimmed", () => {
  const w = workspace([doc("a", "Notes", "Book")]);
  assert.deepEqual(planRename(w, "a", "Notes"), { ok: true, unchanged: true });
  assert.deepEqual(planRename(w, "a", " Notes.MD "), {
    ok: true,
    unchanged: true,
  });
  assert.deepEqual(planRename(w, "a", "Notes", "Book"), {
    ok: true,
    unchanged: true,
  });
  const plan = planRename(w, "a", " Ideas.md ");
  assert.equal(plan.after.title, "Ideas");
  assert.equal(plan.after.folder, "Book");
});

test("planRename rewrites links to and from the file and records versions of what it changes", () => {
  const a = doc("a", "Draft", "", "See [notes](Notes.md#top).");
  const b = doc("b", "Notes", "", "Back to [draft](Draft.md).");
  const c = doc("c", "Other", "", "No links.");
  const w = workspace([a, b, c]);
  const plan = planRename(w, "b", "Research", "Sources/2026");
  assert.equal(plan.after.title, "Research");
  assert.equal(plan.after.folder, "Sources/2026");
  const next = plan.update(w);
  const [na, nb, nc] = next.docs;
  assert.equal(na.markdown, "See [notes](Sources/2026/Research.md#top).");
  assert.deepEqual(
    na.revisions.map((r) => r.markdown),
    ["See [notes](Notes.md#top)."],
  );
  assert.equal(nb.title, "Research");
  assert.equal(nb.folder, "Sources/2026");
  assert.equal(nb.markdown, "Back to [draft](../../Draft.md).");
  assert.equal(nc, c);
  assert.deepEqual(next.folders, ["Sources", "Sources/2026"]);
  // The workspace it was planned on is left as it was.
  assert.equal(w.docs[0].markdown, "See [notes](Notes.md#top).");
});

test("planRename's update takes documents from the plan and folders from the newest workspace", () => {
  const w = workspace([doc("a", "A"), doc("b", "B")], ["Book"]);
  const plan = planRename(w, "a", "Z", "Book");
  const newest = {
    ...w,
    docs: [...w.docs, doc("late", "Late")],
    folders: ["Book", "Later"],
    activeId: "b",
  };
  const next = plan.update(newest);
  assert.deepEqual(
    next.docs.map((d) => d.id),
    ["a", "b"],
  );
  assert.equal(next.docs[0].title, "Z");
  assert.deepEqual(next.folders, ["Book", "Later"]);
  assert.equal(next.activeId, "b");
});

test("planRename's update keeps every file's history within its cap", () => {
  const w = workspace([
    doc("a", "A"),
    { ...doc("b", "B"), revisions: overCap() },
  ]);
  const next = planRename(w, "a", "Z").update(w);
  assert.deepEqual(versions(next, "b"), ["new"]);
});

test("planMoveFolder refuses an empty or invalid path, and moving a folder into itself", () => {
  const w = workspace([doc("a", "A", "Book")], ["Book", "Book/Inner"]);
  const message = {
    ok: false,
    error: "Enter a valid folder path outside this folder.",
  };
  assert.deepEqual(planMoveFolder(w, "Book", ""), message);
  assert.deepEqual(planMoveFolder(w, "Book", "/Elsewhere"), message);
  assert.deepEqual(planMoveFolder(w, "Book", "Odd: name"), message);
  // Into itself, or deeper inside itself.
  assert.deepEqual(planMoveFolder(w, "Book", "Book/Book"), message);
  assert.deepEqual(planMoveFolder(w, "Book", "Book/Inner/Book"), message);
  // A folder whose name only starts the same is outside it.
  assert.equal(planMoveFolder(w, "Book", "Books/Book").ok, true);
});

test("planMoveFolder does nothing for the same path", () => {
  const w = workspace([doc("a", "A", "Book")], ["Book"]);
  assert.deepEqual(planMoveFolder(w, "Book", "Book"), {
    ok: true,
    unchanged: true,
  });
});

test("planMoveFolder refuses a destination folder that exists, listed or made by a file's path, ignoring case", () => {
  const w = workspace(
    [doc("a", "A", "Book"), doc("b", "B", "Archive/Old")],
    ["Book", "Notes"],
  );
  const message = { ok: false, error: "That folder already exists." };
  assert.deepEqual(planMoveFolder(w, "Book", "notes"), message);
  assert.deepEqual(planMoveFolder(w, "Book", "Archive"), message);
  assert.deepEqual(planMoveFolder(w, "Book", "archive/old"), message);
  // A case-only rename of the folder itself is allowed.
  assert.equal(planMoveFolder(w, "Book", "BOOK").ok, true);
});

test("planMoveFolder refuses a move that would give two files the same path", () => {
  // The title's slash makes "Final/Scene.md" without a folder "Final".
  const w = workspace(
    [doc("a", "Scene", "Draft"), doc("b", "Final/Scene")],
    ["Draft"],
  );
  assert.deepEqual(planMoveFolder(w, "Draft", "final"), {
    ok: false,
    error: "A file with that name already exists in the destination.",
  });
});

test("planMoveFolder moves the folder's files, subfolders, links and order", () => {
  const inside = doc(
    "a",
    "Chapter",
    "Book/Part",
    "Read [notes](../../Notes.md).",
  );
  const outside = doc("b", "Notes", "", "See [chapter](Book/Part/Chapter.md).");
  const other = doc("c", "Bookish", "Books");
  const w = workspace(
    [inside, outside, other],
    ["Book", "Book/Part", "Books", "Book/Empty"],
    { order: { "": ["/Books", "/Book", "b"], Book: ["/Part", "/Empty"] } },
  );
  const plan = planMoveFolder(w, "Book", "Archive/Novel");
  assert.equal(plan.remap("Book"), "Archive/Novel");
  assert.equal(plan.remap("Book/Part"), "Archive/Novel/Part");
  assert.equal(plan.remap("Books"), "Books");
  const next = plan.workspace;
  const [na, nb, nc] = next.docs;
  assert.equal(na.folder, "Archive/Novel/Part");
  assert.equal(na.markdown, "Read [notes](../../../Notes.md).");
  assert.equal(nb.markdown, "See [chapter](Archive/Novel/Part/Chapter.md).");
  assert.deepEqual(
    nb.revisions.map((r) => r.markdown),
    ["See [chapter](Book/Part/Chapter.md)."],
  );
  assert.equal(nc, other);
  assert.deepEqual(next.folders, [
    "Archive/Novel",
    "Archive/Novel/Part",
    "Books",
    "Archive/Novel/Empty",
    "Archive",
  ]);
  assert.deepEqual(next.order, {
    "": ["/Books", "b", "/Archive"],
    Archive: ["/Novel"],
    "Archive/Novel": ["/Part", "/Empty"],
  });
  // A rename in place keeps its spot in the order.
  assert.deepEqual(planMoveFolder(w, "Book", "Novel").workspace.order, {
    "": ["/Books", "/Novel", "b"],
    Novel: ["/Part", "/Empty"],
  });
  assert.equal(w.docs[0].folder, "Book/Part");
});

test("planMoveFolder keeps every file's history within its cap", () => {
  const w = workspace(
    [doc("a", "A", "Book"), { ...doc("b", "B"), revisions: overCap() }],
    ["Book"],
  );
  const next = planMoveFolder(w, "Book", "Novel").workspace;
  assert.deepEqual(versions(next, "b"), ["new"]);
});

test("addImported adds files with unique names and their folders, and opens the first", () => {
  const w = workspace([doc("a", "Notes")], ["Book"]);
  const input = [
    { name: "Notes", folder: "", markdown: "One" },
    { name: "Notes", folder: "", markdown: "Two" },
    { name: "Chapter", folder: "Book/Part", markdown: "Three" },
  ];
  const made = input.map((item, i) => ({
    ...makeDoc(item.name, item.folder, item.markdown),
    id: `m${i}`,
  }));
  const next = addImported(w, input, made, makeDoc);
  assert.deepEqual(
    next.docs.map((d) => [d.id, d.title, d.folder, d.markdown]),
    [
      ["a", "Notes", "", ""],
      ["m0", "Notes 2", "", "One"],
      ["m1", "Notes 3", "", "Two"],
      ["m2", "Chapter", "Book/Part", "Three"],
    ],
  );
  assert.deepEqual(next.folders, ["Book", "Book/Part"]);
  assert.equal(next.activeId, "m0");
  // Building again from the same documents gives the same result.
  assert.deepEqual(addImported(w, input, made, makeDoc), next);
  assert.equal(w.docs.length, 1);
});

test("addImported opens a desktop file already here unchanged, and keeps a changed one beside it with its notes", () => {
  const note = {
    id: "n1",
    quote: "x",
    text: "A note",
    created: "2026-11-17T00:00:00Z",
    resolved: false,
    orphaned: true,
  };
  const same = {
    ...doc("same", "Same"),
    fileHandle: "h1",
    fileHash: "hash1",
  };
  const changed = {
    ...doc("changed", "Changed"),
    fileHandle: "h2",
    fileHash: "old",
    comments: [note],
  };
  const w = workspace([same, changed], [], { activeId: "changed" });
  const input = [
    {
      name: "Same",
      folder: "",
      markdown: "",
      file: { handle: "h1", hash: "hash1" },
    },
    {
      name: "Changed",
      folder: "",
      markdown: "New text",
      file: { handle: "h2", hash: "new-hash-12345" },
    },
  ];
  const made = input.map((item, i) => ({
    ...makeDoc(item.name, item.folder, item.markdown),
    id: `m${i}`,
    fileHandle: item.file.handle,
    fileHash: item.file.hash,
  }));
  const next = addImported(w, input, made, makeDoc);
  assert.deepEqual(
    next.docs.map((d) => [d.id, d.title]),
    [
      ["same", "Same"],
      ["changed", "Changed"],
      ["m1", "Changed (from disk)"],
    ],
  );
  assert.equal(next.activeId, "same");
  const { orphaned: _, ...carried } = note;
  assert.deepEqual(next.docs[2].comments, [
    { ...carried, id: "n1:new-hash-123" },
  ]);
  // Only files already here: the first of them opens.
  const again = addImported(w, input.slice(0, 1), made.slice(0, 1), makeDoc);
  assert.deepEqual(again.docs, w.docs);
  assert.equal(again.activeId, "same");
});

test("addImported adds a desktop file it hasn't seen before under its own name", () => {
  const w = workspace([doc("a", "Notes")]);
  const input = [
    {
      name: "Fresh",
      folder: "Disk",
      markdown: "Text",
      file: { handle: "new-handle", hash: "fresh-hash" },
    },
  ];
  const made = [
    {
      ...makeDoc("Fresh", "Disk", "Text"),
      id: "m0",
      fileHandle: "new-handle",
      fileHash: "fresh-hash",
    },
  ];
  const next = addImported(w, input, made, makeDoc);
  assert.deepEqual(
    next.docs.map((d) => [d.id, d.title, d.folder, d.fileHandle, d.fileHash]),
    [
      ["a", "Notes", "", undefined, undefined],
      ["m0", "Fresh", "Disk", "new-handle", "fresh-hash"],
    ],
  );
  assert.deepEqual(next.docs[1].comments, []);
  assert.deepEqual(next.folders, ["Disk"]);
  assert.equal(next.activeId, "m0");
});

test("addImported with nothing to add keeps the open file", () => {
  const w = workspace([doc("a", "A"), doc("b", "B")], ["Book"], {
    activeId: "b",
  });
  const next = addImported(w, [], [], makeDoc);
  assert.deepEqual(next.docs, w.docs);
  assert.deepEqual(next.folders, ["Book"]);
  assert.equal(next.activeId, "b");
});

test("deleteFile removes the file and opens the first one left if it was open", () => {
  const w = workspace([doc("a", "A"), doc("b", "B"), doc("c", "C")], [], {
    activeId: "b",
  });
  const open = deleteFile(w, "b", () => assert.fail("not called"));
  assert.deepEqual(
    open.docs.map((d) => d.id),
    ["a", "c"],
  );
  assert.equal(open.activeId, "a");
  const other = deleteFile(w, "c", makeDoc);
  assert.deepEqual(
    other.docs.map((d) => d.id),
    ["a", "b"],
  );
  assert.equal(other.activeId, "b");
  assert.equal(w.docs.length, 3);
});

test("deleteFile replaces the last file with an empty Untitled", () => {
  const w = workspace([doc("a", "A", "Book")], ["Book"]);
  const next = deleteFile(w, "a", makeDoc);
  assert.equal(next.docs.length, 1);
  assert.notEqual(next.docs[0].id, "a");
  assert.equal(next.docs[0].title, "Untitled");
  assert.equal(next.docs[0].folder, "");
  assert.equal(next.docs[0].markdown, "");
  assert.equal(next.activeId, next.docs[0].id);
  assert.deepEqual(next.folders, ["Book"]);
});

test("deleteFolder refuses a folder that still has files, also deeper inside", () => {
  const message = {
    ok: false,
    error: "Move or delete the files inside this folder first.",
  };
  const w = workspace(
    [doc("a", "A", "Book"), doc("b", "B", "Notes/Old")],
    ["Book", "Notes", "Notes/Old"],
  );
  assert.deepEqual(deleteFolder(w, "Book"), message);
  assert.deepEqual(deleteFolder(w, "Notes"), message);
});

test("deleteFolder removes an empty folder with the empty folders inside it", () => {
  const w = workspace(
    [doc("a", "A", "Books")],
    ["Book", "Book/Part", "Book/Part/Drafts", "Books"],
  );
  const next = deleteFolder(w, "Book").workspace;
  assert.deepEqual(next.folders, ["Books"]);
  assert.equal(next.docs, w.docs);
});

test("addFolder makes the folder and each folder above it", () => {
  const w = workspace([doc("a", "A")], ["Book"]);
  assert.deepEqual(addFolder(w, "Book", "Essays/Notes").workspace.folders, [
    "Book",
    "Book/Essays",
    "Book/Essays/Notes",
  ]);
  assert.deepEqual(addFolder(w, "", "Notes").workspace.folders, [
    "Book",
    "Notes",
  ]);
  assert.equal(addFolder(w, "", "Notes").workspace.docs, w.docs);
});

test("addFolder refuses an invalid name, and a folder that exists, ignoring case", () => {
  const w = workspace([doc("a", "A", "Archive/Old")], ["Book"]);
  const invalid = { ok: false, error: "Enter a valid folder name." };
  assert.deepEqual(addFolder(w, "", ""), invalid);
  assert.deepEqual(addFolder(w, "Book", ".."), invalid);
  assert.deepEqual(addFolder(w, "", "Odd: name"), invalid);
  const exists = { ok: false, error: "That folder already exists." };
  assert.deepEqual(addFolder(w, "", "book"), exists);
  assert.deepEqual(addFolder(w, "Archive", "OLD"), exists);
});

test("a workspace with its own error field is never taken for a refusal", () => {
  // A restored backup keeps top-level fields it doesn't know.
  const w = workspace(
    [doc("a", "A", "Book"), doc("b", "B")],
    ["Book", "Empty"],
    {
      error: "Backup metadata",
    },
  );
  const added = addFolder(w, "", "New");
  assert.equal(added.ok, true);
  assert.deepEqual(added.workspace.folders, ["Book", "Empty", "New"]);
  assert.equal(added.workspace.error, "Backup metadata");
  const deleted = deleteFolder(w, "Empty");
  assert.equal(deleted.ok, true);
  assert.deepEqual(deleted.workspace.folders, ["Book"]);
  const moved = planMoveFolder(w, "Book", "Novel");
  assert.equal(moved.ok, true);
  assert.equal(moved.unchanged, false);
  assert.equal(moved.workspace.docs[0].folder, "Novel");
  assert.equal(moved.workspace.error, "Backup metadata");
  const renamed = planRename(w, "b", "C");
  assert.equal(renamed.ok, true);
  assert.equal(renamed.unchanged, false);
  assert.equal(renamed.update(w).docs[1].title, "C");
  assert.equal(renamed.update(w).error, "Backup metadata");
});

test("planMoveFolder moves a folder that holds no files", () => {
  const w = workspace(
    [doc("a", "A", "Book")],
    ["Book", "Empty", "Empty/Inner"],
  );
  const plan = planMoveFolder(w, "Empty", "Book/Empty");
  assert.equal(plan.ok, true);
  assert.equal(plan.workspace.docs, w.docs);
  assert.deepEqual(plan.workspace.folders, [
    "Book",
    "Book/Empty",
    "Book/Empty/Inner",
  ]);
});

test("planMoveFolder keeps links between files that move together, and fixes their links out", () => {
  const one = doc(
    "one",
    "One",
    "Book",
    "To [two](Part/Two.md) and [out](../Out.md).",
  );
  const two = doc("two", "Two", "Book/Part", "Back to [one](../One.md).");
  const out = doc(
    "out",
    "Out",
    "",
    "See [one](Book/One.md), [two](Book/Part/Two.md).",
  );
  const w = workspace([one, two, out], ["Book", "Book/Part"]);
  const next = planMoveFolder(w, "Book", "Archive/Book").workspace;
  const [n1, n2, n3] = next.docs;
  assert.equal(n1.markdown, "To [two](Part/Two.md) and [out](../../Out.md).");
  assert.equal(n2.markdown, "Back to [one](../One.md).");
  // Files move one at a time, so a link to a file that moves first is
  // rewritten and then rewritten back: the text ends as it was, and its
  // history keeps both steps. (As before the move to core.)
  assert.deepEqual(
    n2.revisions.map((r) => r.markdown),
    ["Back to [one](../One.md).", "Back to [one](../../Archive/Book/One.md)."],
  );
  // One version for each moved file it links to, for the same reason.
  assert.equal(
    n3.markdown,
    "See [one](Archive/Book/One.md), [two](Archive/Book/Part/Two.md).",
  );
  assert.deepEqual(
    n3.revisions.map((r) => r.markdown),
    [
      "See [one](Book/One.md), [two](Book/Part/Two.md).",
      "See [one](Archive/Book/One.md), [two](Book/Part/Two.md).",
    ],
  );
});

const shown = (w, parent = "") => treeChildren(w, parent).map((c) => c.key);

test("a new, imported or moved file or folder is the last in its folder, and a rename keeps its place", () => {
  let w = workspace(
    [doc("m", "Middle"), doc("z", "Zoo"), doc("in", "Inside", "Book")],
    ["Book"],
  );
  assert.deepEqual(shown(w), ["/Book", "m", "z"]);
  w = addFolder(w, "", "Attic").workspace;
  w = addFile(w, doc("a", "Aardvark"), "");
  assert.deepEqual(shown(w), ["/Book", "m", "z", "/Attic", "a"]);
  // Two levels at once.
  w = addFolder(w, "Book", "Act/Early").workspace;
  assert.deepEqual(shown(w, "Book"), ["in", "/Act"]);
  // Moved in.
  w = planRename(w, "a", "Aardvark", "Book").update(w);
  w = planMoveFolder(w, "Attic", "Book/Attic").workspace;
  assert.deepEqual(shown(w, "Book"), ["in", "/Act", "a", "/Attic"]);
  // Imported together: A–Z among themselves.
  const input = ["Bee", "Ant"].map((name) => ({
    name,
    folder: "",
    markdown: "",
  }));
  w = addImported(w, input, [doc("bee", "Bee"), doc("ant", "Ant")], makeDoc);
  assert.deepEqual(shown(w), ["/Book", "m", "z", "ant", "bee"]);

  // Renames in a folder without an order of its own.
  const plain = workspace([doc("m", "Middle"), doc("z", "Zoo")], ["A", "B"]);
  assert.deepEqual(shown(planRename(plain, "z", "Aardvark").update(plain)), [
    "/A",
    "/B",
    "m",
    "z",
  ]);
  assert.deepEqual(shown(planMoveFolder(plain, "A", "Z").workspace), [
    "/Z",
    "/B",
    "m",
    "z",
  ]);
});

test("a folder made again under a deleted or moved one's name is last, not in its old place", () => {
  const w = workspace([doc("a", "A")], ["One", "Two"], {
    order: { "": ["/One", "/Two", "a"] },
  });
  const deleted = deleteFolder(w, "One").workspace;
  assert.deepEqual(shown(addFolder(deleted, "", "One").workspace), [
    "/Two",
    "a",
    "/One",
  ]);
  const moved = planMoveFolder(w, "One", "Two/One").workspace;
  assert.deepEqual(shown(planMoveFolder(moved, "Two/One", "One").workspace), [
    "/Two",
    "a",
    "/One",
  ]);
});
