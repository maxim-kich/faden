import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";
const { importable, importName, importFolder, readImport, sha256Hex } =
  await loadTs("core/importing.ts");

const picked = (name, bytes, relativePath = "", size = bytes.length) => ({
  name,
  relativePath,
  size,
  bytes: async () => new Uint8Array(bytes).buffer,
});
const utf8 = (text) => [...new TextEncoder().encode(text)];

test("only Markdown and plain-text files can be imported", () => {
  for (const name of [
    "a.md",
    "b.MARKDOWN",
    "c.txt",
    "d.Md",
    ".md",
    ".notes.md",
  ])
    assert.equal(importable(name), true, name);
  for (const name of ["a.pdf", "md", "a.md.bak", "a.docx"])
    assert.equal(importable(name), false, name);
});

test("an imported file's name loses its extension, once", () => {
  assert.equal(importName("Notes.md"), "Notes");
  assert.equal(importName("Draft.MarkDown"), "Draft");
  assert.equal(importName("todo.txt"), "todo");
  assert.equal(importName("Old.md.md"), "Old.md");
  assert.equal(importName("a.md.txt"), "a.md");
  assert.equal(importName(".md"), "");
  assert.equal(importName(".notes.md"), ".notes");
});

test("an imported file's folder is its relative path without the file", () => {
  assert.equal(importFolder(""), "");
  assert.equal(importFolder("Notes.md"), "");
  assert.equal(importFolder("Book/Notes.md"), "Book");
  assert.equal(importFolder("Book/Part 1/Notes.md"), "Book/Part 1");
  // Only "/" separates folders.
  assert.equal(importFolder("Book\\Notes.md"), "");
});

test("readImport makes an entry from a picked file, reading it once", async () => {
  let reads = 0;
  const file = {
    ...picked("Chapter.md", utf8("# Héllo"), "Book/Chapter.md"),
    bytes: async () => {
      reads++;
      return new Uint8Array(utf8("# Héllo")).buffer;
    },
  };
  assert.deepEqual(await readImport(file), {
    ok: true,
    entry: { name: "Chapter", folder: "Book", markdown: "# Héllo" },
  });
  assert.equal(reads, 1);
});

test("readImport puts a file picked without a folder at the top", async () => {
  assert.deepEqual(await readImport(picked("Loose.txt", utf8("x"))), {
    ok: true,
    entry: { name: "Loose", folder: "", markdown: "x" },
  });
});

test("readImport refuses a file over 2 MB without reading it", async () => {
  const file = {
    name: "Big.md",
    relativePath: "",
    size: 2_000_001,
    bytes: () => assert.fail("not read"),
  };
  assert.deepEqual(await readImport(file), {
    ok: false,
    error: "Big.md exceeds the 2 MB import limit.",
  });
  // Exactly 2 MB is still allowed.
  const limit = await readImport(picked("Edge.md", [65], "", 2_000_000));
  assert.equal(limit.ok, true);
});

test("readImport keeps a byte-order mark", async () => {
  const result = await readImport(picked("Bom.md", [0xef, 0xbb, 0xbf, 65]));
  assert.equal(result.ok, true);
  assert.equal(result.entry.markdown, "﻿A");
});

test("readImport throws the decoder's error for text that isn't valid UTF-8", async () => {
  await assert.rejects(
    readImport(picked("Latin.txt", [0x63, 0x61, 0x66, 0xe9])),
    {
      name: "TypeError",
      message: "The encoded data was not valid for encoding utf-8",
    },
  );
});

test("readImport passes on a failed read as it is", async () => {
  const failing = (reason) => ({
    name: "Gone.md",
    relativePath: "",
    size: 1,
    bytes: () => Promise.reject(reason),
  });
  await assert.rejects(readImport(failing("gone")), (e) => e === "gone");
  await assert.rejects(readImport(failing(null)), (e) => e === null);
});

test("sha256Hex gives the SHA-256 of the UTF-8 text in lowercase hex", async () => {
  assert.equal(
    await sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  assert.equal(
    await sha256Hex(""),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  );
});

test("sha256Hex throws at once when the digest does", () => {
  const digest = crypto.subtle.digest;
  crypto.subtle.digest = () => {
    throw new Error("no digest");
  };
  try {
    assert.throws(() => sha256Hex("a"), { message: "no digest" });
  } finally {
    crypto.subtle.digest = digest;
  }
});
