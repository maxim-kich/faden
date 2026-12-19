import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";
// workspace.ts reads the desktop bridge from `window` when it loads.
globalThis.window ??= {};
const { createStorage, referencedRefs } = await loadTs("historyStorage.ts");
const { validateWorkspace, initialWorkspace, makeDoc, readBackup } =
  await loadTs("workspace.ts");
const { saveNamedVersion, renameVersion, limitHistory } =
  await loadTs("history.ts");

// An hour ago: versions older than the kept period (30 days) are dropped,
// so a fixed date would expire.
const NOW = Date.now() - 60 * 60_000;
const at = (minutes) => new Date(NOW + minutes * 60_000).toISOString();

/**
 * An in-memory backend that behaves like the browser's: a read sees one
 * moment; a commit is all or nothing, writes back a kept record another tab
 * removed, and removes whatever the replaced workspace named that the new
 * one doesn't. `fail` can refuse a commit.
 */
function memory() {
  const state = {
    workspace: null,
    history: new Map(),
    commits: [],
    reads: 0,
    fail: null,
  };
  const clone = (v) => (v == null ? v : structuredClone(v));
  const backend = {
    read: async () => {
      state.reads++;
      return {
        workspace: clone(state.workspace),
        history: new Map(
          referencedRefs(state.workspace).map((ref) => [
            ref,
            clone(state.history.get(ref)),
          ]),
        ),
      };
    },
    commit: async (commit) => {
      state.commits.push(commit);
      if (state.fail?.(commit)) throw new Error("Disk full");
      for (const [ref, record] of commit.keep)
        if (!state.history.has(ref)) state.history.set(ref, clone(record()));
      for (const [ref, record] of commit.put)
        state.history.set(ref, clone(record));
      const replaced = referencedRefs(state.workspace);
      state.workspace = clone(commit.workspace);
      const named = new Set(referencedRefs(state.workspace));
      for (const ref of [...commit.remove, ...replaced])
        if (!named.has(ref)) state.history.delete(ref);
    },
  };
  return { state, backend };
}
const storageOn = (backend) => createStorage(backend, validateWorkspace);
const refs = (state) => state.workspace.docs.map((d) => d.historyRef ?? null);
const last = (state) => state.commits.at(-1);
const changes = (commit) => ({
  put: commit.put.map(([, r]) => r.docId),
  remove: commit.remove.length,
});

/** A workspace saved before history moved out: versions inline. */
function inlineWorkspace() {
  const w = initialWorkspace(false);
  const a = { ...w.docs[0], id: "a", title: "A", markdown: "A now" };
  const b = { ...makeDoc("B"), id: "b", markdown: "B now" };
  const c = { ...makeDoc("C"), id: "c", markdown: "C now", revisions: [] };
  a.revisions = [
    // Versions from before named versions had no ids.
    { markdown: "A then", at: at(-5) },
    { id: "a2", markdown: "A kept", at: at(-2), name: "Kept" },
  ];
  b.revisions = [{ id: "b1", markdown: "B then", at: at(-3) }];
  return { ...w, docs: [a, b, c], activeId: "a" };
}
const markdowns = (w) => w.docs.map((d) => d.revisions?.map((r) => r.markdown));

test("an inline-history workspace moves its versions out in one commit", async () => {
  const { state, backend } = memory();
  state.workspace = inlineWorkspace();
  const loaded = await storageOn(backend).load();
  assert.deepEqual(markdowns(loaded), [
    ["A then", "A kept"],
    ["B then"],
    undefined,
  ]);
  assert.ok(loaded.docs[0].revisions.every((r) => r.id));
  assert.ok(loaded.docs.every((d) => !("historyRef" in d)));
  assert.equal(state.commits.length, 1);
  assert.deepEqual(changes(last(state)), { put: ["a", "b"], remove: 0 });
  // The saved workspace names each record and carries no versions.
  assert.ok(state.workspace.docs.every((d) => !("revisions" in d)));
  const [refA, refB, refC] = refs(state);
  assert.equal(refC, null);
  assert.deepEqual(state.history.get(refA), {
    version: 1,
    docId: "a",
    revisions: loaded.docs[0].revisions,
  });
  assert.equal(state.history.get(refB).docId, "b");
  // Loading again reads it back and writes nothing.
  const again = await storageOn(backend).load();
  assert.deepEqual(again, loaded);
  assert.equal(state.commits.length, 1);
});

test("a migration that fails leaves the inline workspace as it was, and still opens", async () => {
  const { state, backend } = memory();
  state.workspace = inlineWorkspace();
  const original = structuredClone(state.workspace);
  state.fail = () => true;
  const storage = storageOn(backend);
  const opened = await storage.load();
  assert.deepEqual(markdowns(opened), [
    ["A then", "A kept"],
    ["B then"],
    undefined,
  ]);
  // As JSON: what is stored, not the read each document in memory has.
  assert.deepEqual(
    JSON.parse(JSON.stringify(state.workspace)),
    JSON.parse(JSON.stringify(original)),
  );
  assert.equal(state.history.size, 0);
  // The app's next save retries, and reports a failure.
  await assert.rejects(storage.save(opened), /Disk full/);
  state.fail = null;
  await storage.save(opened);
  assert.equal(state.history.size, 2);
  const loaded = await storageOn(backend).load();
  assert.deepEqual(markdowns(loaded), [
    ["A then", "A kept"],
    ["B then"],
    undefined,
  ]);
});

test("typing writes no history; a change writes a new record and removes the old one", async () => {
  const { state, backend } = memory();
  state.workspace = inlineWorkspace();
  const storage = storageOn(backend);
  let w = await storage.load();
  const [refA, refB] = refs(state);
  const [a, b, c] = w.docs;
  w = {
    ...w,
    docs: [{ ...a, markdown: "A now, edited" }, b, { ...c, markdown: "C!" }],
  };
  await storage.save(w);
  assert.deepEqual(changes(last(state)), { put: [], remove: 0 });
  assert.equal(state.workspace.docs[0].markdown, "A now, edited");
  assert.deepEqual(refs(state), [refA, refB, null]);
  // A named version on B: a new record for B, then the old one goes.
  const named = saveNamedVersion(w.docs[1], "Draft");
  w = {
    ...w,
    docs: [w.docs[0], { ...w.docs[1], revisions: named }, w.docs[2]],
  };
  await storage.save(w);
  assert.deepEqual(last(state).remove, [refB]);
  const newB = refs(state)[1];
  assert.notEqual(newB, refB);
  assert.deepEqual(state.history.get(newB).revisions, named);
  assert.ok(!state.history.has(refB));
  // Removing every version removes the record and the reference.
  w = { ...w, docs: [{ ...w.docs[0], revisions: [] }, ...w.docs.slice(1)] };
  await storage.save(w);
  assert.deepEqual(last(state).remove, [refA]);
  assert.equal(refs(state)[0], null);
  assert.deepEqual([...state.history.keys()], [newB]);
});

test("loading again (as in development) returns the first load, without reading what another tab saved since", async () => {
  const { state, backend } = memory();
  state.workspace = inlineWorkspace();
  await storageOn(backend).load();
  const storage = storageOn(backend);
  const first = await storage.load();
  // Another tab saves between the two loads.
  const other = storageOn(backend);
  const w = await other.load();
  await other.save({
    ...w,
    docs: [{ ...w.docs[0], markdown: "Other" }, ...w.docs.slice(1)],
  });
  const reads = state.reads;
  assert.equal(await storage.load(), first);
  assert.equal(state.reads, reads);
  // The first load's versions are still the ones remembered: saving it
  // writes no history again.
  const before = refs(state);
  await storage.save(first);
  assert.deepEqual(changes(last(state)), { put: [], remove: 0 });
  assert.deepEqual(refs(state), before);
});

test("renaming keeps history; deleting a file removes its record with the workspace", async () => {
  const { state, backend } = memory();
  state.workspace = inlineWorkspace();
  const storage = storageOn(backend);
  let w = await storage.load();
  const [refA, refB] = refs(state);
  w = {
    ...w,
    docs: [{ ...w.docs[0], title: "Renamed", folder: "Moved" }, w.docs[1]],
  };
  await storage.save(w);
  assert.deepEqual(changes(last(state)), { put: [], remove: 0 });
  await storage.save({ ...w, docs: [w.docs[0]] });
  assert.deepEqual(last(state).remove, [refB]);
  assert.deepEqual([...state.history.keys()], [refA]);
});

test("a failed save changes nothing, and the next save writes it all", async () => {
  const { state, backend } = memory();
  state.workspace = inlineWorkspace();
  const storage = storageOn(backend);
  let w = await storage.load();
  const before = structuredClone({ w: state.workspace, h: [...state.history] });
  const a = w.docs[0];
  const renamed = renameVersion(a.revisions, "a2", "Final");
  w = { ...w, docs: [{ ...a, revisions: renamed }, w.docs[1]] };
  state.fail = () => true;
  await assert.rejects(storage.save(w), /Disk full/);
  assert.deepEqual({ w: state.workspace, h: [...state.history] }, before);
  state.fail = null;
  await storage.save(w);
  const refA = refs(state)[0];
  assert.equal(state.history.get(refA).revisions[1].name, "Final");
  assert.equal(state.history.size, 2);
  assert.ok(!state.workspace.docs.some((d) => d.id === "c"));
});

test("restoring a backup that fails to save keeps the previous versions", async () => {
  const { state, backend } = memory();
  state.workspace = inlineWorkspace();
  const storage = storageOn(backend);
  await storage.load();
  const before = structuredClone({ w: state.workspace, h: [...state.history] });
  // An older backup of the same files, without versions.
  const backup = validateWorkspace({
    ...structuredClone(inlineWorkspace()),
    docs: inlineWorkspace().docs.map(({ revisions, ...d }) => d),
  });
  state.fail = () => true;
  await assert.rejects(storage.save(backup), /Disk full/);
  state.fail = null;
  assert.deepEqual({ w: state.workspace, h: [...state.history] }, before);
  const reopened = await storageOn(backend).load();
  assert.deepEqual(markdowns(reopened), [
    ["A then", "A kept"],
    ["B then"],
    undefined,
  ]);
});

test("another tab removing a record this tab still refers to never leaves it missing", async () => {
  const { state, backend } = memory();
  state.workspace = inlineWorkspace();
  const tabA = storageOn(backend);
  const tabB = storageOn(backend);
  const wA = await tabA.load();
  const wB = await tabB.load();
  // Tab A records a version on A (its old record goes) and forks B.
  const named = saveNamedVersion(wA.docs[0], "In tab A");
  const fork = {
    ...makeDoc("Fork"),
    id: "fork",
    revisions: wA.docs[1].revisions.map((r) => ({ ...r, id: r.id + "f" })),
  };
  await tabA.save({
    ...wA,
    docs: [{ ...wA.docs[0], revisions: named }, wA.docs[1], fork],
  });
  // Tab B, still on the earlier workspace, saves last: last save wins, as
  // with any workspace, but what it saves opens with all its versions.
  await tabB.save({
    ...wB,
    docs: [{ ...wB.docs[0], markdown: "B's text" }, ...wB.docs.slice(1)],
  });
  const reopened = await storageOn(backend).load();
  assert.equal(reopened.docs[0].markdown, "B's text");
  assert.deepEqual(markdowns(reopened), [
    ["A then", "A kept"],
    ["B then"],
    undefined,
  ]);
  // Loading never removes another tab's records.
  const forkRef =
    (await tabA.save({ ...wA, docs: [...wA.docs, fork] }), refs(state)[3]);
  await storageOn(backend).load();
  assert.ok(state.history.has(forkRef));
});

test("a missing or unreadable record stops the load, and the recovery copy says so", async () => {
  const { state, backend } = memory();
  state.workspace = inlineWorkspace();
  await storageOn(backend).load();
  const [refA, refB] = refs(state);
  const recordB = state.history.get(refB);
  state.history.delete(refA);
  await assert.rejects(
    storageOn(backend).load(),
    /version history of “A” is missing/,
  );
  state.history.set(refA, { version: 1, docId: "other", revisions: [] });
  await assert.rejects(storageOn(backend).load(), /“A” cannot be read/);
  state.history.set(refA, { version: 1, docId: "a", revisions: [{ at: 1 }] });
  await assert.rejects(storageOn(backend).load(), /“A” cannot be read/);
  state.history.delete(refA);
  const copy = await storageOn(backend).recoveryCopy();
  assert.equal(copy.docs.length, 3);
  assert.equal(copy.docs[0].revisions, undefined);
  assert.deepEqual(copy.docs[1].revisions, recordB.revisions);
  assert.equal(copy.docs[1].historyRef, undefined);
  assert.deepEqual(copy.unreadableHistory, [
    {
      docId: "a",
      title: "A",
      ref: refA,
      problem:
        "The version history of “A” is missing. Download a copy of what is saved before trying again.",
    },
  ]);
  assert.equal(copy.docs[0].historyRef, refA);
});

test("a backup holds every version and restores losslessly; old inline backups restore too", async () => {
  const first = memory();
  first.state.workspace = inlineWorkspace();
  const loaded = await storageOn(first.backend).load();
  // "Back up writing" downloads the workspace in memory, versions inline.
  const backup = JSON.parse(JSON.stringify(loaded));
  assert.equal(backup.docs[0].revisions.length, 2);
  assert.ok(backup.docs.every((d) => !("historyRef" in d)));
  const recovery = await storageOn(first.backend).recoveryCopy();
  assert.deepEqual(JSON.parse(JSON.stringify(recovery)), backup);

  // Restoring into another workspace replaces its history too.
  const second = memory();
  second.state.workspace = initialWorkspace(false);
  const storage = storageOn(second.backend);
  const before = await storage.load();
  const extra = {
    ...makeDoc("Extra"),
    revisions: [{ id: "x", markdown: "x", at: at(-1) }],
  };
  await storage.save({ ...before, docs: [...before.docs, extra] });
  assert.equal(second.state.history.size, 1);
  await storage.save(limitHistory(validateWorkspace(structuredClone(backup))));
  assert.equal(second.state.history.size, 2);
  assert.ok(
    [...second.state.history.values()].every((r) => r.docId !== extra.id),
  );
  assert.deepEqual(await storageOn(second.backend).load(), backup);

  const third = memory();
  await storageOn(third.backend).save(
    validateWorkspace(structuredClone(inlineWorkspace())),
  );
  assert.deepEqual(markdowns(await storageOn(third.backend).load()), [
    ["A then", "A kept"],
    ["B then"],
    undefined,
  ]);
});

test("a load reads the workspace and its history at one moment", async () => {
  const { state, backend } = memory();
  state.workspace = inlineWorkspace();
  await storageOn(backend).load();
  state.reads = 0;
  await storageOn(backend).load();
  await storageOn(backend).recoveryCopy();
  assert.equal(state.reads, 2);
});

test("tabs taking turns leave no unused records behind", async () => {
  const { state, backend } = memory();
  state.workspace = inlineWorkspace();
  await storageOn(backend).load();
  for (let i = 0; i < 3; i++) {
    const tabA = storageOn(backend);
    const tabB = storageOn(backend);
    const wA = await tabA.load();
    const wB = await tabB.load();
    const named = saveNamedVersion(wA.docs[0], `Round ${i}`);
    await tabA.save({
      ...wA,
      docs: [{ ...wA.docs[0], revisions: named }, ...wA.docs.slice(1)],
    });
    await tabB.save({
      ...wB,
      docs: [{ ...wB.docs[0], markdown: `B ${i}` }, ...wB.docs.slice(1)],
    });
  }
  assert.deepEqual(
    [...state.history.keys()].sort(),
    referencedRefs(state.workspace).sort(),
  );
  const reopened = await storageOn(backend).load();
  assert.deepEqual(markdowns(reopened), [
    ["A then", "A kept"],
    ["B then"],
    undefined,
  ]);
});

test("the recovery copy only inlines a record that belongs to its file", async () => {
  const { state, backend } = memory();
  state.workspace = inlineWorkspace();
  await storageOn(backend).load();
  const [refA, refB] = refs(state);
  // A's record names another file: left out, and said so.
  state.history.set(refA, structuredClone(state.history.get(refB)));
  const copy = await storageOn(backend).recoveryCopy();
  assert.equal(copy.docs[0].revisions, undefined);
  assert.equal(copy.docs[0].historyRef, refA);
  assert.equal(copy.unreadableHistory[0].ref, refA);
  assert.deepEqual(readBackup(structuredClone(copy)).missingHistory, ["A"]);
  assert.match(copy.unreadableHistory[0].problem, /“A” cannot be read/);
  assert.deepEqual(
    copy.docs[1].revisions.map((r) => r.markdown),
    ["B then"],
  );
});

test("restoring names the files a recovery copy has no versions for", () => {
  const w = inlineWorkspace();
  const copy = {
    ...w,
    docs: [{ ...w.docs[0], revisions: undefined, historyRef: "r" }, w.docs[1]],
    unreadableHistory: [{ docId: "a", title: "A", ref: "r", problem: "…" }],
  };
  const { workspace, missingHistory } = readBackup(structuredClone(copy));
  assert.deepEqual(missingHistory, ["A"]);
  assert.ok(!("unreadableHistory" in workspace));
  assert.ok(workspace.docs.every((d) => !("historyRef" in d)));
  assert.deepEqual(readBackup(structuredClone(w)).missingHistory, []);
});

test("restoring says which files lose automatic versions to the size cap", () => {
  const w = inlineWorkspace();
  const big = (id, minutes) => ({
    id,
    markdown: "x".repeat(15_000_000),
    at: at(minutes),
  });
  w.docs[1].revisions = [big("b1", -3), big("b2", -2), big("b3", -1)];
  const { workspace, trimmedHistory } = readBackup(structuredClone(w));
  assert.deepEqual(trimmedHistory, ["B"]);
  assert.deepEqual(
    workspace.docs[1].revisions.map((r) => r.id),
    ["b2", "b3"],
  );
  assert.deepEqual(readBackup(inlineWorkspace()).trimmedHistory, []);
});
