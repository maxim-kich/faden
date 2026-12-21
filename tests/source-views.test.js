import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const stored = new Map([["faden.sourceViews", JSON.stringify(["a", 7])]]);
let refuse = false;
globalThis.localStorage = {
  getItem: (k) => stored.get(k) ?? null,
  setItem: (k, v) => {
    if (refuse) throw new Error("QuotaExceededError");
    stored.set(k, v);
  },
};
const { SOURCE_VIEWS_KEY, showsSource, setShowsSource } = await loadTs(
  "platform/sourceViews.ts",
);

test("each file's view is kept on this device, by the file's id", () => {
  assert.equal(SOURCE_VIEWS_KEY, "faden.sourceViews");
  assert.equal(showsSource("a"), true);
  assert.equal(showsSource("b"), false);
  setShowsSource("b", true);
  assert.deepEqual(JSON.parse(stored.get(SOURCE_VIEWS_KEY)), ["a", "b"]);
  setShowsSource("a", false);
  assert.deepEqual(JSON.parse(stored.get(SOURCE_VIEWS_KEY)), ["b"]);
});

test("storage that refuses keeps the choice until the page closes", () => {
  refuse = true;
  setShowsSource("c", true);
  assert.equal(showsSource("c"), true);
  refuse = false;
});

test("a choice made in another tab stays when this one changes another file", () => {
  stored.set(SOURCE_VIEWS_KEY, JSON.stringify(["b", "c", "other-tab"]));
  setShowsSource("d", true);
  assert.deepEqual(JSON.parse(stored.get(SOURCE_VIEWS_KEY)), [
    "b",
    "c",
    "other-tab",
    "d",
  ]);
});

test("choices refused by full storage outlast the next change, on and off", () => {
  stored.set(SOURCE_VIEWS_KEY, JSON.stringify(["was-on"]));
  refuse = true;
  setShowsSource("turned-on", true);
  setShowsSource("was-on", false);
  setShowsSource("next", true);
  assert.equal(showsSource("turned-on"), true);
  assert.equal(showsSource("was-on"), false);
  // Another tab's choice, then room again: everything is kept.
  stored.set(SOURCE_VIEWS_KEY, JSON.stringify(["was-on", "other-tab"]));
  refuse = false;
  setShowsSource("last", true);
  assert.deepEqual(JSON.parse(stored.get(SOURCE_VIEWS_KEY)), [
    "other-tab",
    "turned-on",
    "next",
    "last",
  ]);
  // Once stored, another tab's later change counts again.
  stored.set(SOURCE_VIEWS_KEY, "[]");
  setShowsSource("b", true);
  assert.equal(showsSource("turned-on"), false);
});
