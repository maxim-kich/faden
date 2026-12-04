import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";
const {
  folderName,
  inFolder,
  folderPathsOf,
  validFolder,
  validTitle,
  collision,
} = await loadTs("core/names.ts");

const doc = (id, title, folder = "") => ({
  id,
  title,
  folder,
  markdown: "",
});

test("a folder's name is its last part", () => {
  assert.equal(folderName("Book"), "Book");
  assert.equal(folderName("Book/Part one/Drafts"), "Drafts");
  assert.equal(folderName(""), "");
});

test("a name in a folder joins with a slash, and stands alone at the top", () => {
  assert.equal(inFolder("", "Notes"), "Notes");
  assert.equal(inFolder("Book", "Notes"), "Book/Notes");
  assert.equal(inFolder("Book/Part one", "Notes"), "Book/Part one/Notes");
});

test("a nested folder lists itself and every folder above it", () => {
  assert.deepEqual(folderPathsOf(""), []);
  assert.deepEqual(folderPathsOf("Book"), ["Book"]);
  assert.deepEqual(folderPathsOf("Book/Part one/Drafts"), [
    "Book",
    "Book/Part one",
    "Book/Part one/Drafts",
  ]);
  // Empty parts, as from a stray slash, are left out.
  assert.deepEqual(folderPathsOf("/Book//Drafts/"), ["Book", "Book/Drafts"]);
});

test("a folder path is valid when empty or made of plain names", () => {
  assert.equal(validFolder(""), true);
  assert.equal(validFolder("Book"), true);
  assert.equal(validFolder("Book/Part one/Drafts"), true);
  assert.equal(validFolder("Book.old/v1.2"), true);
});

test("a folder path is invalid with a leading slash, a backslash or an empty part", () => {
  assert.equal(validFolder("/Book"), false);
  assert.equal(validFolder("Book\\Drafts"), false);
  assert.equal(validFolder("Book/"), false);
  assert.equal(validFolder("Book//Drafts"), false);
});

test("a folder path is invalid with . or .. as a part", () => {
  assert.equal(validFolder("."), false);
  assert.equal(validFolder(".."), false);
  assert.equal(validFolder("Book/./Drafts"), false);
  assert.equal(validFolder("Book/.."), false);
  assert.equal(validFolder("..."), true);
});

test("a folder path is invalid with spaces around a part, or only spaces", () => {
  assert.equal(validFolder(" "), false);
  assert.equal(validFolder(" Book"), false);
  assert.equal(validFolder("Book/Drafts "), false);
  assert.equal(validFolder("Book/ /Drafts"), false);
  assert.equal(validFolder("Part one"), true);
});

test("a folder path is invalid with a character a disk can't hold", () => {
  for (const c of ["<", ">", ":", '"', "|", "?", "*", "\u0000", "\u001f"])
    assert.equal(validFolder(`Book/Dr${c}afts`), false, JSON.stringify(c));
  assert.equal(validFolder("Book/Drafts "), false);
  assert.equal(validFolder("Book/Dr\u007fafts"), true);
});

test("a title is valid when it has something other than spaces", () => {
  assert.equal(validTitle("Chapter one"), true);
  assert.equal(validTitle(" Chapter one "), true);
  assert.equal(validTitle("v1.2"), true);
  assert.equal(validTitle("..."), true);
  assert.equal(validTitle(""), false);
  assert.equal(validTitle("   "), false);
  assert.equal(validTitle("\t\n"), false);
});

test("a title is invalid as . or .., or with a slash or a character a disk can't hold", () => {
  assert.equal(validTitle("."), false);
  assert.equal(validTitle(".."), false);
  for (const c of [
    "/",
    "\\",
    "<",
    ">",
    ":",
    '"',
    "|",
    "?",
    "*",
    "\u0000",
    "\u001f",
  ])
    assert.equal(validTitle(`Chap${c}ter`), false, JSON.stringify(c));
});

test("two files collide when their paths match ignoring case", () => {
  const docs = [doc("a", "Chapter", "Book"), doc("b", "Notes")];
  assert.equal(collision(docs, doc("c", "chapter", "book")), true);
  assert.equal(collision(docs, doc("c", "CHAPTER", "Book")), true);
  assert.equal(collision(docs, doc("c", "NOTES")), true);
});

test("a file doesn't collide with itself, nor with the same name elsewhere", () => {
  const docs = [doc("a", "Chapter", "Book"), doc("b", "Notes")];
  assert.equal(collision(docs, doc("a", "chapter", "book")), false);
  assert.equal(collision(docs, doc("c", "Chapter")), false);
  assert.equal(collision(docs, doc("c", "Chapter", "Book/Drafts")), false);
  assert.equal(collision(docs, doc("c", "Notes", "Book")), false);
  assert.equal(collision([], doc("c", "Notes")), false);
});
