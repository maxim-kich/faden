import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { HistoryFiles, HISTORY_LIMIT } from "../desktop/history.js";

const REF_A = "11111111-1111-4111-8111-111111111111";
const REF_B = "22222222-2222-4222-8222-222222222222";
const at = "2026-11-19T12:00:00.000Z";
const workspace = (docs) => ({ version: 1, docs });
const record = (docId, markdown = "then") => ({
  version: 1,
  docId,
  revisions: [{ id: "r", markdown, at }],
});
async function setup(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "faden-history-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return { directory, files: new HistoryFiles(directory) };
}
const list = async (directory) =>
  (await fs.readdir(path.join(directory, "history")).catch(() => [])).sort();

test("a commit writes new records, then the workspace, then removes replaced ones", async (t) => {
  const { directory, files } = await setup(t);
  // Ids that are no use as file names don't matter: records are named by ref.
  const id = "CON/../" + "x".repeat(200);
  await files.commit({
    workspace: workspace([{ id, historyRef: REF_A }]),
    put: [[REF_A, record(id)]],
    remove: [],
  });
  assert.deepEqual(await list(directory), [`${REF_A}.json`]);
  assert.deepEqual(await files.readHistory(REF_A), record(id));
  const order = [];
  const rename = fs.rename;
  t.mock.method(fs, "rename", async (from, to) => {
    order.push(path.basename(to));
    return rename(from, to);
  });
  await files.commit({
    workspace: workspace([{ id, historyRef: REF_B }]),
    put: [[REF_B, record(id, "newer")]],
    remove: [REF_A],
  });
  assert.deepEqual(order, [`${REF_B}.json`, "workspace.json"]);
  assert.deepEqual(await list(directory), [`${REF_B}.json`]);
  assert.equal((await files.readWorkspace()).docs[0].historyRef, REF_B);
});

test("a commit that fails part way leaves the saved workspace and its history intact", async (t) => {
  const { directory, files } = await setup(t);
  await files.commit({
    workspace: workspace([{ id: "a", historyRef: REF_A }]),
    put: [[REF_A, record("a")]],
    remove: [],
  });
  const rename = fs.rename;
  t.mock.method(fs, "rename", async (from, to) => {
    if (to.endsWith("workspace.json"))
      throw Object.assign(new Error("Disk full"), { code: "ENOSPC" });
    return rename(from, to);
  });
  await assert.rejects(
    files.commit({
      workspace: workspace([{ id: "a" }]),
      put: [],
      remove: [REF_A],
    }),
    /Disk full/,
  );
  assert.equal((await files.readWorkspace()).docs[0].historyRef, REF_A);
  assert.deepEqual(await files.readHistory(REF_A), record("a"));
});

test("invalid commits are refused before anything is written", async (t) => {
  const { directory, files } = await setup(t);
  const refused = async (commit, pattern) => {
    await assert.rejects(files.commit(commit), pattern);
    assert.deepEqual(await list(directory), []);
    assert.equal(await files.readWorkspace(), null);
  };
  const good = { workspace: workspace([{ id: "a", historyRef: REF_A }]) };
  await refused(
    { ...good, put: [["../x", record("a")]], remove: [] },
    /reference/,
  );
  await refused(
    { ...good, put: [["CON", record("a")]], remove: [] },
    /reference/,
  );
  await refused(
    {
      ...good,
      put: [[REF_A, { ...record("a"), revisions: [{ at: 1 }] }]],
      remove: [],
    },
    /Invalid version history/,
  );
  await refused(
    { ...good, put: [[REF_A, record("b")]], remove: [] },
    /Invalid version history/,
  );
  // A workspace naming a record that isn't there.
  await refused({ ...good, put: [], remove: [] }, /missing/);
  await refused(
    { workspace: workspace([{ id: "a", revisions: [] }]), put: [], remove: [] },
    /Invalid workspace/,
  );
  const huge = record("a", "x".repeat(HISTORY_LIMIT));
  await refused({ ...good, put: [[REF_A, huge]], remove: [] }, /too large/);
});

test("a read returns the workspace with its records; an unreadable one names its file", async (t) => {
  const { directory, files } = await setup(t);
  await fs.mkdir(path.join(directory, "history"));
  await fs.writeFile(path.join(directory, "history", `${REF_A}.json`), "{");
  await fs.writeFile(
    path.join(directory, "workspace.json"),
    JSON.stringify(
      workspace([
        { id: "a", historyRef: REF_A },
        { id: "b", historyRef: REF_B },
        { id: "c" },
      ]),
    ),
  );
  const { workspace: read, history } = await files.read();
  assert.equal(read.docs.length, 3);
  assert.equal(history.length, 2);
  assert.match(history[0][1].error, new RegExp(`history/${REF_A}`));
  assert.deepEqual(history[1], [REF_B, null]);
  await assert.rejects(files.readHistory("../workspace"), /reference/);
});

test("a record that disappears is not taken as saved", async (t) => {
  const { directory, files } = await setup(t);
  const good = {
    workspace: workspace([{ id: "a", historyRef: REF_A }]),
    remove: [],
  };
  await files.commit({ ...good, put: [[REF_A, record("a")]] });
  await fs.rm(path.join(directory, "history", `${REF_A}.json`));
  await assert.rejects(files.commit({ ...good, put: [] }), /missing/);
  assert.equal(await files.readHistory(REF_A), null);
  await assert.rejects(files.commit({ ...good, put: [] }), /missing/);
});

test("records are never overwritten, kept ones must belong to their file, and failed writes clean up", async (t) => {
  const { directory, files } = await setup(t);
  await files.commit({
    workspace: workspace([
      { id: "a", historyRef: REF_A },
      { id: "b", historyRef: REF_B },
    ]),
    put: [
      [REF_A, record("a")],
      [REF_B, record("b")],
    ],
    remove: [REF_A],
  });
  // Removing a record the workspace still names does nothing.
  assert.deepEqual(await list(directory), [`${REF_A}.json`, `${REF_B}.json`]);
  await assert.rejects(
    files.commit({
      workspace: workspace([{ id: "a", historyRef: REF_A }]),
      put: [[REF_A, record("a", "other")]],
      remove: [],
    }),
    /already saved/,
  );
  // Each file must keep its own record.
  await assert.rejects(
    files.commit({
      workspace: workspace([
        { id: "a", historyRef: REF_B },
        { id: "b", historyRef: REF_A },
      ]),
      put: [],
      remove: [],
    }),
    /missing/,
  );
  await assert.rejects(
    files.commit({
      workspace: workspace([
        { id: "a", historyRef: REF_A },
        { id: "b", historyRef: REF_A },
      ]),
      put: [],
      remove: [],
    }),
    /reference/,
  );
  assert.deepEqual(await files.readHistory(REF_A), record("a"));
  // A failed workspace write removes the records it added.
  const REF_C = "33333333-3333-4333-8333-333333333333";
  const rename = fs.rename;
  t.mock.method(fs, "rename", async (from, to) => {
    if (to.endsWith("workspace.json"))
      throw Object.assign(new Error("Disk full"), { code: "ENOSPC" });
    return rename(from, to);
  });
  await assert.rejects(
    files.commit({
      workspace: workspace([{ id: "a", historyRef: REF_C }]),
      put: [[REF_C, record("a", "new")]],
      remove: [REF_A],
    }),
    /Disk full/,
  );
  assert.deepEqual(await list(directory), [`${REF_A}.json`, `${REF_B}.json`]);
  t.mock.restoreAll();
  // Whatever the replaced workspace named and the new one doesn't goes,
  // even when the commit doesn't list it.
  await files.commit({
    workspace: workspace([{ id: "a", historyRef: REF_C }]),
    put: [[REF_C, record("a", "new")]],
    remove: [],
  });
  assert.deepEqual(await list(directory), [`${REF_C}.json`]);
});

test("startup removes records the saved workspace doesn't name", async (t) => {
  const { directory, files } = await setup(t);
  await files.commit({
    workspace: workspace([{ id: "a", historyRef: REF_A }]),
    put: [[REF_A, record("a")]],
    remove: [],
  });
  const history = path.join(directory, "history");
  await fs.writeFile(path.join(history, `${REF_B}.json`), "{}");
  await fs.writeFile(path.join(history, `${REF_B}.json.123.tmp`), "{}");
  await fs.writeFile(path.join(history, "notes.txt"), "mine");
  await new HistoryFiles(directory).reclaim();
  assert.deepEqual(await list(directory), [`${REF_A}.json`, "notes.txt"]);
  // Nothing is removed while the workspace is missing, can't be read or
  // isn't a workspace: it may be put back.
  await fs.writeFile(path.join(history, `${REF_B}.json`), "{}");
  for (const content of ["{", "{}", JSON.stringify(workspace([]))]) {
    await fs.writeFile(path.join(directory, "workspace.json"), content);
    await new HistoryFiles(directory).reclaim();
    assert.equal((await list(directory)).length, 3);
  }
  await fs.rm(path.join(directory, "workspace.json"));
  await new HistoryFiles(directory).reclaim();
  assert.equal((await list(directory)).length, 3);
});

test("an unreadable workspace.json is set aside with its history before a commit replaces it", async (t) => {
  const { directory, files } = await setup(t);
  await fs.mkdir(path.join(directory, "history"));
  await fs.writeFile(
    path.join(directory, "workspace.json"),
    '{"version":1,"docs":[{"id":"a","markdown":"Still here',
  );
  await fs.writeFile(
    path.join(directory, "history", `${REF_A}.json`),
    JSON.stringify(record("a")),
  );
  await assert.rejects(files.read(), /cannot be read/);
  await files.commit({
    workspace: workspace([{ id: "b" }]),
    put: [],
    remove: [],
  });
  assert.equal((await files.readWorkspace()).docs[0].id, "b");
  const [folder] = (await fs.readdir(directory)).filter((n) =>
    n.startsWith("unreadable-"),
  );
  assert.ok(folder);
  assert.match(
    await fs.readFile(path.join(directory, folder, "workspace.json"), "utf8"),
    /Still here/,
  );
  assert.deepEqual(await fs.readdir(path.join(directory, folder, "history")), [
    `${REF_A}.json`,
  ]);
  // A readable workspace is replaced as usual, with nothing set aside.
  await files.commit({
    workspace: workspace([{ id: "c" }]),
    put: [],
    remove: [],
  });
  assert.equal(
    (await fs.readdir(directory)).filter((n) => n.startsWith("unreadable-"))
      .length,
    1,
  );
});

test("writing saved by a newer version is never replaced", async (t) => {
  const { directory, files } = await setup(t);
  const file = path.join(directory, "workspace.json");
  await files.commit({
    workspace: workspace([{ id: "a", historyRef: REF_A }]),
    put: [[REF_A, record("a")]],
    remove: [],
  });
  const newer = JSON.stringify({
    ...JSON.parse(await fs.readFile(file, "utf8")),
    version: 2,
  });
  await fs.writeFile(file, newer);
  // An older app opened on that folder, whether or not it read it first.
  for (const read of [true, false]) {
    const older = new HistoryFiles(directory);
    if (read) await older.read();
    await assert.rejects(
      older.commit({
        workspace: workspace([{ id: "b", historyRef: REF_B }]),
        put: [[REF_B, record("b")]],
        remove: [REF_A],
      }),
      /newer version/,
    );
    assert.equal(await fs.readFile(file, "utf8"), newer);
    assert.deepEqual(await list(directory), [`${REF_A}.json`]);
  }
});

test("the window starts in the saved mode, and in light for a new writer", async (t) => {
  const { directory, files } = await setup(t);
  const save = (settings) =>
    files.commit({
      workspace: { ...workspace([{ id: "a" }]), settings },
      put: [],
      remove: [],
    });
  await files.reclaim();
  assert.equal(files.startsDark(true), false);
  for (const [settings, onLight, onDark] of [
    [{ appearance: { mode: "light" } }, false, false],
    [{ appearance: { mode: "dark" } }, true, true],
    [{ appearance: { mode: "system" } }, false, true],
    // Saved before there was a mode: follows the system, as it did.
    [{}, false, true],
    [undefined, false, true],
  ]) {
    await save(settings);
    // After a save (a window reopened) and in a newly started app.
    const restarted = new HistoryFiles(directory);
    await restarted.reclaim();
    for (const f of [files, restarted])
      assert.deepEqual(
        [f.startsDark(false), f.startsDark(true)],
        [onLight, onDark],
      );
  }
});
