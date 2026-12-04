import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { loadTs } from "./load-ts.js";

const {
  findPattern,
  replaceInMarkdown,
  replacementFor,
  matchText,
  matchContext,
  findInSource,
  escapeMarkdownText,
} = await loadTs("replace.ts");
const { findInMarkdown, readingText } = await loadTs("readingText.ts");
const {
  searchProject,
  planReplace,
  applyReplace,
  replaceAcrossProject,
  matchKey,
  BEFORE_REPLACE,
} = await loadTs("projectReplace.ts");
const { restoreVersion } = await loadTs("history.ts");

const replaceAll = (markdown, options) => {
  const pattern = findPattern(options);
  return replaceInMarkdown(
    markdown,
    findInMarkdown(markdown, pattern),
    options.replacement,
    !!options.regex,
  );
};
const doc = (id, title, markdown, extra = {}) => ({
  id,
  title,
  folder: "",
  markdown,
  updated: "2026-11-01T10:00:00.000Z",
  comments: [],
  proposals: [],
  translations: {},
  chat: [],
  ...extra,
});
const workspace = (docs) => ({
  version: 1,
  docs,
  folders: [],
  sources: [],
  settings: {},
  activeId: docs[0].id,
  chat: [],
});

test("link, image and wikilink targets survive a replace", () => {
  const markdown = [
    "Anna met [Anna](Anna.md 'About Anna') at the door.",
    '![Anna at the sea](images/Anna.png "Anna")',
    "See [[Anna]] and [[Anna|Anna, later]].",
    "Visit <https://example.com/Anna> or https://anna.example/Anna, or write anna@example.com.",
    "[Anna][anna-ref] and a footnote[^Anna].",
    "",
    "[anna-ref]: https://example.com/Anna",
    '<span title="Anna">Anna</span><!-- Anna -->',
  ].join("\n");
  const result = replaceAll(markdown, { query: "anna", replacement: "Hanna" });
  assert.equal(
    result,
    [
      "Hanna met [Hanna](Anna.md 'About Anna') at the door.",
      '![Anna at the sea](images/Anna.png "Anna")',
      "See [[Anna]] and [[Anna|Hanna, later]].",
      "Visit <https://example.com/Anna> or https://anna.example/Anna, or write anna@example.com.",
      "[Hanna][anna-ref] and a footnote[^Anna].",
      "",
      "[anna-ref]: https://example.com/Anna",
      '<span title="Anna">Hanna</span><!-- Anna -->',
    ].join("\n"),
  );
});

test("a link that wraps an image keeps both addresses", () => {
  const markdown = "[![Anna](a/Anna.png)](Anna.md) Anna";
  assert.equal(
    replaceAll(markdown, { query: "Anna", replacement: "Mira" }),
    "[![Anna](a/Anna.png)](Anna.md) Mira",
  );
});

test("only matched characters change: line endings and spacing keep their bytes", () => {
  const markdown = "# Anna\r\n\r\n  Anna  walked.\t\r\n\r\n- Anna\r\n";
  assert.equal(
    replaceAll(markdown, { query: "Anna", replacement: "Mira" }),
    "# Mira\r\n\r\n  Mira  walked.\t\r\n\r\n- Mira\r\n",
  );
});

test("match case, whole words and regular expressions", () => {
  const text = "Anna, anna and Annabel. ANNA!";
  const count = (options) => findInMarkdown(text, findPattern(options)).length;
  assert.equal(count({ query: "anna" }), 4);
  assert.equal(count({ query: "Anna", matchCase: true }), 2);
  assert.equal(count({ query: "anna", wholeWord: true }), 3);
  assert.equal(count({ query: "Anna", wholeWord: true, matchCase: true }), 1);
  assert.equal(count({ query: "ann?a\\b", regex: true }), 3);
  // Whole words respect letters beyond ASCII.
  assert.equal(
    findInMarkdown("Zoë Zoëlla", findPattern({ query: "Zoë", wholeWord: true }))
      .length,
    1,
  );
  assert.equal(
    replaceAll("Smith, John", {
      query: "(\\w+), (\\w+)",
      replacement: "$2 $1 ($&) $$",
      regex: true,
    }),
    "John Smith (Smith, John) $",
  );
  assert.equal(findPattern({ query: "(", regex: true }), "Not a valid pattern");
  assert.equal(findPattern({ query: "" }), null);
  // Literal searches treat punctuation as text.
  assert.equal(count({ query: "Annabel." }), 1);
  assert.equal(count({ query: "a-b" }), 0);
});

test("empty regular-expression matches replace nothing and do not loop", () => {
  const pattern = findPattern({ query: "x*", regex: true });
  assert.deepEqual(
    matchText("axxb", pattern).map((m) => [m.from, m.to]),
    [[1, 3]],
  );
  assert.equal(
    matchText("abc", findPattern({ query: "^", regex: true })).length,
    0,
  );
});

test("replacement text cannot add Markdown formatting outside code", () => {
  assert.equal(
    replaceAll("Anna and `Anna`", { query: "Anna", replacement: "*Mira_*" }),
    "\\*Mira\\_\\* and `*Mira_*`",
  );
  assert.equal(
    replaceAll("```\nAnna [x](y)\n```\nAnna", {
      query: "Anna",
      replacement: "<b>",
    }),
    "```\n<b> [x](y)\n```\n\\<b\\>",
  );
});

test("replacementFor expands groups only in regex mode", () => {
  const m = { from: 0, to: 4, groups: ["An", "na"] };
  assert.equal(replacementFor(m, "Anna", "$2$1", true), "naAn");
  assert.equal(replacementFor(m, "Anna", "$2$1", false), "$2$1");
  assert.equal(replacementFor(m, "Anna", "$3", true), "$3");
});

test("context shows the match's line without its Markdown prefix", () => {
  const text = "First line\n## The night Anna left the house\nLast";
  const [m] = findInMarkdown(text, findPattern({ query: "Anna" }));
  assert.deepEqual(matchContext(text, m), {
    before: "The night ",
    match: "Anna",
    after: " left the house",
  });
  const linked = "Go **now**, [Anna](Anna.md) said to [[Bo|Bob]] ![x](x.png).";
  assert.deepEqual(
    matchContext(
      linked,
      findInMarkdown(linked, findPattern({ query: "Anna" }))[0],
    ),
    { before: "Go now, ", match: "Anna", after: " said to Bob ." },
  );
  const long = `${"word ".repeat(60)}Anna${" more".repeat(60)}`;
  const context = matchContext(
    long,
    findInMarkdown(long, findPattern({ query: "Anna" }))[0],
  );
  assert.ok(context.before.startsWith("…") && context.after.endsWith("…"));
  assert.ok(context.before.length + context.after.length < 100);
});

test("project replace changes only chosen matches and files with matches", async () => {
  const docs = [
    doc("a", "One", "Anna smiled.\n\nAnna left."),
    doc("b", "Two", "No one here."),
    doc("c", "Three", "[Anna](Anna.md) and Anna."),
  ];
  const results = await searchProject(docs, findPattern({ query: "Anna" }));
  assert.deepEqual(
    results.map((r) => [r.doc.id, r.matches.length]),
    [
      ["a", 2],
      ["c", 2],
    ],
  );
  // Untick the second match in One, and every match in Three.
  const excluded = new Set([
    matchKey("a", results[0].matches[1]),
    ...results[1].matches.map((m) => matchKey("c", m)),
  ]);
  const plans = planReplace(
    results,
    { query: "Anna", replacement: "Hanna" },
    excluded,
  );
  assert.deepEqual(
    plans.map((p) => [p.id, p.count, p.after]),
    [["a", 1, "Hanna smiled.\n\nAnna left."]],
  );
  const before = workspace(docs);
  const { workspace: after, applied } = applyReplace(before, plans, "Test");
  assert.equal(applied.length, 1);
  // Files without a chosen match are the very same objects: not rewritten.
  assert.equal(after.docs[1], before.docs[1]);
  assert.equal(after.docs[2], before.docs[2]);
});

test("a project-wide replace can be undone per file from version history", async () => {
  const original = "Anna walked to [the shop](shops/Anna.md).\r\n";
  const docs = [
    doc("a", "One", original, { revisions: [] }),
    doc("b", "Two", "Anna again."),
  ];
  const results = await searchProject(docs, findPattern({ query: "Anna" }));
  const plans = planReplace(results, { query: "Anna", replacement: "Mira" });
  const { workspace: next } = applyReplace(
    workspace(docs),
    plans,
    "Text before replacing “Anna” with “Mira” in all files.",
  );
  const one = next.docs[0];
  assert.equal(one.markdown, "Mira walked to [the shop](shops/Anna.md).\r\n");
  const version = one.revisions.at(-1);
  assert.equal(version.name, BEFORE_REPLACE);
  assert.equal(version.markdown, original);
  assert.match(version.description, /Anna.*Mira/);
  assert.ok(next.docs[1].revisions.some((r) => r.name === BEFORE_REPLACE));
  // Restoring that version brings the file back, byte for byte.
  const restored = restoreVersion(one, version.markdown, "Before replace");
  assert.equal(restored.markdown, original);
});

test("a file edited after the search is left alone", async () => {
  const docs = [doc("a", "One", "Anna.")];
  const results = await searchProject(docs, findPattern({ query: "Anna" }));
  const plans = planReplace(results, { query: "Anna", replacement: "Mira" });
  const edited = workspace([{ ...docs[0], markdown: "Anna, edited." }]);
  const { workspace: next, stale } = applyReplace(edited, plans, "Test");
  assert.equal(next, edited);
  assert.deepEqual(
    stale.map((p) => p.id),
    ["a"],
  );
});

test("desktop: saves clean files through the hash check, never overwrites changed ones", async () => {
  const sha = (text) => createHash("sha256").update(text).digest("hex");
  const docs = [
    doc("a", "Clean", "Anna.", { fileHandle: "h-a", fileHash: sha("Anna.") }),
    doc("b", "Unsaved", "Anna, unsaved.", {
      fileHandle: "h-b",
      fileHash: sha("Anna."),
    }),
    doc("c", "Changed on disk", "Anna!", {
      fileHandle: "h-c",
      fileHash: sha("Anna!"),
    }),
    doc("d", "Browser only", "Anna?"),
  ];
  const disk = {
    "h-a": "Anna.",
    "h-b": "Anna.",
    "h-c": "Anna, edited elsewhere",
  };
  const writes = [];
  const desktop = {
    async saveFile(handle, content, expected) {
      if (sha(disk[handle]) !== expected)
        throw new Error("This file changed outside Faden.");
      writes.push(handle);
      disk[handle] = content;
      return { hash: sha(content) };
    },
  };
  let state = workspace(docs);
  let reloaded = 0;
  const results = await searchProject(docs, findPattern({ query: "Anna" }));
  const plans = planReplace(results, { query: "Anna", replacement: "Mira" });
  const report = await replaceAcrossProject(plans, "Test", {
    read: () => state,
    update: (change) => (state = change(state)),
    reload: () => reloaded++,
    desktop,
  });
  assert.deepEqual(writes, ["h-a"]);
  assert.equal(disk["h-a"], "Mira.");
  assert.equal(disk["h-c"], "Anna, edited elsewhere");
  assert.equal(report.files, 4);
  assert.equal(report.saved, 1);
  assert.deepEqual(report.unsaved, ["Unsaved"]);
  assert.deepEqual(
    report.failed.map((f) => f.title),
    ["Changed on disk"],
  );
  assert.equal(state.docs[0].fileHash, sha("Mira."));
  assert.equal(state.docs[2].fileHash, sha("Anna!"));
  assert.ok(state.docs.every((d) => d.markdown.startsWith("Mira")));
  assert.equal(reloaded, 1);
});

test("searching a large project stays in short slices and can be cancelled", async () => {
  const chapter =
    `${"Anna walked through the [town](town.md) in the rain. ".repeat(40)}\n\n`.repeat(
      25,
    );
  const docs = Array.from({ length: 300 }, (_, i) =>
    doc(String(i), `Chapter ${i}`, chapter),
  );
  const pattern = findPattern({ query: "anna", wholeWord: true });
  let yields = 0;
  const timer = setInterval(() => yields++, 0);
  const started = performance.now();
  const results = await searchProject(docs, pattern);
  clearInterval(timer);
  assert.equal(results.length, 300);
  assert.equal(results[0].matches.length, 1000);
  assert.ok(yields > 0, "the search gave the event loop a turn");
  // A loose bound: this also runs on busy machines.
  assert.ok(performance.now() - started < 60_000);
  const abort = new AbortController();
  const pending = searchProject(docs, pattern, abort.signal);
  abort.abort();
  assert.equal(await pending, null);
});

// What the visual editor searches: the text of each block, as it reads.
const visualCount = (blocks, options) =>
  blocks.reduce(
    (n, text) => n + matchText(text, findPattern(options)).length,
    0,
  );

test("project search finds what the open-document search finds", () => {
  const cases = [
    // Markdown, the blocks the visual editor shows, the query.
    [
      "They opened the **red** door.",
      ["They opened the red door."],
      "the red door",
    ],
    ["Then 5 \\* 3 and snake\\_case.", ["Then 5 * 3 and snake_case."], "5 * 3"],
    [
      "Then 5 \\* 3 and snake\\_case.",
      ["Then 5 * 3 and snake_case."],
      "snake_case",
    ],
    [
      "Fish &amp; chips &mdash; again.",
      ["Fish & chips — again."],
      "Fish & chips —",
    ],
    [
      "The red\ndoor, the red\n  door.",
      ["The red door, the red door."],
      "red door",
    ],
    ["> The red\n> door.", ["The red door."], "red door"],
    ["- The red\n  door\n- red door", ["The red door", "red door"], "red door"],
    ["# The *red* door #", ["The red door"], "red door"],
    [
      "A [red door](door.md) and `red door`.",
      ["A red door and red door."],
      "red door",
    ],
    [
      "| red door | x |\n|---|---|\n| a | red door |",
      ["red door", "x", "a", "red door"],
      "red door",
    ],
    [
      "Hard red  \ndoor, and red\\\ndoor.",
      ["Hard red\ufffcdoor, and red\ufffcdoor."],
      "red door",
    ],
    ["~~red~~ door, 2 * 3 * 4", ["red door, 2 * 3 * 4"], "2 * 3"],
    ["```\nred door\n```\n\nred\ndoor", ["red door", "red door"], "red door"],
  ];
  for (const [markdown, visual, query] of cases) {
    const options = { query };
    assert.equal(
      findInMarkdown(markdown, findPattern(options)).length,
      visualCount(visual, options),
      `${JSON.stringify(markdown)} for ${JSON.stringify(query)}`,
    );
    assert.deepEqual(
      readingText(markdown).map((b) => b.text),
      visual,
      JSON.stringify(markdown),
    );
  }
});

test("matches across soft breaks, escapes and entities are replaced in place", () => {
  const replace = (markdown, query, replacement) =>
    replaceAll(markdown, { query, replacement });
  assert.equal(
    replace("The red\r\ndoor opened.\r\n", "red door", "blue gate"),
    "The blue gate opened.\r\n",
  );
  assert.equal(replace("5 \\* 3 = 15", "5 * 3", "15"), "15 = 15");
  assert.equal(
    replace("Fish &amp; chips", "Fish & chips", "Tea & cake"),
    "Tea & cake",
  );
  assert.equal(
    replace("Rock &amp; roll", "Rock", "R&amp;B"),
    "R\\&amp;B &amp; roll",
  );
});

test("a match that crosses formatting is found but left unchanged", () => {
  const markdown = "They opened the **red** door. Then the red door.";
  const matches = findInMarkdown(
    markdown,
    findPattern({ query: "the red door" }),
  );
  assert.deepEqual(
    matches.map((m) => m.crosses),
    [true, false],
  );
  assert.equal(
    replaceAll(markdown, { query: "the red door", replacement: "a gate" }),
    "They opened the **red** door. Then a gate.",
  );
  // Formatting around the whole match is kept.
  assert.equal(
    replaceAll("A **red door** here.", {
      query: "red door",
      replacement: "gate",
    }),
    "A **gate** here.",
  );
});

test("replacement text at the start of a line cannot start a heading, quote or list", () => {
  const lines = "Anna\n\nAnna went home\nAnna\n\n- Anna\n\n> Anna\n\n# Anna";
  for (const replacement of [
    "# One",
    "> One",
    "- One",
    "+ One",
    "1. One",
    "2) One",
    "= One",
    "| One",
  ]) {
    const result = replaceAll(lines, { query: "Anna", replacement });
    // Read back, every block keeps its kind and reads as the replacement.
    const blocks = readingText(result).map((b) => b.text);
    assert.deepEqual(
      blocks,
      [
        replacement,
        `${replacement} went home ${replacement}`,
        replacement,
        replacement,
        replacement,
      ],
      `${replacement}: ${JSON.stringify(result)}`,
    );
    assert.ok(
      !/^#{1,6} One|^> One|^[-+] One|^\d[.)] One/m.test(result),
      result,
    );
  }
  // In the middle of a line nothing changes.
  assert.equal(escapeMarkdownText("# 1. - x"), "# 1. - x");
  assert.equal(escapeMarkdownText("# 1. - x", true), "\\# 1. - x");
  assert.equal(escapeMarkdownText("12. x", true), "12\\. x");
});

test("the source view searches the Markdown as shown", () => {
  const markdown = "the **red** door [[Anna]] [Anna](Anna.md)";
  assert.equal(
    findInSource(markdown, findPattern({ query: "red door" })).length,
    0,
  );
  assert.equal(
    findInSource(markdown, findPattern({ query: "**red**" })).length,
    1,
  );
  assert.equal(
    findInSource(markdown, findPattern({ query: "Anna" })).length,
    1,
  );
});
