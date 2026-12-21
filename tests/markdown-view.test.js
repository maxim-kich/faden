import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const stored = new Map();
let refuse = false;
globalThis.localStorage = {
  getItem: (k) => stored.get(k) ?? null,
  setItem: (k, v) => {
    if (refuse) throw new Error("QuotaExceededError");
    stored.set(k, v);
  },
};
const { MARKDOWN_VIEW_KEY, setShowsMarkdown, showsMarkdown } = await loadTs(
  "platform/markdownView.ts",
);
const saved = () => JSON.parse(stored.get(MARKDOWN_VIEW_KEY));

test("one choice for the whole workspace, kept on this device", () => {
  assert.equal(showsMarkdown("new", "a"), false);
  setShowsMarkdown("new", true);
  assert.equal(showsMarkdown("new", "a"), true);
  assert.equal(showsMarkdown("new", "b"), true);
  assert.deepEqual(saved(), { new: true });
});

test("choices from when each file and Scroll had its own: the open one's counts, once, and the lists stay", () => {
  const files = JSON.stringify(["a", 7]);
  const scrolls = JSON.stringify({ inScroll: ["Novel"], other: ["Novel"] });
  stored.set("faden.sourceViews", files);
  stored.set("faden.scrollSourceViews", scrolls);
  stored.set("faden.openScroll", JSON.stringify({ inScroll: "Novel" }));
  assert.equal(showsMarkdown("fileOn", "a"), true);
  assert.equal(showsMarkdown("fileOff", "b"), false);
  assert.equal(showsMarkdown("inScroll", "b"), true);
  // Decided: another file's old choice changes nothing any more.
  assert.equal(showsMarkdown("fileOn", "b"), true);
  assert.equal(showsMarkdown("fileOff", "a"), false);
  assert.equal(saved().fileOff, false);
  assert.equal(stored.get("faden.sourceViews"), files);
  assert.equal(stored.get("faden.scrollSourceViews"), scrolls);
});

test("damaged lists count as no choice", () => {
  stored.set("faden.sourceViews", "{");
  stored.set("faden.scrollSourceViews", "[]");
  assert.equal(showsMarkdown("damaged", "a"), false);
});

test("storage that refuses keeps the choice until the page closes", () => {
  refuse = true;
  setShowsMarkdown("full", true);
  setShowsMarkdown("new", false);
  assert.equal(showsMarkdown("full", "a"), true);
  refuse = false;
});

test("another tab's workspace keeps its choice", () => {
  stored.set(MARKDOWN_VIEW_KEY, JSON.stringify({ elsewhere: true }));
  setShowsMarkdown("here", true);
  assert.deepEqual(saved(), { elsewhere: true, here: true });
});
