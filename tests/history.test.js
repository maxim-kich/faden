import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";
const {
  HOUR,
  DAY,
  MINUTE,
  pruneRevisions,
  setSparedVersions,
  recordRevision,
  autosaveRevisions,
  saveNamedVersion,
  renameVersion,
  restoreVersion,
  groupVersions,
  compareText,
  changeCounts,
  migrateRevisions,
  validRevisions,
  limitHistory,
  limitRevisions,
  storedSize,
  forkHistory,
} = await loadTs("history.ts");
// workspace.ts reads the desktop bridge from `window` when it loads.
globalThis.window ??= {};
const { validateWorkspace, initialWorkspace } = await loadTs("workspace.ts");

const NOW = Date.parse("2026-11-19T12:30:00Z");
const ago = (ms) => new Date(NOW - ms).toISOString();
const v = (id, ms, extra = {}) => ({
  id,
  markdown: `text ${id}`,
  at: ago(ms),
  ...extra,
});
const ids = (list) => list.map((r) => r.id);

test("a spared version stays whole like a named one, and without any nothing changes", () => {
  const list = [
    v("month", 40 * DAY),
    v("named", 39 * DAY, { name: "Draft" }),
    v("day", 3 * DAY + HOUR),
    v("later", 3 * DAY),
    v("recent", MINUTE),
  ].map((x) => ({ ...x, captured: x.at }));
  const both = () => [
    ids(pruneRevisions(list, NOW)),
    ids(limitRevisions(list, 10)),
  ];
  const usual = [["named", "later", "recent"], ["named"]];
  assert.deepEqual(both(), usual);
  setSparedVersions(["elsewhere"]);
  assert.deepEqual(both(), usual);
  setSparedVersions(["month", "day"]);
  assert.deepEqual(both(), [
    ["month", "named", "day", "later", "recent"],
    ["month", "named", "day"],
  ]);
  // Until it is known which.
  setSparedVersions("all");
  assert.equal(both().flat().length, 2 * list.length);
  setSparedVersions([]);
  assert.deepEqual(both(), usual);
});

test("retention keeps every version from the last hour", () => {
  const recent = Array.from({ length: 120 }, (_, i) =>
    v(`r${i}`, (119 - i) * 30_000),
  );
  assert.deepEqual(ids(pruneRevisions(recent, NOW)), ids(recent));
});

test("retention keeps the newest version per hour for the last day", () => {
  // 12:30 now; 10:05, 10:20 and 10:50 share the 10:00 hour.
  const list = [
    v("10:05", 2 * HOUR + 25 * MINUTE),
    v("10:20", 2 * HOUR + 10 * MINUTE),
    v("10:50", HOUR + 40 * MINUTE),
    v("11:10", HOUR + 20 * MINUTE),
    v("11:45", 45 * MINUTE),
  ];
  assert.deepEqual(ids(pruneRevisions(list, NOW)), ["10:50", "11:10", "11:45"]);
});

test("retention keeps one version per day for 30 days, then drops unnamed ones", () => {
  const list = [
    v("old", 31 * DAY),
    v("day5-early", 5 * DAY + 2 * HOUR),
    v("day5-late", 5 * DAY + HOUR),
    v("day29", 29 * DAY),
  ];
  const kept = ids(pruneRevisions(list, NOW));
  assert.deepEqual(kept, ["day29", "day5-late"]);
});

test("named versions are kept forever and the result is sorted oldest first", () => {
  const list = [
    v("recent", MINUTE),
    v("ancient", 400 * DAY, { name: "First draft" }),
    v("old", 60 * DAY),
  ];
  const kept = pruneRevisions(list, NOW);
  assert.deepEqual(ids(kept), ["ancient", "recent"]);
  assert.equal(kept[0].name, "First draft");
});

test("retention is stable when applied again and keeps future-dated versions", () => {
  const list = Array.from({ length: 300 }, (_, i) =>
    v(`v${i}`, i * 17 * MINUTE),
  );
  list.push(v("future", -HOUR));
  const once = pruneRevisions(list, NOW);
  assert.deepEqual(pruneRevisions(once, NOW), once);
  assert.ok(ids(once).includes("future"));
  // 1h of 17-minute steps, at most 24 hours and 30 days, plus the future one.
  assert.ok(once.length <= 4 + 24 + 30 + 1, `kept ${once.length}`);
});

test("autosave records the previous text at most every 30 seconds", () => {
  const doc = { markdown: "One", updated: ago(5 * MINUTE), revisions: [] };
  const first = autosaveRevisions(doc, "Two", NOW);
  assert.equal(first.length, 1);
  assert.equal(first[0].markdown, "One");
  assert.equal(first[0].at, doc.updated);
  assert.equal(first[0].captured, new Date(NOW).toISOString());
  assert.ok(first[0].id);
  const soon = { markdown: "Two", updated: ago(0), revisions: first };
  // Taken just now: the next edits wait out the interval.
  assert.equal(autosaveRevisions(soon, "Three", NOW + 20_000), first);
  assert.equal(autosaveRevisions(soon, "Three", NOW + 31_000).length, 2);
  assert.equal(autosaveRevisions(soon, "Two", NOW + HOUR), first);
  const blank = { markdown: " \n", updated: ago(HOUR), revisions: [] };
  assert.equal(autosaveRevisions(blank, "First words", NOW), blank.revisions);
});

test("a first draft being typed is not saved letter by letter", () => {
  const draft = { markdown: "H", updated: ago(0), revisions: undefined };
  assert.equal(autosaveRevisions(draft, "He", NOW), undefined);
  // Changing existing text does record what was there.
  const typed = { markdown: "Hello world", updated: ago(0) };
  assert.equal(
    autosaveRevisions(typed, "Hello", NOW)[0].markdown,
    "Hello world",
  );
  // So does adding to a draft left alone for a while.
  const idle = { markdown: "Old draft", updated: ago(90 * DAY) };
  assert.equal(
    autosaveRevisions(idle, "Old draft, continued", NOW)[0].markdown,
    "Old draft",
  );
});
test("a draft untouched for months becomes a version that survives retention", () => {
  const old = { markdown: "Old draft", updated: ago(90 * DAY), revisions: [] };
  const saved = autosaveRevisions(old, "Rewritten", NOW);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].at, old.updated);
  // Kept by when it was taken: hourly, then daily, for 30 days.
  assert.equal(pruneRevisions(saved, NOW + 29 * DAY).length, 1);
  assert.equal(pruneRevisions(saved, NOW + 31 * DAY).length, 0);
  const linked = recordRevision([], { markdown: "x", at: ago(60 * DAY) }, NOW);
  assert.equal(linked.length, 1);
});

test("a clock moved back does not stop autosaves, or record on every edit", () => {
  const ahead = [v("future", -DAY)];
  const doc = { markdown: "Now", updated: ago(MINUTE), revisions: ahead };
  const once = autosaveRevisions(doc, "Later", NOW);
  assert.equal(once.length, 2);
  const next = { markdown: "Later", updated: ago(0), revisions: once };
  assert.equal(autosaveRevisions(next, "Later still", NOW + 400), once);
  assert.equal(autosaveRevisions(next, "Later still", NOW + 31_000).length, 3);
});
test("recording never duplicates the newest text", () => {
  const list = [v("a", 10 * MINUTE)];
  const same = recordRevision(list, { markdown: "text a", at: ago(0) }, NOW);
  assert.deepEqual(ids(same), ["a"]);
});
test("the text before an edit is kept, also when an old version that has it goes now", () => {
  // Named on day 0, the name cleared on day 1, the text still on the page.
  const day = (n) => NOW + n * DAY;
  const page = { markdown: "Draft", updated: ago(HOUR) };
  const named = saveNamedVersion(page, "First", "", NOW);
  const [{ id }] = named;
  const revisions = renameVersion(named, id, "", "", day(1));
  const doc = { ...page, revisions };
  const edit = (n) => autosaveRevisions(doc, "Rewritten", day(n));
  const shown = (list) => list.map((r) => r.markdown);
  assert.deepEqual(ids(edit(20)), [id]);
  const late = edit(32);
  assert.deepEqual(shown(late), ["Draft"]);
  assert.notEqual(late[0].id, id);
  assert.equal(late[0].at, page.updated);
  // As any version taken now, it stays for 30 days.
  assert.equal(pruneRevisions(late, day(61)).length, 1);
  // One that is spared has the text; it needs no second.
  setSparedVersions([id]);
  try {
    assert.deepEqual(ids(edit(32)), [id]);
  } finally {
    setSparedVersions([]);
  }
  // Spared no more, it goes, and the text is kept.
  assert.deepEqual(shown(edit(32)), ["Draft"]);
});

test("saving a named version snapshots the current text, or names an identical newest version", () => {
  const doc = { markdown: "Draft two", revisions: [v("a", 10 * MINUTE)] };
  const saved = saveNamedVersion(doc, "  Sent to editor ", " notes ", NOW);
  assert.equal(saved.length, 2);
  assert.deepEqual(
    { ...saved[1], id: "x" },
    {
      id: "x",
      markdown: "Draft two",
      at: new Date(NOW).toISOString(),
      captured: new Date(NOW).toISOString(),
      name: "Sent to editor",
      description: "notes",
    },
  );
  const again = saveNamedVersion(
    { markdown: "text a", revisions: [v("a", 10 * MINUTE)] },
    "Named",
    "",
    NOW,
  );
  assert.deepEqual(ids(again), ["a"]);
  assert.equal(again[0].name, "Named");
  assert.equal("description" in again[0], false);
  // A second name for the same text is its own version, not lost.
  const twice = saveNamedVersion(
    { markdown: "text a", revisions: again },
    "Also named",
    "",
    NOW + 1000,
  );
  assert.deepEqual(
    twice.map((r) => r.name),
    ["Named", "Also named"],
  );
});
test("renaming changes or removes a name; an unnamed old version then follows retention", () => {
  const list = [v("a", 60 * DAY, { name: "Old", description: "kept" })];
  const renamed = renameVersion(list, "a", "Renamed", "", NOW);
  assert.equal(renamed[0].name, "Renamed");
  assert.equal("description" in renamed[0], false);
  assert.deepEqual(renameVersion(list, "a", "  ", "", NOW), []);
  const recent = [v("b", MINUTE, { name: "B", description: "d" })];
  assert.deepEqual(renameVersion(recent, "b", "", "", NOW), [v("b", MINUTE)]);
});

test("restoring saves the current text as a named version first", () => {
  const doc = { markdown: "Current", revisions: [v("a", HOUR * 3)] };
  const result = restoreVersion(doc, "text a", "“Draft”", NOW);
  assert.equal(result.markdown, "text a");
  assert.equal(result.updated, new Date(NOW).toISOString());
  assert.equal(result.savedAs, "Before restore");
  const checkpoint = result.revisions.at(-1);
  assert.equal(checkpoint.markdown, "Current");
  assert.equal(checkpoint.name, "Before restore");
  assert.match(checkpoint.description, /Draft/);
  // Undoing the restore is restoring that checkpoint.
  const undone = restoreVersion(result, checkpoint.markdown, "x", NOW + 1000);
  assert.equal(undone.markdown, "Current");
  // Restoring identical text adds nothing.
  assert.deepEqual(
    restoreVersion(doc, "Current", "x", NOW).revisions,
    doc.revisions,
  );
  // Text a named version already holds needs no second checkpoint.
  const named = {
    markdown: "text n",
    revisions: [v("n", HOUR, { name: "First draft" })],
  };
  const swap = restoreVersion(named, "Other", "x", NOW);
  assert.equal(swap.savedAs, "First draft");
  assert.deepEqual(swap.revisions, named.revisions);
});
test("versions group newest first with runs of automatic versions together", () => {
  const items = groupVersions([
    v("a1", 50 * MINUTE),
    v("n1", 40 * MINUTE, { name: "One" }),
    v("a2", 30 * MINUTE),
    v("a3", 20 * MINUTE),
    v("n2", 10 * MINUTE, { name: "Two" }),
  ]);
  assert.deepEqual(
    items.map((i) =>
      i.kind === "named" ? i.revision.id : ids(i.revisions).join(","),
    ),
    ["n2", "a3,a2", "n1", "a1"],
  );
});

test("changes compare words and count additions and removals", () => {
  const { parts, detail } = compareText("The quick fox", "The slow brown fox");
  assert.equal(detail, "words");
  const text = (keep) =>
    parts
      .filter(keep)
      .map((p) => p.value)
      .join("");
  assert.equal(
    text((p) => !p.removed),
    "The slow brown fox",
  );
  assert.equal(
    text((p) => !p.added),
    "The quick fox",
  );
  assert.deepEqual(changeCounts(parts), { added: 2, removed: 1 });
});

test("comparing very different long texts stays fast and falls back to coarser detail", () => {
  const lines = (seed) =>
    Array.from(
      { length: 2000 },
      (_, i) => `${seed} line ${(i * 7919) % 2003} ${seed}`,
    ).join("\n");
  const started = Date.now();
  const { parts, detail } = compareText(lines("alpha"), lines("omega"), 150);
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
  assert.notEqual(detail, "words");
  assert.equal(
    parts
      .filter((p) => !p.added)
      .map((p) => p.value)
      .join(""),
    lines("alpha"),
  );
});

test("each document's automatic versions stay within its safety cap; named ones are kept", () => {
  const big = (id, ms, extra) => ({
    ...v(id, ms, extra),
    markdown: id.repeat(1000),
  });
  const workspace = {
    version: 1,
    docs: [
      {
        markdown: "live",
        // The writing itself no longer counts: it is saved separately.
        content: { type: "doc", text: "x".repeat(30_000) },
        revisions: [
          big("a", 3 * HOUR),
          big("n", 2 * HOUR, { name: "N" }),
          big("b", HOUR),
        ],
      },
      { markdown: "other", revisions: [big("c", HOUR), big("d", MINUTE)] },
      { markdown: "none" },
    ],
  };
  assert.equal(limitHistory(workspace, 1e9), workspace);
  const target = storedSize(workspace.docs[1].revisions) + 40;
  const limited = limitHistory(workspace, target);
  assert.deepEqual(ids(limited.docs[0].revisions), ["n", "b"]);
  // A document within the cap is left exactly as it was.
  assert.equal(limited.docs[1], workspace.docs[1]);
  assert.equal(limited.docs[2], workspace.docs[2]);
  assert.ok(storedSize(limited.docs[0].revisions) <= target);
  // Only named versions left: they stay even over the cap.
  const tight = limitHistory(workspace, 10);
  assert.deepEqual(
    tight.docs.flatMap((d) => ids(d.revisions || [])),
    ["n"],
  );
  assert.equal(
    limitRevisions(workspace.docs[1].revisions),
    workspace.docs[1].revisions,
  );
  assert.equal(storedSize("é\n"), 6);
});
test("old versions validate and migrate; ids stay unique", () => {
  assert.ok(validRevisions([{ markdown: "a", at: ago(0) }]));
  assert.ok(!validRevisions([{ markdown: "a", at: "not a date" }]));
  assert.ok(!validRevisions([{ markdown: "a", at: ago(0), name: 3 }]));
  const migrated = migrateRevisions([
    { markdown: "b", at: ago(MINUTE) },
    { id: "same", markdown: "a", at: ago(2 * MINUTE) },
    { id: "same", markdown: "c", at: ago(0) },
  ]);
  assert.deepEqual(
    migrated.map((r) => r.markdown),
    ["a", "b", "c"],
  );
  assert.equal(migrated[0].id, "same");
  assert.equal(new Set(ids(migrated)).size, 3);
  // "original" names the file's original text, never a stored version.
  const [reserved] = migrateRevisions([
    { id: "original", markdown: "a", at: ago(0) },
  ]);
  assert.notEqual(reserved.id, "original");
});

test("a workspace from before named versions loads, and backups round-trip", () => {
  const workspace = initialWorkspace(false);
  workspace.docs[0].markdown = "Now";
  workspace.docs[0].revisions = [
    { markdown: "Then", at: ago(2 * MINUTE) },
    { markdown: "Before", at: ago(5 * MINUTE) },
  ];
  const loaded = validateWorkspace(structuredClone(workspace));
  const revisions = loaded.docs[0].revisions;
  assert.deepEqual(
    revisions.map((r) => r.markdown),
    ["Before", "Then"],
  );
  assert.ok(revisions.every((r) => typeof r.id === "string" && r.id));
  loaded.docs[0].revisions = saveNamedVersion(loaded.docs[0], "Kept", "Why");
  const backup = JSON.parse(JSON.stringify(loaded));
  assert.deepEqual(validateWorkspace(structuredClone(backup)), backup);
  assert.throws(() =>
    validateWorkspace({
      ...structuredClone(backup),
      docs: [{ ...backup.docs[0], revisions: [{ markdown: 1, at: ago(0) }] }],
    }),
  );
});

test("a fork keeps the history up to the version it was forked from", () => {
  const list = [
    v("a", 50 * MINUTE),
    v("named", 40 * MINUTE, { name: "First draft" }),
    v("b", 30 * MINUTE),
    v("c", 20 * MINUTE),
  ];
  const fromAuto = forkHistory(list, list[2]);
  assert.deepEqual(
    fromAuto.map((r) => r.markdown),
    ["text a", "text named"],
  );
  assert.equal(fromAuto[1].name, "First draft");
  // Copies get ids of their own; the original file's history is untouched.
  assert.ok(fromAuto.every((r) => !ids(list).includes(r.id)));
  assert.deepEqual(
    forkHistory(list, list[1]).map((r) => r.markdown),
    ["text a", "text named"],
  );
  assert.deepEqual(forkHistory(list, { id: "original" }), []);
  assert.deepEqual(forkHistory(undefined, list[0]), []);
});
