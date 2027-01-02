import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const { FLAGS_KEY, flagOn, onSite, resolveFlags } = await loadTs("flags.ts");
/** What everyone gets. */
const usual = {
  comments: false,
  dictation: true,
  accounts: false,
  invited: false,
};

test("comments are off unless a list turns them on", () => {
  assert.equal(flagOn("comments"), false);
  assert.deepEqual(resolveFlags(), { ...usual, comments: false });
  assert.deepEqual(resolveFlags("", null, undefined), {
    ...usual,
    comments: false,
  });
  assert.deepEqual(resolveFlags("comments"), { ...usual, comments: true });
  assert.deepEqual(resolveFlags(" other , comments "), {
    ...usual,
    comments: true,
  });
});

test("staging shows accounts to everybody, and no other site does", () => {
  const shown = (host, ...own) => resolveFlags(onSite(host), ...own).invited;
  assert.equal(shown("staging.writer.fdn.md"), true);
  assert.equal(shown("staging.writer.fdn.md", "-invited"), false);
  for (const host of ["writer.fdn.md", "localhost", "", "x.writer.fdn.md"])
    assert.equal(shown(host), false, host);
});

test("dictation is there unless a list turns it off", () => {
  assert.equal(flagOn("dictation"), true);
  assert.deepEqual(resolveFlags("-dictation"), { ...usual, dictation: false });
});

test("a later list wins over an earlier one, and can turn a flag off", () => {
  assert.deepEqual(resolveFlags("comments", "", null), {
    ...usual,
    comments: true,
  });
  assert.deepEqual(resolveFlags("comments", "-comments"), {
    ...usual,
    comments: false,
  });
  assert.deepEqual(resolveFlags("-comments", "comments"), {
    ...usual,
    comments: true,
  });
});

test("names that aren't flags change nothing", () => {
  // "stone" was the redesign's flag: a list that still names it changes nothing.
  const list = "toString,__proto__,-constructor,Comments,-,,comments=1,stone";
  assert.deepEqual(resolveFlags(list), { ...usual, comments: false });
});

test("an old list naming the flag Scrolls had changes nothing", () => {
  assert.deepEqual(resolveFlags("scrolls"), usual);
  assert.deepEqual(resolveFlags("scrolls,comments", "-scrolls"), {
    ...usual,
    comments: true,
  });
});

test("this browser's list has a storage key of its own", () => {
  assert.equal(FLAGS_KEY, "faden.flags");
});
