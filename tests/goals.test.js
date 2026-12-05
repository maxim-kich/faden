import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const {
  BULK_LIMIT,
  SESSION_ID,
  addWords,
  dayKey,
  readingMinutes,
  recentDays,
  restoredGoals,
  sanitizeGoals,
  sessionWords,
  setDailyGoal,
  setTarget,
  skipCounting,
  streak,
  targetProgress,
  docTarget,
  removeTarget,
  todayWords,
  trackWriting,
} = await loadTs("goals.ts");
// workspace.ts reads the desktop bridge from `window` when it loads.
globalThis.window ??= {};
const { validateWorkspace, initialWorkspace } = await loadTs("workspace.ts");

const at = (day, time = "12:00") => new Date(`${day}T${time}:00`);
const words = (n, word = "word") => Array(n).fill(word).join(" ");
function workspace(docs, extra = {}) {
  return {
    ...initialWorkspace(false),
    docs: docs.map((d, i) => ({
      id: `d${i}`,
      title: `Doc ${i}`,
      folder: "",
      markdown: "",
      updated: new Date().toISOString(),
      comments: [],
      proposals: [],
      translations: {},
      chat: [],
      ...d,
    })),
    activeId: "d0",
    ...extra,
  };
}
/** The workspace with document `i`'s text replaced, as an edit would. */
function edit(w, markdown, i = 0) {
  return {
    ...w,
    docs: w.docs.map((d, j) => (j === i ? { ...d, markdown } : d)),
  };
}
/** Applies edits one after another through trackWriting. */
function type(w, texts, now = at("2026-11-22"), i = 0) {
  for (const text of texts) w = trackWriting(w, edit(w, text, i), now);
  return w;
}

test("typing in the open document counts as net words added", () => {
  let w = workspace([{ markdown: "" }]);
  w = type(w, ["One", "One two", "One two three", "One two three four"]);
  assert.equal(todayWords(w.goals, at("2026-11-22")), 4);
  assert.equal(sessionWords(w.goals), 4);
  // Deleting words takes them off the day: the count is net.
  w = type(w, ["One two"]);
  assert.equal(todayWords(w.goals, at("2026-11-22")), 2);
});

test("a paste, a big cut or an import doesn't count", () => {
  let w = workspace([{ markdown: "Start" }]);
  // A paste of more than BULK_LIMIT words at once moves text, not writes it.
  w = type(w, [`Start ${words(BULK_LIMIT + 1)}`]);
  assert.equal(todayWords(w.goals, at("2026-11-22")), 0);
  // Typing after it counts from there.
  w = type(w, [`Start ${words(BULK_LIMIT + 1)} more`]);
  assert.equal(todayWords(w.goals, at("2026-11-22")), 1);
  // Cutting the long passage away doesn't count against the day either.
  w = type(w, ["Start more"]);
  assert.equal(todayWords(w.goals, at("2026-11-22")), 1);
  // Exactly BULK_LIMIT words at once still counts (a fast edit, a short paste).
  w = type(w, [`Start more ${words(BULK_LIMIT)}`]);
  assert.equal(todayWords(w.goals, at("2026-11-22")), 1 + BULK_LIMIT);

  // An imported document comes with its words; they aren't written today.
  const imported = {
    ...w,
    docs: [...w.docs, { ...w.docs[0], id: "new", markdown: words(5000) }],
  };
  w = trackWriting(w, imported, at("2026-11-22"));
  assert.equal(todayWords(w.goals, at("2026-11-22")), 1 + BULK_LIMIT);
  // Nor does removing a document take words away.
  w = trackWriting(
    w,
    { ...w, docs: w.docs.filter((d) => d.id !== "new") },
    at("2026-11-22"),
  );
  assert.equal(todayWords(w.goals, at("2026-11-22")), 1 + BULK_LIMIT);
});

test("only edits to the open document count", () => {
  let w = workspace([{ markdown: "Open" }, { markdown: "Other" }]);
  // Another document changes (a link rewritten after a rename, say).
  w = type(w, ["Other words changed here"], at("2026-11-22"), 1);
  assert.equal(todayWords(w.goals, at("2026-11-22")), 0);
  w = type(w, ["Open and typed"]);
  assert.equal(todayWords(w.goals, at("2026-11-22")), 2);
});

test("restoring a version or a backup isn't counted", () => {
  let w = workspace([{ markdown: "A short draft" }]);
  w = type(w, ["A short draft grows"]);
  // A version restore, however small the change.
  skipCounting("An older draft of it, restored");
  w = type(w, ["An older draft of it, restored"]);
  assert.equal(todayWords(w.goals, at("2026-11-22")), 1);
  // A backup restore: documents with the same ids but other text.
  const backup = edit(w, "A backup that differs by a few words");
  delete backup.goals;
  const next = restoredGoals(backup, w);
  w = trackWriting(w, next, at("2026-11-22"));
  assert.equal(todayWords(w.goals, at("2026-11-22")), 1);
  // Editing after the restore counts again.
  w = type(w, ["A backup that differs by a few words, then more"]);
  assert.equal(todayWords(w.goals, at("2026-11-22")), 3);
});

test("a restore keeps the days written on either side and its own goals", () => {
  const mine = {
    daily: 300,
    days: {
      "2026-11-20": { words: 400, goal: 300 },
      "2026-11-22": { words: 120, goal: 300 },
    },
    session: { id: SESSION_ID, words: 120 },
  };
  const theirs = {
    daily: 500,
    targets: [{ scope: "folder", id: "Book", words: 80000 }],
    days: {
      "2026-11-19": { words: 600, goal: 500 },
      "2026-11-20": { words: 100, goal: 500 },
    },
    session: { id: "old", words: 900 },
  };
  const { goals } = restoredGoals(
    workspace([{}], { goals: theirs }),
    workspace([{}], { goals: mine }),
  );
  assert.equal(goals.daily, 500);
  assert.deepEqual(goals.targets, theirs.targets);
  assert.deepEqual(goals.days, {
    "2026-11-19": { words: 600, goal: 500 },
    "2026-11-20": { words: 400, goal: 300 },
    "2026-11-22": { words: 120, goal: 300 },
  });
  assert.equal(sessionWords(goals), 120);
  // A backup from before goals keeps the goals set now.
  const old = restoredGoals(
    workspace([{}]),
    workspace([{}], { goals: mine }),
  ).goals;
  assert.equal(old.daily, 300);
});

test("words count toward the local day they were written on", () => {
  let w = workspace([{ markdown: "" }]);
  w = type(w, ["Late", "Late night"], at("2026-11-21", "23:59"));
  w = type(w, ["Late night words"], at("2026-11-22", "00:01"));
  assert.equal(todayWords(w.goals, at("2026-11-21", "23:00")), 2);
  assert.equal(todayWords(w.goals, at("2026-11-22", "09:00")), 1);
  // The session runs across midnight.
  assert.equal(sessionWords(w.goals), 3);
  assert.equal(todayWords(w.goals, at("2026-11-23", "00:00")), 0);
  assert.equal(dayKey(at("2026-03-29", "00:30")), "2026-03-29");
});

test("a saved session from an earlier launch reads as none", () => {
  const goals = { session: { id: "earlier", words: 300 } };
  assert.equal(sessionWords(goals), 0);
  const next = addWords(goals, 5, at("2026-11-22"));
  assert.equal(sessionWords(next), 5);
});

test("the streak counts consecutive days the goal was met", () => {
  const now = at("2026-11-22");
  const met = { words: 500, goal: 500 };
  const missed = { words: 499, goal: 500 };
  // Today isn't met yet: the streak runs to yesterday and isn't broken.
  let goals = {
    daily: 500,
    days: {
      "2026-11-18": met,
      "2026-11-19": missed,
      "2026-11-20": met,
      "2026-11-21": met,
      "2026-11-22": { words: 100, goal: 500 },
    },
  };
  assert.equal(streak(goals, now), 2);
  // Meeting today adds it.
  goals = addWords(goals, 400, now);
  assert.equal(streak(goals, now), 3);
  // A day without writing breaks it.
  assert.equal(streak(goals, at("2026-11-24")), 0);
  // A day written without a goal doesn't count as met.
  assert.equal(streak({ days: { "2026-11-21": { words: 900 } } }, now), 0);
  // Across a month boundary and a daylight-saving change.
  const days = {};
  for (const d of ["2026-10-24", "2026-10-25", "2026-10-26"]) days[d] = met;
  for (let i = 27; i <= 31; i++) days[`2026-10-${i}`] = met;
  days["2026-11-01"] = met;
  assert.equal(streak({ days }, at("2026-11-01")), 9);
});

test("changing the daily goal measures today against the new one", () => {
  const now = at("2026-11-22");
  let goals = addWords({}, 300, now);
  assert.equal(streak(goals, now), 0);
  goals = setDailyGoal(goals, 250, now);
  assert.equal(streak(goals, now), 1);
  goals = setDailyGoal(goals, undefined, now);
  assert.equal(goals.daily, undefined);
  assert.equal(streak(goals, now), 0);
  // New words take the goal that applies.
  goals = addWords(setDailyGoal(goals, 1000, now), 1, now);
  assert.deepEqual(goals.days["2026-11-22"], { words: 301, goal: 1000 });
});

test("the recent history lists the last fourteen days, oldest first", () => {
  const days = recentDays(
    {
      days: {
        "2026-11-22": { words: 10, goal: 5 },
        "2026-11-01": { words: 9 },
      },
    },
    at("2026-11-22"),
  );
  assert.equal(days.length, 14);
  assert.equal(days[0].date, "2026-11-09");
  assert.deepEqual(days.at(-1), {
    date: "2026-11-22",
    words: 10,
    goal: 5,
    met: true,
  });
});

test("targets show progress and the words a day a deadline needs", () => {
  const w = workspace([
    { folder: "Book", markdown: words(300) },
    { folder: "Book/Part one", markdown: words(200) },
    { folder: "Notes", markdown: words(1000) },
  ]);
  const book = { scope: "folder", id: "Book", words: 1500 };
  const now = at("2026-11-22");
  assert.deepEqual(targetProgress(w.docs, book, now), {
    words: 500,
    remaining: 1000,
    overdue: false,
  });
  // Ten days including today.
  assert.deepEqual(
    targetProgress(w.docs, { ...book, deadline: "2026-12-01" }, now),
    { words: 500, remaining: 1000, daysLeft: 10, perDay: 100, overdue: false },
  );
  assert.equal(
    targetProgress(w.docs, { ...book, deadline: "2026-11-21" }, now).overdue,
    true,
  );
  assert.equal(
    targetProgress(w.docs, { ...book, words: 400 }, now).remaining,
    0,
  );
  // A document has one target of its own; setting it again replaces it.
  // Folder targets saved by an earlier build are kept but not shown.
  let goals = setTarget({}, book);
  goals = setTarget(goals, { scope: "doc", id: "d1", words: 250 });
  goals = setTarget(goals, { scope: "doc", id: "d1", words: 300 });
  assert.deepEqual(docTarget(goals, w.docs[1]), {
    scope: "doc",
    id: "d1",
    words: 300,
  });
  assert.equal(docTarget(goals, w.docs[0]), undefined);
  assert.deepEqual(goals.targets, [
    book,
    { scope: "doc", id: "d1", words: 300 },
  ]);
  // Removing the document's target leaves the folder's alone.
  assert.deepEqual(removeTarget(goals, { scope: "doc", id: "d1" }).targets, [
    book,
  ]);
});

test("a folder target follows its folder when it moves", () => {
  let w = workspace([{ folder: "Draft", markdown: "Words" }], {
    folders: ["Draft"],
    goals: { targets: [{ scope: "folder", id: "Draft", words: 10 }] },
  });
  w = trackWriting(w, {
    ...w,
    folders: ["Manuscript"],
    docs: w.docs.map((d) => ({ ...d, folder: "Manuscript" })),
  });
  assert.equal(w.goals.targets[0].id, "Manuscript");
  // An empty folder renamed.
  const before = {
    ...w,
    folders: ["Manuscript", "Empty"],
    goals: setTarget(w.goals, { scope: "folder", id: "Empty", words: 5 }),
  };
  w = trackWriting(before, {
    ...before,
    folders: ["Manuscript", "Still empty"],
  });
  assert.deepEqual(
    w.goals.targets.map((t) => t.id),
    ["Manuscript", "Still empty"],
  );
});

test("a book folder target follows a rename when its files are in subfolders", () => {
  const book = "The Lighthouse Keeper";
  let w = workspace(
    [
      { folder: `${book}/Chapters`, markdown: "One" },
      { folder: `${book}/Notes`, markdown: "Two" },
    ],
    {
      folders: [book, `${book}/Chapters`, `${book}/Notes`],
      goals: { targets: [{ scope: "folder", id: book, words: 80000 }] },
    },
  );
  const renamed = (path) => path.replace(book, "Lighthouse");
  w = trackWriting(w, {
    ...w,
    folders: w.folders.map(renamed),
    docs: w.docs.map((d) => ({ ...d, folder: renamed(d.folder) })),
  });
  assert.equal(w.goals.targets[0].id, "Lighthouse");
  // Moved inside another folder.
  w = trackWriting(w, {
    ...w,
    folders: ["Books", ...w.folders.map((f) => `Books/${f}`)],
    docs: w.docs.map((d) => ({ ...d, folder: `Books/${d.folder}` })),
  });
  assert.equal(w.goals.targets[0].id, "Books/Lighthouse");
  // Empty folders only: the folder and the one inside it move together.
  const empty = workspace([{}], {
    folders: ["Plans", "Plans/Later"],
    goals: { targets: [{ scope: "folder", id: "Plans", words: 10 }] },
  });
  const moved = trackWriting(empty, {
    ...empty,
    folders: ["Ideas", "Ideas/Later"],
  });
  assert.equal(moved.goals.targets[0].id, "Ideas");
});

test("reading time rounds to whole minutes", () => {
  assert.equal(readingMinutes(0), 0);
  assert.equal(readingMinutes(10), 1);
  assert.equal(readingMinutes(2300), 10);
});

test("goals are saved with the workspace, and damaged ones are dropped", () => {
  const goals = {
    daily: 500,
    targets: [
      { scope: "folder", id: "Book", words: 80000, deadline: "2027-03-01" },
    ],
    days: { "2026-11-22": { words: 12, goal: 500 } },
    session: { id: "x", words: 12 },
  };
  const w = workspace([{}], { goals });
  assert.deepEqual(validateWorkspace(structuredClone(w)).goals, goals);
  assert.deepEqual(
    sanitizeGoals({
      daily: -4,
      targets: [
        { scope: "galaxy", id: "x", words: 1 },
        { scope: "doc", id: "d", words: 1.5 },
      ],
      days: {
        yesterday: { words: 3 },
        "2026-11-22": { words: "lots" },
        "2026-11-21": { words: 4, goal: 0 },
      },
      session: { id: 3 },
    }),
    { days: { "2026-11-21": { words: 4 } } },
  );
  // Damaged goals never stop the writing from opening.
  assert.equal(
    validateWorkspace(structuredClone({ ...w, goals: "broken" })).goals,
    undefined,
  );
});
