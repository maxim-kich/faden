// "Keep automatic versions for…" and "Remove automatic versions older
// than…": what each removes, what always stays, and that the setting and
// the result are the same in the browser's store and the desktop app's.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadTs } from "./load-ts.js";
import { HistoryFiles } from "../desktop/history.js";
// workspace.ts reads the desktop bridge from `window` when it loads.
globalThis.window ??= {};
const {
  HOUR,
  DAY,
  MINUTE,
  RETENTION_DAYS,
  pruneRevisions,
  recordRevision,
  autosaveRevisions,
  removeOlderVersions,
  cleanUpHistory,
  historySize,
  limitRevisions,
  setVersionRetention,
  versionRetention,
  validKeepDays,
  storedSize,
} = await loadTs("history.ts");
const { createStorage, referencedRefs } = await loadTs("historyStorage.ts");
const { desktopBackend } = await loadTs("storage/before.ts");
const { validateWorkspace, initialWorkspace, makeDoc, readBackup } =
  await loadTs("workspace.ts");

const NOW = Date.parse("2026-11-19T12:30:00Z");
const ago = (ms) => new Date(NOW - ms).toISOString();
/** A version taken `ms` ago. */
const v = (id, ms, extra = {}) => ({
  id,
  markdown: `text ${id}`,
  at: ago(ms),
  ...extra,
});
const ids = (list) => list.map((r) => r.id);

test.afterEach(() => setVersionRetention(undefined));

test("by default automatic versions are kept 30 days, as before", () => {
  assert.equal(RETENTION_DAYS, 30);
  assert.equal(versionRetention(), 30);
  const list = [
    v("old", 30 * DAY),
    v("edge", 30 * DAY - MINUTE),
    v("named", 400 * DAY, { name: "First draft" }),
  ];
  assert.deepEqual(ids(pruneRevisions(list, NOW)), ["named", "edge"]);
  // Unknown periods (a damaged or hand-edited workspace) mean the default.
  for (const value of [0, 12, -7, "7", null, Infinity]) {
    setVersionRetention(value);
    assert.equal(versionRetention(), 30, String(value));
  }
  assert.deepEqual([7, 30, 90, 365, 14].map(validKeepDays), [
    7,
    30,
    90,
    365,
    null,
  ]);
});

test("automatic pruning follows the chosen period, to the minute", () => {
  const list = [
    v("8d", 8 * DAY),
    v("7d", 7 * DAY),
    v("just-under-7d", 7 * DAY - MINUTE),
    v("60d", 60 * DAY),
    v("named", 200 * DAY, { name: "Sent" }),
    v("now", 0),
  ];
  setVersionRetention(7);
  assert.deepEqual(ids(pruneRevisions(list, NOW)), [
    "named",
    "just-under-7d",
    "now",
  ]);
  // Kept longer, still one a day: "7d" and "just-under-7d" share a day.
  setVersionRetention(90);
  assert.deepEqual(ids(pruneRevisions(list, NOW)), [
    "named",
    "60d",
    "8d",
    "just-under-7d",
    "now",
  ]);
  // Recording and autosaving prune with the same period.
  setVersionRetention(7);
  const recorded = recordRevision(list, { markdown: "new", at: ago(0) }, NOW);
  assert.ok(!ids(recorded).includes("8d"));
  assert.ok(ids(recorded).includes("named"));
  const doc = {
    markdown: "Before",
    updated: ago(HOUR),
    revisions: [v("8d", 8 * DAY), v("6d", 6 * DAY)],
  };
  assert.deepEqual(
    autosaveRevisions(doc, "After", NOW).map((r) => r.markdown),
    ["text 6d", "Before"],
  );
  // An explicit period wins over the setting.
  setVersionRetention(7);
  assert.ok(ids(pruneRevisions(list, NOW, 365)).includes("60d"));
});

test("removing older versions keeps named versions and each file's newest", () => {
  const list = [
    v("a", 40 * DAY),
    v("named", 30 * DAY, { name: "Kept" }),
    v("b", 10 * DAY),
    v("c", 8 * DAY),
  ];
  // Everything automatic is older than a day, yet the newest stays.
  assert.deepEqual(ids(removeOlderVersions(list, 1, NOW)), ["named", "c"]);
  // Only automatic versions: the newest survives whatever the age.
  const old = [v("x", 300 * DAY), v("y", 200 * DAY)];
  assert.deepEqual(ids(removeOlderVersions(old, 1, NOW)), ["y"]);
  assert.deepEqual(removeOlderVersions([v("only", 99 * DAY)], 1, NOW), [
    v("only", 99 * DAY),
  ]);
  // Nothing to remove: the very same list.
  assert.equal(removeOlderVersions(list, 90, NOW), list);
  assert.deepEqual(removeOlderVersions([], 7, NOW), []);
});

test("the age rule's boundaries: exactly that old goes, a moment younger stays", () => {
  const list = [
    v("exactly", 7 * DAY),
    v("younger", 7 * DAY - 1),
    v("future", -HOUR),
    v("newest", -2 * HOUR),
  ];
  assert.deepEqual(ids(removeOlderVersions(list, 7, NOW)), [
    "younger",
    "future",
    "newest",
  ]);
  // Age counts from when the version was taken, not when its text was
  // last edited.
  const untouched = v("untouched", 100 * DAY, { captured: ago(2 * DAY) });
  assert.deepEqual(ids(removeOlderVersions([untouched, v("n", 0)], 7, NOW)), [
    "untouched",
    "n",
  ]);
  assert.deepEqual(ids(removeOlderVersions([untouched, v("n", 0)], 1, NOW)), [
    "n",
  ]);
});

test("a cleanup says what it frees, for one file or all, without changing its input", () => {
  const w = {
    docs: [
      {
        id: "a",
        revisions: [v("a1", 20 * DAY), v("a2", 2 * DAY), v("a3", 0)],
      },
      {
        id: "b",
        revisions: [
          v("b1", 20 * DAY, { name: "Named" }),
          v("b2", 9 * DAY),
          v("b3", HOUR),
        ],
      },
      { id: "c" },
    ],
  };
  const before = structuredClone(w);
  const one = cleanUpHistory(w, 7, "a", NOW);
  assert.equal(one.removed, 1);
  assert.equal(
    one.freed,
    historySize(w.docs[0].revisions) -
      historySize(one.workspace.docs[0].revisions),
  );
  assert.deepEqual(ids(one.workspace.docs[0].revisions), ["a2", "a3"]);
  // Other files stay exactly as they were.
  assert.equal(one.workspace.docs[1], w.docs[1]);
  assert.equal(one.workspace.docs[2], w.docs[2]);
  const all = cleanUpHistory(w, 7, undefined, NOW);
  assert.equal(all.removed, 2);
  assert.deepEqual(ids(all.workspace.docs[1].revisions), ["b1", "b3"]);
  assert.deepEqual(w, before);
  const none = cleanUpHistory(w, 30, undefined, NOW);
  assert.deepEqual([none.removed, none.freed], [0, 0]);
  assert.equal(none.workspace, w);
  // Sizes are what the saved list takes, give or take its brackets.
  assert.equal(
    historySize(w.docs[0].revisions),
    storedSize(w.docs[0].revisions) - 1,
  );
});

test("the 40 MB cap still drops the oldest automatic versions when kept a year", () => {
  setVersionRetention(365);
  const big = (id, ms, extra) => ({
    ...v(id, ms, extra),
    markdown: id.padEnd(1000, "x"),
  });
  const list = [
    big("d300", 300 * DAY),
    big("named", 200 * DAY, { name: "N" }),
    big("d100", 100 * DAY),
    big("d1", DAY + HOUR),
    big("now", 0),
  ];
  assert.equal(pruneRevisions(list, NOW).length, 5);
  // Over the cap by less than one version: only the oldest goes.
  const target = historySize(list) - 500;
  assert.deepEqual(ids(limitRevisions(list, target)), [
    "named",
    "d100",
    "d1",
    "now",
  ]);
  assert.deepEqual(ids(limitRevisions(list, 10)), ["named"]);
});

/** A workspace with a 90-day setting and history from long ago. */
function saved() {
  const w = initialWorkspace(false);
  const a = {
    ...w.docs[0],
    id: "a",
    title: "Novel",
    markdown: "Now",
    revisions: [
      v("a1", 80 * DAY),
      v("a2", 40 * DAY, { name: "Draft 1" }),
      v("a3", 10 * DAY),
      v("a4", HOUR),
    ],
  };
  const b = {
    ...makeDoc("Notes"),
    id: "b",
    markdown: "Notes",
    revisions: [v("b1", 60 * DAY), v("b2", 50 * DAY)],
  };
  return {
    ...w,
    docs: [a, b],
    activeId: "a",
    settings: { ...w.settings, keepVersionsDays: 90 },
  };
}

test("a backup and its restore keep the setting; a damaged one falls back", () => {
  const backup = JSON.parse(JSON.stringify(saved()));
  const { workspace } = readBackup(backup);
  assert.equal(workspace.settings.keepVersionsDays, 90);
  assert.deepEqual(ids(workspace.docs[0].revisions), ["a1", "a2", "a3", "a4"]);
  const damaged = JSON.parse(JSON.stringify(saved()));
  damaged.settings.keepVersionsDays = 3;
  const restored = readBackup(damaged).workspace;
  assert.equal("keepVersionsDays" in restored.settings, false);
  // A workspace without it gets none added: the usual 30 days apply.
  const plain = readBackup(JSON.parse(JSON.stringify(initialWorkspace(false))));
  assert.equal("keepVersionsDays" in plain.workspace.settings, false);
});

/** The browser's store, in memory: all or nothing, like IndexedDB. */
function browserLike() {
  const state = { workspace: null, history: new Map() };
  const clone = (x) => (x == null ? x : structuredClone(x));
  return {
    state,
    backend: {
      read: async () => ({
        workspace: clone(state.workspace),
        history: new Map(
          referencedRefs(state.workspace).map((ref) => [
            ref,
            clone(state.history.get(ref)),
          ]),
        ),
      }),
      commit: async ({ workspace, put, remove, keep }) => {
        for (const [ref, record] of keep)
          if (!state.history.has(ref)) state.history.set(ref, record());
        for (const [ref, record] of put) state.history.set(ref, clone(record));
        const replaced = referencedRefs(state.workspace);
        state.workspace = clone(workspace);
        const named = new Set(referencedRefs(state.workspace));
        for (const ref of [...remove, ...replaced])
          if (!named.has(ref)) state.history.delete(ref);
      },
    },
  };
}
/** The desktop app's store: real files, through a JSON bridge like IPC. */
async function desktopLike(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "faden-clean-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const files = new HistoryFiles(directory);
  const ipc = (x) => JSON.parse(JSON.stringify(x));
  return {
    directory,
    backend: desktopBackend(
      {
        // No automatic backups here.
        newerBackups: async () => [],
        readSaved: async () => ipc(await files.read()),
        commitWorkspace: (commit) => files.commit(ipc(commit)),
      },
      validateWorkspace,
    ),
  };
}

test("desktop and browser stores keep the same versions and setting through a cleanup", async (t) => {
  const browser = browserLike();
  const desktop = await desktopLike(t);
  const results = [];
  for (const backend of [browser.backend, desktop.backend]) {
    const storage = createStorage(backend, validateWorkspace);
    const w = saved();
    await storage.save(w);
    // The setting shortens to 30 days: older automatic versions go.
    const shorter = cleanUpHistory(
      { ...w, settings: { ...w.settings, keepVersionsDays: 30 } },
      30,
      undefined,
      NOW,
    );
    assert.equal(shorter.removed, 2);
    await storage.save(shorter.workspace);
    // Then one file loses versions older than a day.
    const one = cleanUpHistory(shorter.workspace, 1, "a", NOW);
    assert.equal(one.removed, 1);
    await storage.save(one.workspace);
    const loaded = await createStorage(backend, validateWorkspace).load();
    results.push({
      keep: loaded.settings.keepVersionsDays,
      docs: loaded.docs.map((d) => [d.id, ids(d.revisions || [])]),
    });
  }
  assert.deepEqual(results[0], {
    keep: 30,
    docs: [
      ["a", ["a2", "a4"]],
      // Only automatic versions, all old: the newest stays.
      ["b", ["b2"]],
    ],
  });
  assert.deepEqual(results[1], results[0]);
  // Removed versions are gone from disk and from the browser's store, not
  // just hidden: one record per file is left.
  assert.equal(browser.state.history.size, 2);
  const left = await fs.readdir(path.join(desktop.directory, "history"));
  assert.equal(left.filter((f) => f.endsWith(".json")).length, 2);
  const onDisk = await Promise.all(
    left.map(async (f) =>
      JSON.parse(
        await fs.readFile(path.join(desktop.directory, "history", f), "utf8"),
      ),
    ),
  );
  assert.ok(
    !JSON.stringify(onDisk).includes("text a1") &&
      !JSON.stringify(onDisk).includes("text a3"),
  );
});
