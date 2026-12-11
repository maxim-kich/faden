// A Scroll's Markdown view (src/core/scrollSource.ts): one text of every
// file's Markdown, each after a boundary, and taking it apart again so that
// no text ever moves from one file to another.
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";
const {
  joinSource,
  splitSource,
  reachesBoundary,
  outsideBoundaries,
  fileAt,
  boundaryText,
} = await loadTs("core/scrollSource.ts");

const files = [
  { id: "a", markdown: "It was a dark night.\n" },
  { id: "b", markdown: "# Storm\n\nRain fell." },
  { id: "c", markdown: "" },
];

test("joining and splitting gives every file its Markdown back exactly", () => {
  const { text, boundaries } = joinSource(files);
  assert.equal(
    text,
    "​\nIt was a dark night.\n\n​\n# Storm\n\nRain fell.\n​\n",
  );
  assert.deepEqual(
    boundaries.map((b) => text.slice(b.from, b.to)),
    [boundaryText(true), boundaryText(false), boundaryText(false)],
  );
  assert.deepEqual(
    [...splitSource(text, boundaries)],
    files.map((f) => [f.id, f.markdown]),
  );
  assert.deepEqual([...splitSource("", [])], []);
});

test("an edit inside one file changes only that file", () => {
  const { text, boundaries } = joinSource(files);
  const at = text.indexOf("Rain");
  const edited = text.slice(0, at) + "Cold " + text.slice(at);
  const moved = boundaries.map((b) =>
    b.from > at ? { ...b, from: b.from + 5, to: b.to + 5 } : b,
  );
  const split = splitSource(edited, moved);
  assert.equal(split.get("a"), files[0].markdown);
  assert.equal(split.get("b"), "# Storm\n\nCold Rain fell.");
  assert.equal(split.get("c"), "");
});

test("boundaries that can't be trusted save nothing", () => {
  const { text, boundaries } = joinSource(files);
  // The text of a boundary changed.
  const broken = text.replace("\n​\n#", "\nX\n#");
  assert.equal(typeof splitSource(broken, boundaries), "string");
  // Text ahead of the first file.
  assert.equal(
    typeof splitSource(
      "x" + text,
      boundaries.map((b) => ({ ...b, from: b.from + 1, to: b.to + 1 })),
    ),
    "string",
  );
  // A file twice.
  assert.equal(
    typeof splitSource(text, [
      boundaries[0],
      { ...boundaries[1], id: "a" },
      boundaries[2],
    ]),
    "string",
  );
  // Overlapping.
  assert.equal(
    typeof splitSource(text, [
      boundaries[0],
      { ...boundaries[1], to: boundaries[2].from + 1 },
      boundaries[2],
    ]),
    "string",
  );
  assert.equal(typeof splitSource("text", []), "string");
});

test("a change reaches a boundary only by going into it, not by touching it", () => {
  const { boundaries } = joinSource(files);
  const b = boundaries[1];
  assert.equal(reachesBoundary(b.from, b.from, boundaries), false);
  assert.equal(reachesBoundary(b.to, b.to, boundaries), false);
  assert.equal(reachesBoundary(b.from + 1, b.from + 1, boundaries), true);
  assert.equal(reachesBoundary(b.from - 3, b.from, boundaries), false);
  assert.equal(reachesBoundary(b.to, b.to + 3, boundaries), false);
  assert.equal(reachesBoundary(b.from - 3, b.to + 3, boundaries), true);
});

test("a range across files is taken apart around the boundaries", () => {
  const { text, boundaries } = joinSource(files);
  const from = text.indexOf("dark");
  const to = text.indexOf("fell");
  assert.deepEqual(outsideBoundaries(from, to, boundaries), [
    { from, to: boundaries[1].from },
    { from: boundaries[1].to, to },
  ]);
  // Everything: each file's text, never a boundary.
  assert.deepEqual(outsideBoundaries(0, text.length, boundaries), [
    { from: boundaries[0].to, to: boundaries[1].from },
    { from: boundaries[1].to, to: boundaries[2].from },
  ]);
  assert.deepEqual(outsideBoundaries(from, from + 4, boundaries), [
    { from, to: from + 4 },
  ]);
});

test("a position names its file and its place in that file", () => {
  const { text, boundaries } = joinSource(files);
  assert.deepEqual(fileAt(text.indexOf("dark"), boundaries), {
    id: "a",
    offset: "It was a ".length,
  });
  // The end of a file, just before the next boundary.
  assert.deepEqual(fileAt(boundaries[1].from, boundaries), {
    id: "a",
    offset: files[0].markdown.length,
  });
  assert.deepEqual(fileAt(boundaries[1].to, boundaries), {
    id: "b",
    offset: 0,
  });
  assert.deepEqual(fileAt(0, boundaries), { id: "a", offset: 0 });
  assert.equal(fileAt(0, []), null);
});
