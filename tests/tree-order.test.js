import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";
const {
  treeChildren,
  treeDocs,
  placeInOrder,
  placeBeside,
  stepInOrder,
  moveFolderOrder,
  sanitizeOrder,
  hasManualOrder,
  landingBelow,
} = await loadTs("treeOrder.ts");
// workspace.ts reads the desktop bridge from `window` when it loads.
globalThis.window ??= {};
const { validateWorkspace, readBackup, initialWorkspace, makeDoc } =
  await loadTs("workspace.ts");

function book() {
  const doc = (id, title, folder = "") => ({ ...makeDoc(title, folder), id });
  return {
    folders: ["Part One", "Part One/Notes", "Appendix"],
    docs: [
      doc("c", "Chapter C", "Part One"),
      doc("a", "Chapter A", "Part One"),
      doc("b", "Chapter B", "Part One"),
      doc("idea", "Idea", "Part One/Notes"),
      doc("pre", "Preface"),
      doc("app", "Sources", "Appendix"),
    ],
  };
}
const titles = (w, parent) =>
  treeChildren(w, parent).map((c) =>
    c.kind === "folder" ? `${c.name}/` : c.doc.title,
  );

test("without an order the tree is folders A–Z, then files A–Z", () => {
  const w = book();
  assert.deepEqual(titles(w, ""), ["Appendix/", "Part One/", "Preface"]);
  assert.deepEqual(titles(w, "Part One"), [
    "Notes/",
    "Chapter A",
    "Chapter B",
    "Chapter C",
  ]);
  assert.equal(hasManualOrder(w, "Part One"), false);
});

test("a file or folder goes between its siblings, and the order is kept", () => {
  const w = book();
  w.order = placeBeside(w, "Part One", "c", "a", "before");
  assert.deepEqual(titles(w, "Part One"), [
    "Notes/",
    "Chapter C",
    "Chapter A",
    "Chapter B",
  ]);
  // Folders and files mix once the writer orders them.
  w.order = placeBeside(w, "Part One", "/Notes", "b", "after");
  assert.deepEqual(titles(w, "Part One"), [
    "Chapter C",
    "Chapter A",
    "Chapter B",
    "Notes/",
  ]);
  w.order = placeInOrder(w, "", "pre", 0);
  assert.deepEqual(titles(w, ""), ["Preface", "Appendix/", "Part One/"]);
  assert.equal(hasManualOrder(w, "Part One"), true);
});

test("treeDocs lists every file in the tree's order, depth first", () => {
  const w = book();
  assert.deepEqual(
    treeDocs(w).map((d) => d.id),
    ["app", "idea", "a", "b", "c", "pre"],
  );
  w.order = { "": ["pre", "/Part One"], "Part One": ["c", "b", "a"] };
  assert.deepEqual(
    treeDocs(w).map((d) => d.id),
    ["pre", "c", "b", "a", "idea", "app"],
  );
});

test("files without an entry follow A–Z", () => {
  const w = book();
  w.order = { "Part One": ["c", "a"] };
  w.docs.push({ ...makeDoc("Aardvark", "Part One"), id: "new" });
  assert.deepEqual(titles(w, "Part One"), [
    "Chapter C",
    "Chapter A",
    "Notes/",
    "Aardvark",
    "Chapter B",
  ]);
  // A deleted file's entry is ignored, and dropped once the level is written.
  w.docs = w.docs.filter((d) => d.id !== "c");
  assert.deepEqual(titles(w, "Part One")[0], "Chapter A");
  w.order = placeInOrder(w, "Part One", "b", 0);
  assert.equal(w.order["Part One"].includes("c"), false);
});

test("renaming a file keeps its place; Move up and down stop at the ends", () => {
  const w = book();
  w.order = { "Part One": ["c", "a", "b"] };
  w.docs.find((d) => d.id === "c").title = "Zebra";
  assert.equal(titles(w, "Part One")[0], "Zebra");
  w.order = stepInOrder(w, "Part One", "a", -1);
  assert.deepEqual(w.order["Part One"].slice(0, 2), ["a", "c"]);
  assert.deepEqual(stepInOrder(w, "Part One", "a", -1), w.order);
  w.order = stepInOrder(w, "Part One", "/Notes", 1);
  assert.deepEqual(titles(w, "Part One").at(-1), "Notes/");
  assert.deepEqual(stepInOrder(w, "Part One", "/Notes", 1), w.order);
});

test("a renamed or moved folder keeps the order of its contents", () => {
  const order = {
    "": ["/Part One", "pre", "/Appendix"],
    "Part One": ["c", "/Notes", "a"],
    "Part One/Notes": ["idea"],
  };
  assert.deepEqual(moveFolderOrder(order, "Part One", "Act I"), {
    "": ["/Act I", "pre", "/Appendix"],
    "Act I": ["c", "/Notes", "a"],
    "Act I/Notes": ["idea"],
  });
  // Moved elsewhere, it leaves its old place for the new one to set.
  const moved = moveFolderOrder(order, "Part One/Notes", "Appendix/Notes");
  assert.deepEqual(moved["Appendix/Notes"], ["idea"]);
  assert.deepEqual(moved["Part One"], ["c", "/Notes", "a"]);
  assert.equal(moved["Part One/Notes"], undefined);
});

test("a folder named __proto__ is an ordinary level", () => {
  const order = sanitizeOrder(JSON.parse('{"__proto__": ["x"]}'));
  assert.deepEqual(Object.keys(order), ["__proto__"]);
  assert.equal(Object.getPrototypeOf(order), Object.prototype);
  const moved = moveFolderOrder(order, "a", "b");
  assert.deepEqual(Object.keys(moved), ["__proto__"]);
});

test("the order is saved with the workspace and restored from a backup", () => {
  const w = initialWorkspace(false);
  const id = w.docs[0].id;
  w.order = { "": [id], Drafts: ["gone", 4, "gone", ""] };
  const loaded = validateWorkspace(structuredClone(w));
  assert.deepEqual(loaded.order, { "": [id], Drafts: ["gone"] });
  const { workspace } = readBackup(JSON.parse(JSON.stringify(w)));
  assert.deepEqual(workspace.order, { "": [id], Drafts: ["gone"] });
  // A damaged order falls back to A–Z instead of refusing the restore.
  w.order = "nonsense";
  assert.equal("order" in validateWorkspace(structuredClone(w)), false);
});

test("below the last row of open folders, something lands at the level it comes from", () => {
  const w = book();
  w.order = {
    "Part One": ["a", "b", "c", "/Notes"],
    "": ["/Appendix", "/Part One"],
  };
  w.docs = w.docs.filter((d) => d.id !== "pre");
  const child = (parent, key) =>
    treeChildren(w, parent).find((c) => c.key === key);
  const lands = (parent, key, home) => {
    const at = landingBelow(w, child(parent, key), parent, home);
    return [at.parent, at.child.key];
  };
  const idea = ["Part One/Notes", "idea"];
  assert.deepEqual(lands(...idea, ""), ["", "/Part One"]);
  assert.deepEqual(lands(...idea, "Part One"), ["Part One", "/Notes"]);
  // From its own folder, or from one that isn't above: right there.
  assert.deepEqual(lands(...idea, "Part One/Notes"), idea);
  assert.deepEqual(lands(...idea, "Appendix"), idea);
  // Not the last row of its folder.
  assert.deepEqual(lands("Part One", "b", ""), ["Part One", "b"]);
});
