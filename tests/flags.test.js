import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const { FLAGS_KEY, flagOn, resolveFlags } = await loadTs("flags.ts");
const off = { comments: false, dictation: false };

test("comments are off unless a list turns them on", () => {
  assert.equal(flagOn("comments"), false);
  assert.deepEqual(resolveFlags(), { ...off, comments: false });
  assert.deepEqual(resolveFlags("", null, undefined), {
    ...off,
    comments: false,
  });
  assert.deepEqual(resolveFlags("comments"), { ...off, comments: true });
  assert.deepEqual(resolveFlags(" other , comments "), {
    ...off,
    comments: true,
  });
});

test("a later list wins over an earlier one, and can turn a flag off", () => {
  assert.deepEqual(resolveFlags("comments", "", null), {
    ...off,
    comments: true,
  });
  assert.deepEqual(resolveFlags("comments", "-comments"), {
    ...off,
    comments: false,
  });
  assert.deepEqual(resolveFlags("-comments", "comments"), {
    ...off,
    comments: true,
  });
});

test("names that aren't flags change nothing", () => {
  // "stone" was the redesign's flag: a list that still names it changes nothing.
  const list = "toString,__proto__,-constructor,Comments,-,,comments=1,stone";
  assert.deepEqual(resolveFlags(list), { ...off, comments: false });
});

test("an old list naming the flag Scrolls had changes nothing", () => {
  assert.deepEqual(resolveFlags("scrolls"), off);
  assert.deepEqual(resolveFlags("scrolls,comments", "-scrolls"), {
    ...off,
    comments: true,
  });
});

test("this browser's list has a storage key of its own", () => {
  assert.equal(FLAGS_KEY, "faden.flags");
});
