// Which folders are Scrolls (src/core/scrollMarks.ts): those switched on in
// a folder's menu and every folder inside one. The switches are kept with
// the writing (`Workspace.scrollFolders`), follow folders moved, go with
// folders deleted, and are saved where versions before them keep them.
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

globalThis.window ??= {};
const { scrollMarkOf, scrollMarkAbove, isScrollFolder, setScrollFolder } =
  await loadTs("core/scrollMarks.ts");
const { deleteFolder, planMoveFolder } = await loadTs("core/files.ts");
const { fromV1, toV1 } = await loadTs("store/convert.ts");
const { readMap, keys } = await loadTs("store/records.ts");
const { initialWorkspace, makeDoc, validateWorkspace } =
  await loadTs("workspace.ts");
import { scopeOf } from "./store-workspaces.js";

test("a folder switched on is a Scroll, and so is every folder inside it", () => {
  const marks = ["Novel", "Notes/Ideas"];
  assert.equal(scrollMarkOf("Novel", marks), "Novel");
  assert.equal(scrollMarkOf("Novel/Later", marks), "Novel");
  assert.equal(scrollMarkOf("Novel/Later/Drafts", marks), "Novel");
  assert.equal(scrollMarkOf("Notes/Ideas/Old", marks), "Notes/Ideas");
  assert.equal(isScrollFolder("Notes", marks), false);
  assert.equal(isScrollFolder("Novella", marks), false);
  assert.equal(isScrollFolder("Other/Novel", marks), false);
  assert.equal(isScrollFolder("", marks), false);
  assert.equal(isScrollFolder("Novel", []), false);
});

test("the nearest switched-on folder above is the one named", () => {
  const marks = ["Book", "Book/Part one"];
  assert.equal(scrollMarkOf("Book/Part one/Chapter", marks), "Book/Part one");
  assert.equal(scrollMarkOf("Book/Part two", marks), "Book");
});

test("a folder above decides, even over a folder's own switch, which is kept", () => {
  // "Book/Part" switched on first, then "Book".
  const marks = ["Book/Part", "Book"];
  assert.equal(scrollMarkAbove("Book/Part", marks), "Book");
  assert.equal(scrollMarkAbove("Book/Part/Inner", marks), "Book/Part");
  assert.equal(scrollMarkAbove("Book", marks), null);
  assert.equal(scrollMarkAbove("Notes", marks), null);
  // "Book" off: "Book/Part" is a Scroll by its own switch again.
  assert.equal(scrollMarkAbove("Book/Part", ["Book/Part"]), null);
  assert.equal(scrollMarkOf("Book/Part", ["Book/Part"]), "Book/Part");
});

const withBook = () => {
  const w = initialWorkspace(false);
  w.docs = [{ ...makeDoc("Chapter", "Book/Part", ""), id: "a" }, ...w.docs];
  w.folders = ["Book", "Book/Part", "Notes", "Empty", "Empty/Inner"];
  return w;
};

test("the switch is set and unset in the workspace; none is no field", () => {
  let w = setScrollFolder(withBook(), "Book", true);
  w = setScrollFolder(w, "Notes", true);
  w = setScrollFolder(w, "Book", true);
  assert.deepEqual(w.scrollFolders, ["Notes", "Book"]);
  w = setScrollFolder(setScrollFolder(w, "Book", false), "Notes", false);
  assert.equal("scrollFolders" in w, false);
});

test("switches follow a folder renamed or moved, and go with one deleted", () => {
  let w = setScrollFolder(withBook(), "Book", true);
  w = setScrollFolder(w, "Book/Part", true);
  w = setScrollFolder(w, "Empty/Inner", true);
  const moved = planMoveFolder(w, "Book", "Notes/Book");
  assert.equal(moved.ok, true);
  assert.deepEqual(moved.workspace.scrollFolders, [
    "Notes/Book",
    "Notes/Book/Part",
    "Empty/Inner",
  ]);
  const deleted = deleteFolder(moved.workspace, "Empty");
  assert.equal(deleted.ok, true);
  assert.deepEqual(deleted.workspace.scrollFolders, [
    "Notes/Book",
    "Notes/Book/Part",
  ]);
  const last = deleteFolder(
    setScrollFolder(withBook(), "Empty", true),
    "Empty",
  );
  assert.equal("scrollFolders" in last.workspace, false);
});

const saveAndLoad = (w) => {
  const scope = scopeOf(w);
  const { records } = fromV1(w, scope);
  return { records, scope, back: toV1(readMap(records), scope).workspace };
};

test("the switches are saved in the workspace record's extra, and come back", () => {
  const w = setScrollFolder(withBook(), "Book", true);
  const { records, scope, back } = saveAndLoad(w);
  assert.deepEqual(records.get(keys.workspace(scope)).extra, {
    scrollFolders: ["Book"],
  });
  assert.deepEqual(back.scrollFolders, ["Book"]);
  // A backup is the workspace as it is: a restore keeps them.
  const restored = validateWorkspace(JSON.parse(JSON.stringify(back)));
  assert.deepEqual(restored.scrollFolders, ["Book"]);
  // None: no field, and nothing in extra.
  const none = saveAndLoad(withBook());
  assert.equal(none.records.get(keys.workspace(none.scope)).extra, undefined);
  assert.equal("scrollFolders" in none.back, false);
});

test("a version that doesn't know them keeps them through its load and save", () => {
  // Versions before the switches load records into a workspace with
  // `extra` spread on it, change it, and save it with what they don't know
  // as `extra` again: the same path as here.
  const first = saveAndLoad(setScrollFolder(withBook(), "Book", true));
  const loaded = validateWorkspace(
    toV1(readMap(first.records), first.scope).workspace,
  );
  const changed = { ...loaded, activeId: "a" };
  const again = saveAndLoad(changed);
  assert.deepEqual(again.records.get(keys.workspace(again.scope)).extra, {
    scrollFolders: ["Book"],
  });
});

test("damaged switches are dropped, never the writing", () => {
  const w = withBook();
  assert.deepEqual(
    validateWorkspace({ ...w, scrollFolders: ["Book", 7, "", null] })
      .scrollFolders,
    ["Book"],
  );
  assert.equal(
    "scrollFolders" in validateWorkspace({ ...w, scrollFolders: "Book" }),
    false,
  );
  assert.equal(
    "scrollFolders" in validateWorkspace({ ...w, scrollFolders: [] }),
    false,
  );
});
