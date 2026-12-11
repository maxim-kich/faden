// A Scroll's rules (src/core/scroll.ts): which lines it shows, in which
// order, how its document is built, when the editor's lines can be saved
// back to their files, and how its lines follow the file panel.
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";
const {
  scrollOutline,
  buildScroll,
  checkLines,
  fileDoc,
  planLines,
  hasFiles,
  SCROLL_FILE,
  SCROLL_TITLE,
  SCROLL_FOLDER,
} = await loadTs("core/scroll.ts");
const { scopeDocs } = await loadTs("export/manuscript.ts");

const doc = (id, title, folder, markdown = `${title} text`) => ({
  id,
  title,
  folder,
  markdown,
  updated: "",
  comments: [],
  proposals: [],
  translations: {},
  chat: [],
});
function book() {
  return {
    docs: [
      doc("p", "Prologue", "Book"),
      doc("c2", "Two", "Book/Chapters"),
      doc("c1", "One", "Book/Chapters"),
      doc("n", "Notes", "Book/Chapters/Drafts"),
      doc("x", "Elsewhere", "Other"),
      doc("t", "Top", ""),
    ],
    folders: ["Book", "Book/Empty"],
    order: { Book: ["/Chapters", "p"], "Book/Chapters": ["c1", "c2"] },
  };
}

test("a Scroll shows every file below its folder in the panel's order", () => {
  const w = book();
  const lines = scrollOutline(w, "Book");
  assert.deepEqual(
    lines.map((l) => [l.kind, l.key, l.depth]),
    [
      ["folder", "/Book/Chapters", 0],
      ["file", "c1", 1],
      ["file", "c2", 1],
      ["folder", "/Book/Chapters/Drafts", 1],
      ["file", "n", 2],
      ["file", "p", 0],
      ["folder", "/Book/Empty", 0],
    ],
  );
  assert.equal(lines[0].name, "Chapters");
  assert.equal(lines[1].title, "One");
});

test("its files are the ones an export of the folder compiles, in the same order", () => {
  const w = book();
  for (const folder of ["Book", "Book/Chapters", "Book/Chapters/Drafts"])
    assert.deepEqual(
      scrollOutline(w, folder)
        .filter((l) => l.kind === "file")
        .map((l) => l.id),
      scopeDocs(w.docs, w, { kind: "folder", folder }).map((d) => d.id),
      folder,
    );
  assert.equal(hasFiles(scrollOutline(w, "Book/Empty")), false);
  assert.equal(hasFiles(scrollOutline(w, "Book")), true);
});

test("building puts each file's own content after its name", () => {
  const w = book();
  const outline = scrollOutline(w, "Book/Chapters");
  const content = {
    c1: { type: "doc", content: [{ type: "paragraph", attrs: { id: "b1" } }] },
    c2: { type: "doc", content: [] },
  };
  const built = buildScroll(outline, (id) => content[id]);
  assert.equal(built.type, "doc");
  const [one, two, drafts, notes] = built.content;
  assert.deepEqual(one, {
    type: SCROLL_FILE,
    attrs: { docId: "c1", depth: 0 },
    content: [
      { type: SCROLL_TITLE, attrs: { title: "One" } },
      { type: "paragraph", attrs: { id: "b1" } },
    ],
  });
  // An empty file still has a paragraph to type in.
  assert.deepEqual(two.content.slice(1), [{ type: "paragraph" }]);
  assert.equal(drafts.type, SCROLL_FOLDER);
  assert.equal(notes.attrs.docId, "n");
  // A file comes back out exactly as it went in.
  assert.deepEqual(fileDoc(one), content.c1);
  assert.equal(fileDoc(drafts), null);
  assert.equal(fileDoc({ type: SCROLL_FILE, content: [] }), null);
});

test("lines are saved only when every one is matched to a file with certainty", () => {
  const outline = scrollOutline(book(), "Book/Chapters");
  const file = (docId, first = SCROLL_TITLE) => ({
    type: SCROLL_FILE,
    docId,
    first,
  });
  const folder = { type: SCROLL_FOLDER, path: "Book/Chapters/Drafts" };
  assert.equal(
    checkLines([file("c1"), file("c2"), folder, file("n")], outline),
    null,
  );
  // Some files not shown (yet) is no harm: each line still has its file.
  assert.equal(checkLines([file("c1")], outline), null);
  assert.match(checkLines([file("c1"), file("c1")], outline), /twice/);
  assert.match(checkLines([file("x")], outline), /isn't in this Scroll/);
  assert.match(checkLines([file(null)], outline), /isn't in this Scroll/);
  assert.match(checkLines([file("c1", "paragraph")], outline), /name/);
  assert.match(checkLines([{ type: "paragraph" }], outline), /outside/);
});

test("following the panel moves as few lines as it can", () => {
  const apply = (current, plan) => {
    let lines = current.filter((k) => !plan.remove.includes(k));
    for (const { key, after } of plan.insert)
      lines.splice(after === null ? 0 : lines.indexOf(after) + 1, 0, key);
    return lines;
  };
  const cases = [
    [["a", "b", "c"], ["a", "b", "c"], 0],
    [["a", "b", "c"], ["c", "a", "b"], 1],
    [["a", "b", "c", "d"], ["a", "c", "d", "b"], 1],
    [["a", "b", "c"], ["a", "c"], 1],
    [["a", "c"], ["a", "b", "c"], 0],
    [[], ["a", "b"], 0],
    [["a", "b"], [], 2],
    [["a", "b", "c", "d"], ["d", "c", "b", "a"], 3],
  ];
  for (const [current, wanted, removed] of cases) {
    const plan = planLines(current, wanted);
    assert.deepEqual(apply(current, plan), wanted, `${current} → ${wanted}`);
    assert.equal(plan.remove.length, removed, `${current} → ${wanted}`);
  }
  // A line in `edited` stays put; the others move around it.
  const moved = planLines(["a", "b", "c"], ["b", "c", "a"], new Set(["a"]));
  assert.deepEqual(apply(["a", "b", "c"], moved), ["b", "c", "a"]);
  assert.deepEqual(moved.remove, ["b", "c"]);
  // Random orders always come out right.
  let seed = 7;
  const random = (n) => (((seed = (seed * 16807) % 2147483647) % n) + n) % n;
  for (let round = 0; round < 300; round++) {
    const keys = Array.from({ length: random(8) }, (_, i) => `k${i}`);
    const current = keys.filter(() => random(4));
    const wanted = keys.filter(() => random(4));
    for (let i = wanted.length - 1; i > 0; i--) {
      const j = random(i + 1);
      [wanted[i], wanted[j]] = [wanted[j], wanted[i]];
    }
    assert.deepEqual(apply(current, planLines(current, wanted)), wanted);
    const edited = new Set(current.filter(() => !random(3)));
    assert.deepEqual(
      apply(current, planLines(current, wanted, edited)),
      wanted,
    );
  }
});

test("the arrows go to the file before or after the caret's, and stop at the ends", async () => {
  const { fileIndexAt, stepFile } = await loadTs("core/scrollFiles.ts");
  // A folder line first (0 to 2), then three files.
  const starts = [
    { id: "a", at: 2 },
    { id: "b", at: 20 },
    { id: "c", at: 41 },
  ];
  assert.equal(fileIndexAt(starts, 1), -1);
  assert.equal(fileIndexAt(starts, 5), 0);
  assert.equal(fileIndexAt(starts, 20), 1);
  assert.equal(fileIndexAt(starts, 60), 2);
  assert.equal(stepFile(starts, 5, -1), null);
  assert.equal(stepFile(starts, 5, 1)?.id, "b");
  assert.equal(stepFile(starts, 30, -1)?.id, "a");
  assert.equal(stepFile(starts, 30, 1)?.id, "c");
  assert.equal(stepFile(starts, 50, 1), null);
  // Before the first file, down goes to it.
  assert.equal(stepFile(starts, 1, 1)?.id, "a");
  assert.equal(stepFile([], 0, 1), null);
});
