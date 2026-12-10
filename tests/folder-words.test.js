// The words for folders ("folder" or "Scroll"), in core messages, and the
// Scrolls setting as a saved preference that older versions keep.
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

globalThis.window ??= {};
const { folderWords, FOLDER_WORDS, SCROLL_WORDS } = await loadTs(
  "core/folderWords.ts",
);
const { addFolder, deleteFolder, planMoveFolder, planRename } =
  await loadTs("core/files.ts");
const { fromV1, toV1 } = await loadTs("store/convert.ts");
const { readMap, keys } = await loadTs("store/records.ts");
const { initialWorkspace, makeDoc, validateWorkspace } =
  await loadTs("workspace.ts");
import { scopeOf } from "./store-workspaces.js";

test("folder words say folder, or Scroll with Scrolls on", () => {
  assert.deepEqual(folderWords(false), FOLDER_WORDS);
  assert.deepEqual(folderWords(true), SCROLL_WORDS);
  assert.deepEqual(
    [FOLDER_WORDS.folder, FOLDER_WORDS.Folder, FOLDER_WORDS.Folders],
    ["folder", "Folder", "Folders"],
  );
  assert.deepEqual(
    [SCROLL_WORDS.folder, SCROLL_WORDS.Folder, SCROLL_WORDS.Folders],
    ["Scroll", "Scroll", "Scrolls"],
  );
});

const withBook = () => {
  const w = initialWorkspace(false);
  w.docs = [{ ...makeDoc("Chapter", "Book", ""), id: "a" }, ...w.docs];
  w.folders = ["Book", "Notes"];
  return w;
};

test("core messages say folder by default and Scroll when asked", () => {
  const w = withBook();
  const say = (words) => [
    addFolder(w, "", "Book", words).error,
    addFolder(w, "", "", words).error,
    deleteFolder(w, "Book", words).error,
    planMoveFolder(w, "Book", "Notes", words).error,
    planMoveFolder(w, "Book", "Book/Inner", words).error,
    planRename(w, "a", "x", "/Book", words).error,
  ];
  assert.deepEqual(say(undefined), [
    "That folder already exists.",
    "Enter a valid folder name.",
    "Move or delete the files inside this folder first.",
    "That folder already exists.",
    "Enter a valid folder path outside this folder.",
    "Use a file name without slashes, and a relative folder path.",
  ]);
  assert.deepEqual(say(SCROLL_WORDS), [
    "That Scroll already exists.",
    "Enter a valid Scroll name.",
    "Move or delete the files inside this Scroll first.",
    "That Scroll already exists.",
    "Enter a valid Scroll path outside this Scroll.",
    "Use a file name without slashes, and a relative Scroll path.",
  ]);
});

const saveAndLoad = (w) => {
  const scope = scopeOf(w);
  const { records } = fromV1(w, scope);
  return { records, scope, back: toV1(readMap(records), scope).workspace };
};

test("the Scrolls setting is the person's, and comes back as saved", () => {
  const w = initialWorkspace(false);
  w.settings.scrolls = true;
  const { records, scope, back } = saveAndLoad(w);
  assert.equal(records.get(keys.prefs(scope)).scrolls, true);
  assert.equal(records.get(keys.settings(scope)).extra, undefined);
  assert.equal(back.settings.scrolls, true);
  assert.equal(validateWorkspace(back).settings.scrolls, true);
  // Missing means off, and stays missing.
  assert.equal(
    saveAndLoad(initialWorkspace(false)).back.settings.scrolls,
    undefined,
  );
});

test("a preference a version doesn't know survives its load and save", () => {
  // Saved by a newer version: a preference this version has no name for,
  // as `scrolls` is to versions before it.
  const w = initialWorkspace(false);
  const first = saveAndLoad(w);
  first.records.set(keys.prefs(first.scope), {
    ...first.records.get(keys.prefs(first.scope)),
    later: { kept: true },
  });
  // This version loads it, the writer changes something, it saves.
  const loaded = validateWorkspace(
    toV1(readMap(first.records), first.scope).workspace,
  );
  assert.deepEqual(loaded.settings.later, { kept: true });
  loaded.settings.fontSize = 22;
  const again = saveAndLoad(loaded);
  // Kept beside the workspace's settings, not dropped, and read back.
  assert.deepEqual(again.records.get(keys.settings(again.scope)).extra, {
    later: { kept: true },
  });
  assert.deepEqual(again.back.settings.later, { kept: true });
  assert.equal(again.back.settings.fontSize, 22);
});

test("Scrolls saved by a version before it come back on", () => {
  // An older version keeps `scrolls` with the workspace's settings, as
  // above; this one reads it and saves it with the person's again.
  const w = initialWorkspace(false);
  const { records, scope } = saveAndLoad(w);
  records.set(keys.settings(scope), {
    ...records.get(keys.settings(scope)),
    extra: { scrolls: true },
  });
  const loaded = toV1(readMap(records), scope).workspace;
  assert.equal(loaded.settings.scrolls, true);
  const again = saveAndLoad(loaded);
  assert.equal(again.records.get(keys.prefs(again.scope)).scrolls, true);
  assert.equal(again.records.get(keys.settings(again.scope)).extra, undefined);
});
