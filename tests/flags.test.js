import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const { FLAGS_KEY, flagOn, resolveFlags } = await loadTs("flags.ts");

test("comments are off unless a list turns them on", () => {
  assert.equal(flagOn("comments"), false);
  assert.deepEqual(resolveFlags(), { comments: false, keepProofreads: false });
  assert.deepEqual(resolveFlags("", null, undefined), {
    comments: false,
    keepProofreads: false,
  });
  assert.deepEqual(resolveFlags("comments"), {
    comments: true,
    keepProofreads: false,
  });
  assert.deepEqual(resolveFlags(" other , comments "), {
    comments: true,
    keepProofreads: false,
  });
});

test("a later list wins over an earlier one, and can turn a flag off", () => {
  assert.deepEqual(resolveFlags("comments", "", null), {
    comments: true,
    keepProofreads: false,
  });
  assert.deepEqual(resolveFlags("comments", "-comments"), {
    comments: false,
    keepProofreads: false,
  });
  assert.deepEqual(resolveFlags("-comments", "comments"), {
    comments: true,
    keepProofreads: false,
  });
});

test("proofreads are kept across a reload only when a list says so", () => {
  assert.equal(flagOn("keepProofreads"), false);
  assert.deepEqual(resolveFlags("keepProofreads"), {
    comments: false,
    keepProofreads: true,
  });
});

test("names that aren't flags change nothing", () => {
  const list = "toString,__proto__,-constructor,Comments,-,,comments=1";
  assert.deepEqual(resolveFlags(list), {
    comments: false,
    keepProofreads: false,
  });
});

test("this browser's list has a storage key of its own", () => {
  assert.equal(FLAGS_KEY, "faden.flags");
});
