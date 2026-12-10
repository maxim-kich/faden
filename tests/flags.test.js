import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const { FLAGS_KEY, flagOn, resolveFlags } = await loadTs("flags.ts");
const off = { comments: false, scrolls: false };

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
  const list = "toString,__proto__,-constructor,Comments,-,,comments=1";
  assert.deepEqual(resolveFlags(list), { ...off, comments: false });
});

test("Scrolls are off unless a list turns them on", () => {
  assert.equal(flagOn("scrolls"), false);
  assert.deepEqual(resolveFlags(), off);
  assert.deepEqual(resolveFlags("scrolls,comments", "-comments"), {
    ...off,
    scrolls: true,
  });
});

test("this browser's list has a storage key of its own", () => {
  assert.equal(FLAGS_KEY, "faden.flags");
});
