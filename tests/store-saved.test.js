// The writing stored as records (src/store/saved.ts), through the app's own
// storage (`createStorage`) on a store that keeps or drops a transaction
// whole, as IndexedDB does: every workspace the app accepts comes back as
// it was, opening writes nothing, a save writes only what changed, and the
// move from the writing stored before goes once, whole, or not at all.
import test from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { loadTs } from "./load-ts.js";
import {
  asValue,
  at,
  hostile,
  normalV1,
  random,
  visible,
} from "./store-workspaces.js";
import { beforeBackend, clone, memory, size, tab } from "./store-memory.js";

const {
  recordsBackend,
  asBatch,
  BATCH_KEY,
  MOVED_KEY,
  RECORDS_PREFIX,
  workspaceSave,
} = await loadTs("store/saved.ts");
const S = await loadTs("historyStorage.ts");
const { validateWorkspace, readBackup, makeDoc, initialWorkspace } =
  await loadTs("workspace.ts");
const R = await loadTs("store/records.ts");

const same = (a, b, message) => assert.equal(asValue(a), asValue(b), message);
/** The keys the last kept transaction wrote, but the save id. */
const lastWrite = (mem) =>
  (mem.written.at(-1) ?? []).filter((k) => k !== S.SAVE_ID_KEY).sort();
const recordKeys = (mem) =>
  [...mem.map.keys()].filter((k) => R.parseKey(k)).sort();

/** The writing stored as before records, by the storage of that time. */
async function storedBefore(w, extra = []) {
  const mem = memory();
  const before = S.createStorage(beforeBackend(mem), validateWorkspace);
  await before.load();
  await before.save(w);
  mem.map.set(S.SAVE_ID_KEY, "id-before");
  for (const [k, v] of extra) mem.map.set(k, v);
  mem.written = [];
  return mem;
}

/** `w` with its file `n` (the first by default) typed in. */
const edit = (w, text, n = 0) => ({
  ...w,
  docs: w.docs.map((d, i) =>
    i === n ? { ...d, markdown: `${d.markdown} ${text}` } : d,
  ),
});

function withHistory() {
  const w = initialWorkspace(false);
  const a = makeDoc("Chapter", "Book", "Chapter text, now.");
  a.revisions = [
    { id: "v1", markdown: "Chapter", at: at(1) },
    { id: "v2", markdown: "Chapter text", at: at(2), name: "Draft" },
  ];
  const b = makeDoc("Notes", "", "Notes.");
  w.docs.push(a, b);
  w.folders = ["Book", "Ideas"];
  w.goals = {
    daily: 300,
    days: { "2026-11-30": { words: 0, goal: 300 } },
  };
  return validateWorkspace(JSON.parse(JSON.stringify(w)));
}

test("every workspace the app accepts is saved and loads back as it was; opening writes nothing", async () => {
  for (let seed = 1; seed <= 150; seed++) {
    const mem = memory();
    const first = tab(mem);
    assert.equal(await first.load(), null);
    const w = hostile(seed);
    await first.save(w);
    const loaded = await tab(mem).load();
    same(loaded, normalV1(w), `seed ${seed}`);
    same(visible(loaded), visible(w), `seed ${seed}: what the writer sees`);
    // The app saves what it opened, as it opens: nothing is written.
    const writes = mem.written.length;
    const again = tab(mem);
    await again.save(await again.load());
    await first.save(w);
    assert.equal(mem.written.length, writes, `seed ${seed}: written on open`);
  }
});

test("a full history of which nothing may go is saved all the same", async () => {
  const H = await loadTs("history.ts");
  const mem = memory();
  const s = tab(mem);
  await s.load();
  const w = initialWorkspace(false);
  const big = "Long. ".repeat(500_000);
  const doc = makeDoc("Chapter", "", "Now.");
  doc.revisions = Array.from({ length: 16 }, (_, i) => ({
    id: `v${i}`,
    markdown: `${i} ${big}`,
    at: at(i + 1),
  }));
  w.docs.push(doc);
  assert.ok(H.limitHistory(w).docs.at(-1).revisions.length < 16);
  H.setSparedVersions("all");
  try {
    assert.equal(H.limitHistory(w).docs.at(-1).revisions.length, 16);
    await s.save(w);
    await s.save(edit(w, "Typed.", w.docs.length - 1));
    const { docs } = await tab(mem).load();
    assert.equal(docs.at(-1).markdown, "Now. Typed.");
    assert.equal(docs.at(-1).revisions.length, 16);
  } finally {
    H.setSparedVersions([]);
  }
});

test("a save writes only the records that changed", async () => {
  const mem = memory();
  const s = tab(mem);
  await s.load();
  let w = withHistory();
  await s.save(w);
  const [, chapter, notes] = w.docs;
  const key = (kind, ...ids) => R.keys[kind](mem.formatScope, ...ids);
  mem.formatScope = mem.map.get(R.FORMAT_KEY).scope;

  // Typing: the text only.
  w = {
    ...w,
    docs: w.docs.map((d) =>
      d === notes ? { ...d, markdown: "Notes, more." } : d,
    ),
  };
  await s.save(w);
  assert.deepEqual(lastWrite(mem), [key("body", notes.id)]);

  // A new version: its record, the text, and the file's list of versions;
  // no other version.
  const d = w.docs.find((x) => x.id === chapter.id);
  const revisions = [
    ...d.revisions,
    { id: "v3", markdown: d.markdown, at: at(3) },
  ];
  w = {
    ...w,
    docs: w.docs.map((x) =>
      x === d ? { ...x, markdown: "New.", revisions } : x,
    ),
  };
  await s.save(w);
  assert.deepEqual(
    lastWrite(mem),
    [key("body", chapter.id), key("version", chapter.id, "v3")].sort(),
  );

  // The oldest version goes: only it is removed, and the file's list.
  w = {
    ...w,
    docs: w.docs.map((x) =>
      x.id === chapter.id ? { ...x, revisions: x.revisions.slice(1) } : x,
    ),
  };
  await s.save(w);
  assert.deepEqual(
    lastWrite(mem),
    [key("body", chapter.id), key("version", chapter.id, "v1")].sort(),
  );

  // A file deleted: its records go, and no other file's are written.
  w = {
    ...w,
    docs: w.docs.filter((x) => x.id !== w.docs[0].id),
    activeId: notes.id,
  };
  await s.save(w);
  assert.ok(
    lastWrite(mem).every(
      (k) => !k.includes(chapter.id) && !k.includes(notes.id),
    ),
  );
  assert.ok(lastWrite(mem).length > 0);
  same(await tab(mem).load(), normalV1(w));
});

test("writing stored before records moves once, whole; what was there stays", async () => {
  const w = withHistory();
  const copy = { version: 1, id: "c", savedAt: at(2), workspace: w };
  const mem = await storedBefore(w, [
    [S.RESTORE_COPY_PREFIX + "c", copy],
    ["unrelated", 1],
  ]);
  const before = new Map(mem.map);
  const loaded = await tab(mem).load();
  same(loaded, normalV1(w));
  // Every key that was there is as it was, but the old one: a stub now,
  // its workspace kept beside it.
  for (const [k, v] of before)
    if (k === S.WORKSPACE_KEY) same(mem.map.get(MOVED_KEY), v);
    else if (k !== S.SAVE_ID_KEY) same(mem.map.get(k), v, k);
  same(mem.map.get(S.WORKSPACE_KEY), R.V1_STUB);
  assert.equal(mem.map.get(R.FORMAT_KEY).format, R.FORMAT);
  assert.equal(mem.written.length, 1, "one transaction");
  // The history is in the records.
  const scope = mem.map.get(R.FORMAT_KEY).scope;
  assert.equal(scope.workspace, w.id);
  assert.ok(mem.map.has(R.keys.version(scope, w.docs[1].id, "v2")));
  // Opened again: nothing moves or is written.
  const writes = mem.written.length;
  const again = tab(mem);
  await again.save(await again.load());
  assert.equal(mem.written.length, writes);
});

test("a move cut short writes nothing; the writing opens and saves as before, and the next load moves it", async () => {
  const w = withHistory();
  const mem = await storedBefore(w);
  const dump = mem.dump();
  mem.moving = true;
  mem.fail = (key) => key === S.WORKSPACE_KEY && mem.moving;
  const s = tab(mem);
  const opened = await s.load();
  same(opened, normalV1(w));
  assert.equal(mem.dump(), dump, "the move wrote nothing");
  mem.moving = false;
  const edited = edit(opened, "Edited while the move couldn't be made.");
  await s.save(edited);
  assert.equal(mem.map.has(R.FORMAT_KEY), false, "saved as before");
  same(await tab(mem).load(), normalV1(edited));
  same(mem.map.get(S.WORKSPACE_KEY), R.V1_STUB, "and moved now");
});

test("with no room to keep both, the move isn't made, and the writing still saves as before", async () => {
  const w = withHistory();
  const mem = await storedBefore(w);
  let used = 0;
  for (const v of mem.map.values()) used += size(v);
  // Room for an edit, not for a second copy of the writing.
  mem.limit = used + 500;
  const s = tab(mem);
  const opened = await s.load();
  assert.equal(mem.map.has(R.FORMAT_KEY), false);
  const edited = edit(opened, "A small edit.");
  await s.save(edited);
  for (let i = 0; i < 2; i++)
    same(await tab(mem).load(), normalV1(edited), "a reload has it");
  assert.equal(mem.map.has(R.FORMAT_KEY), false);
});

test("the build from before refuses the stub, and opens a backup made now", async () => {
  // The deployed build's own checks, unchanged on this branch.
  assert.ok(S.isNewerFormat(R.V1_STUB));
  assert.throws(
    () => validateWorkspace(structuredClone(R.V1_STUB)),
    /newer version of Faden/,
  );
  const mem = await storedBefore(withHistory());
  const loaded = await tab(mem).load();
  // A backup is the open workspace as JSON, as before.
  const { workspace } = readBackup(JSON.parse(JSON.stringify(loaded)));
  same(normalV1(workspace), normalV1(loaded));
});

test("a newer format is neither read nor written over", async () => {
  const mem = memory();
  const s = tab(mem);
  await s.load();
  await s.save(withHistory());
  mem.map.set(R.FORMAT_KEY, { ...mem.map.get(R.FORMAT_KEY), format: 3 });
  const dump = mem.dump();
  await assert.rejects(tab(mem).load(), /newer version of Faden/);
  await assert.rejects(
    s.save({ ...withHistory(), chat: [] }),
    (e) => e.message === S.NEWER_FORMAT_SAVED,
  );
  assert.equal(mem.dump(), dump);
});

test("a tab that is behind never saves over newer writing", async () => {
  const mem = memory();
  const first = tab(mem);
  await first.load();
  await first.save(withHistory());
  const a = tab(mem);
  const b = tab(mem);
  const wa = await a.load();
  const wb = await b.load();
  // Typing in a file: B's text of it is behind, and isn't saved.
  await a.save({ ...wa, docs: wa.docs.map((d) => ({ ...d, markdown: "A" })) });
  let dump = mem.dump();
  await assert.rejects(
    b.save({ ...wb, docs: wb.docs.map((d) => ({ ...d, markdown: "B" })) }),
    (e) => e.message === S.SAVED_ELSEWHERE,
  );
  assert.equal(mem.dump(), dump);
  // A change to the workspace: B's whole workspace is behind.
  await a.save({ ...wa, folders: [...wa.folders, "Later"] });
  assert.equal(await b.savedElsewhere(), true);
  dump = mem.dump();
  await assert.rejects(
    b.save({ ...wb, folders: [...wb.folders, "Elsewhere"] }),
    (e) => e.message === S.SAVED_ELSEWHERE,
  );
  assert.equal(mem.dump(), dump);
});

test("records that make up no workspace open on the recovery screen, every record in its download", async () => {
  const mem = memory();
  const s = tab(mem);
  await s.load();
  const w = withHistory();
  await s.save(w);
  const scope = mem.map.get(R.FORMAT_KEY).scope;
  mem.map.delete(R.keys.body(scope, w.docs[1].id));
  const broken = tab(mem);
  await assert.rejects(broken.load());
  const copy = await broken.recoveryCopy();
  assert.ok(copy.unreadableRecords[R.keys.node(scope, w.docs[1].id)]);
  // A restore from there replaces them.
  await broken.save(w);
  same(await tab(mem).load(), normalV1(w));
});

test("writing that can't be opened isn't moved; a restore saves it as before, and the next load moves it", async () => {
  const mem = memory();
  mem.map.set(S.WORKSPACE_KEY, { broken: true });
  const s = tab(mem);
  await assert.rejects(s.load());
  same(await s.recoveryCopy(), { broken: true });
  assert.deepEqual(recordKeys(mem), []);
  const w = withHistory();
  await s.save(w);
  assert.deepEqual(recordKeys(mem), []);
  same(await tab(mem).load(), normalV1(w));
  same(mem.map.get(S.WORKSPACE_KEY), R.V1_STUB);
});

test("damaged records open on the recovery screen, and nothing is written or removed", async () => {
  const w = withHistory();
  const [, chapter, notes] = w.docs;
  const damages = {
    // One file's title and place are lost; its text and versions survive.
    "a file without its place": (m, sc) => m.delete(R.keys.node(sc, notes.id)),
    "a version without its file": (m, sc) =>
      m.set(R.keys.version(sc, "gone", "v"), {
        doc: "gone",
        i: 0,
        revision: { id: "v", markdown: "x", at: at(1) },
      }),
    "a file whose folder is gone": (m, sc) =>
      m.delete(R.keys.folder(sc, m.get(R.keys.node(sc, chapter.id)).parent)),
    "a text of the wrong shape": (m, sc) =>
      m.set(R.keys.body(sc, notes.id), { id: notes.id, markdown: 1 }),
    "a key that can't be read": (m, sc) =>
      m.set(`faden.w.${sc.workspace}.nothing`, {}),
  };
  for (const [name, damage] of Object.entries(damages)) {
    const mem = memory();
    const s = tab(mem);
    await s.load();
    await s.save(w);
    const scope = mem.map.get(R.FORMAT_KEY).scope;
    damage(mem.map, scope);
    const dump = mem.dump();
    const t = tab(mem);
    await assert.rejects(t.load(), undefined, name);
    assert.equal(mem.dump(), dump, name);
    const copy = await t.recoveryCopy();
    assert.ok(
      copy.unreadableRecords,
      `${name}: ${JSON.stringify(copy).slice(0, 80)}`,
    );
    assert.equal(
      Object.keys(copy.unreadableRecords).length,
      recordKeys(mem).length +
        [...mem.map.keys()].filter(
          (k) => k.startsWith("faden.") && !R.parseKey(k) && k !== R.FORMAT_KEY,
        ).length,
      name,
    );
  }
});

test("a save removes only records the tab read into its writing, or wrote", async () => {
  const mem = memory();
  const s = tab(mem);
  await s.load();
  await s.save(withHistory());
  const scope = mem.map.get(R.FORMAT_KEY).scope;
  // Another person's records.
  const other = { ...scope, person: "other" };
  const theirs = [
    [R.keys.prefs(other), { openToLibrary: false, fontSize: 20 }],
    [R.keys.assistant(other), { chat: [], conversations: [] }],
  ];
  for (const [k, v] of theirs) mem.map.set(k, v);
  const t = tab(mem);
  const w = await t.load();
  await t.save(edit(w, "Changed."));
  await t.save({ ...edit(w, "Changed again."), docs: w.docs.slice(1) });
  for (const [k, v] of theirs) same(mem.map.get(k), v, k);
});

test("a restore over a damaged format record leaves writing that opens", async () => {
  const mem = memory();
  const s = tab(mem);
  await s.load();
  await s.save(withHistory());
  mem.map.set(R.FORMAT_KEY, { format: R.FORMAT, scope: "damaged" });
  const t = tab(mem);
  await assert.rejects(t.load());
  const w = withHistory();
  await t.save(w);
  same(await tab(mem).load(), normalV1(w));
});

test("a restored backup keeps its own workspace id, as before records", async () => {
  const mem = memory();
  const s = tab(mem);
  await s.load();
  await s.save(withHistory());
  const backup = { ...withHistory(), id: "from-a-backup" };
  await s.save(backup);
  const loaded = await tab(mem).load();
  assert.equal(loaded.id, "from-a-backup");
  same(loaded, normalV1(backup));
  // The records of the writing it replaced are gone.
  assert.ok(
    recordKeys(mem).every((k) =>
      [undefined, "from-a-backup"].includes(R.parseKey(k).workspace),
    ),
  );
});

test("a newer format's records aren't even read", async () => {
  const mem = memory();
  const s = tab(mem);
  await s.load();
  await s.save(withHistory());
  mem.map.set(R.FORMAT_KEY, { ...mem.map.get(R.FORMAT_KEY), format: 3 });
  mem.rangeReads = 0;
  await assert.rejects(tab(mem).load());
  assert.equal(mem.rangeReads, 0);
});

test("a typing save reads no version of the file typed in", async () => {
  const mem = memory();
  const s = tab(mem);
  await s.load();
  let reads = 0;
  const watched = (r) => {
    const { markdown, ...rest } = r;
    return Object.defineProperty(rest, "markdown", {
      get: () => (reads++, markdown),
      enumerable: true,
    });
  };
  const start = withHistory();
  let w = {
    ...start,
    docs: start.docs.map((d) =>
      d.revisions ? { ...d, revisions: d.revisions.map(watched) } : d,
    ),
  };
  await s.save(w);
  reads = 0;
  w = edit(w, "Typed.", 1);
  await s.save(w);
  assert.equal(reads, 0);
});

test("a first visit writes records and the stub, and nothing to keep", async () => {
  const mem = memory();
  const s = tab(mem);
  assert.equal(await s.load(), null);
  await s.save(initialWorkspace(false));
  same(mem.map.get(S.WORKSPACE_KEY), R.V1_STUB);
  assert.equal(mem.map.has(MOVED_KEY), false);
  assert.ok(recordKeys(mem).length > 0);
});

test("a typing save in a 10 MB workspace: before and after records", async () => {
  const w = initialWorkspace(false);
  const paragraph =
    "Words in a sentence that goes on for a while. ".repeat(20) + "\n\n";
  for (let i = 0; i < 200; i++) {
    const d = makeDoc(`Chapter ${i}`, `Part ${i % 10}`, paragraph.repeat(55));
    d.revisions = [...Array(5)].map((_, v) => ({
      id: `v${i}-${v}`,
      markdown: d.markdown.slice(0, 40_000),
      at: at(20 + v),
    }));
    w.docs.push(d);
  }
  let big = validateWorkspace(JSON.parse(JSON.stringify(w)));
  const mem = memory();
  const s = tab(mem);
  await s.load();
  await s.save(big);
  const median = (l) => [...l].sort((a, b) => a - b)[l.length >> 1];
  const before = [];
  const after = [];
  for (let i = 0; i < 11; i++) {
    big = {
      ...big,
      docs: big.docs.map((d, n) =>
        n === 5 ? { ...d, markdown: `${d.markdown} word${i}` } : d,
      ),
    };
    // Before: the workspace written whole (the text it is compared as, and
    // the copy IndexedDB makes of what it stores).
    let t = performance.now();
    asValue(big);
    structuredClone({
      ...big,
      docs: big.docs.map(({ revisions: _, ...d }) => d),
    });
    before.push(performance.now() - t);
    t = performance.now();
    await s.save(big);
    after.push(performance.now() - t);
  }
  console.log(
    `a typing save in 10 MB, median of 11: before ${median(before).toFixed(1)} ms, after ${median(after).toFixed(1)} ms`,
  );
  assert.equal(lastWrite(mem).length, 1);
  assert.ok(median(after) < 2000);
});

test("a typing save in a file with 38 MB of named versions", async () => {
  const w = initialWorkspace(false);
  const d = makeDoc("Long", "", "Text. ".repeat(10_000));
  d.revisions = [...Array(45)].map((_, v) => ({
    id: `v${v}`,
    markdown: `${v} `.repeat(300_000),
    at: at(1 + (v % 28)),
    name: `Draft ${v}`,
  }));
  w.docs.push(d);
  let big = validateWorkspace(JSON.parse(JSON.stringify(w)));
  const mem = memory();
  const s = tab(mem);
  await s.load();
  await s.save(big);
  const times = [];
  for (let i = 0; i < 11; i++) {
    big = edit(big, `word${i}`, 1);
    const t = performance.now();
    await s.save(big);
    times.push(performance.now() - t);
  }
  const median = [...times].sort((a, b) => a - b)[5];
  console.log(
    `a typing save beside ${(size(d.revisions) / 1e6).toFixed(1)} MB of named versions, median of 11: ${median.toFixed(1)} ms`,
  );
  assert.ok(median < 1000);
});

test("a version record that is lost is noticed on load, and written again by a tab that holds it", async () => {
  const mem = memory();
  const s = tab(mem);
  await s.load();
  const w = withHistory();
  await s.save(w);
  const scope = mem.map.get(R.FORMAT_KEY).scope;
  const chapter = w.docs[1];
  const lost = R.keys.version(scope, chapter.id, "v1");
  const kept = mem.map.get(lost);
  mem.map.delete(lost);
  // Opened: damage, so the recovery screen, and nothing written.
  const dump = mem.dump();
  await assert.rejects(tab(mem).load());
  assert.equal(mem.dump(), dump);
  // A tab that holds it writes it again when it next saves that file.
  await s.save(edit(w, "Typed.", 1));
  same(mem.map.get(lost), kept);
  same(await tab(mem).load(), normalV1(edit(w, "Typed.", 1)));
});

test("a version record nobody names is noticed on load", async () => {
  const mem = memory();
  const s = tab(mem);
  await s.load();
  const w = withHistory();
  await s.save(w);
  const scope = mem.map.get(R.FORMAT_KEY).scope;
  mem.map.set(R.keys.version(scope, w.docs[1].id, "stray"), {
    doc: w.docs[1].id,
    i: 9,
    revision: { id: "stray", markdown: "x", at: at(3) },
  });
  await assert.rejects(tab(mem).load());
});

test("a lost or unreadable format record is damage, not a newer version; a restore mends it", async () => {
  for (const [name, damage] of [
    ["lost", (m) => m.delete(R.FORMAT_KEY)],
    ["unreadable", (m) => m.set(R.FORMAT_KEY, { broken: true })],
  ]) {
    const mem = memory();
    const s = tab(mem);
    await s.load();
    await s.save(withHistory());
    damage(mem.map);
    const dump = mem.dump();
    const t = tab(mem);
    await assert.rejects(
      t.load(),
      (e) => !/newer version/.test(e.message),
      name,
    );
    assert.equal(mem.dump(), dump, name);
    const copy = await t.recoveryCopy();
    assert.equal(
      Object.keys(copy.unreadableRecords).length,
      recordKeys(mem).length,
      name,
    );
    const w = { ...withHistory(), id: "restored" };
    await t.save(w);
    same(await tab(mem).load(), normalV1(w), name);
  }
});

test("a tab whose move failed while another tab's went ahead opens the records, and saves no stub over", async () => {
  const w = withHistory();
  const mem = await storedBefore(w);
  mem.fail = (key) => key === S.WORKSPACE_KEY;
  const old = beforeBackend(mem);
  const a = S.createStorage(
    recordsBackend(mem.transact, validateWorkspace, {
      ...old,
      // Between this tab's failed move and its read as before, another
      // tab moves the writing.
      read: async () => {
        mem.fail = null;
        await tab(mem).load();
        return old.read();
      },
    }),
    validateWorkspace,
  );
  same(await a.load(), normalV1(w));
  same(mem.map.get(S.WORKSPACE_KEY), R.V1_STUB);
  await a.save(edit(await a.load(), "After the move."));
  same(await tab(mem).load(), normalV1(edit(w, "After the move.")));
});

test("a tab saving as before, once another tab has moved the writing, is told another tab saved", async () => {
  const w = withHistory();
  const mem = await storedBefore(w);
  mem.fail = (key) => key === S.WORKSPACE_KEY;
  const a = tab(mem);
  const opened = await a.load();
  mem.fail = null;
  await tab(mem).load();
  same(mem.map.get(S.WORKSPACE_KEY), R.V1_STUB);
  await assert.rejects(
    a.save(edit(opened, "Late.")),
    (e) => e.message === S.SAVED_ELSEWHERE,
  );
});

test("a later version's stub means a newer store, even with its format record lost", async () => {
  const mem = memory();
  const s = tab(mem);
  await s.load();
  await s.save(withHistory());
  // What a later format would leave: its records, its stub, and then its
  // format record lost.
  mem.map.set(S.WORKSPACE_KEY, { version: 3, movedTo: R.FORMAT_KEY });
  mem.map.delete(R.FORMAT_KEY);
  const dump = mem.dump();
  const t = tab(mem);
  await assert.rejects(t.load(), /newer version of Faden/);
  await assert.rejects(
    t.save(withHistory()),
    (e) => e.message === S.NEWER_FORMAT_SAVED,
  );
  assert.equal(mem.dump(), dump);
});

test("a format record whose format is no whole number is damage", async () => {
  const mem = memory();
  const s = tab(mem);
  await s.load();
  await s.save(withHistory());
  mem.map.set(R.FORMAT_KEY, { ...mem.map.get(R.FORMAT_KEY), format: NaN });
  const t = tab(mem);
  await assert.rejects(t.load());
  const w = withHistory();
  await t.save(w);
  assert.equal(mem.map.get(R.FORMAT_KEY).format, R.FORMAT);
  same(await tab(mem).load(), normalV1(w));
});

test("an empty list of versions is no versions", async () => {
  const mem = memory();
  const s = tab(mem);
  await s.load();
  const w = withHistory();
  await s.save(w);
  const scope = mem.map.get(R.FORMAT_KEY).scope;
  const key = R.keys.body(scope, w.docs[2].id);
  mem.map.set(key, { ...mem.map.get(key), versions: [] });
  same(await tab(mem).load(), normalV1(w));
});

test("a typing save looks only at the versions of the file it writes", async () => {
  for (const files of [100, 1500]) {
    const w = initialWorkspace(false);
    for (let i = 0; i < files; i++) {
      const d = makeDoc(`File ${i}`, "", `Text ${i}.`);
      d.revisions = [...Array(14)].map((_, v) => ({
        id: `v${i}-${v}`,
        markdown: `Then ${v}.`,
        at: at(1 + v),
      }));
      w.docs.push(d);
    }
    let big = validateWorkspace(JSON.parse(JSON.stringify(w)));
    const mem = memory();
    const scanned = [];
    const transact = mem.transact;
    mem.transact = (mode, body) =>
      transact(mode, (kv, done) =>
        body(
          {
            ...kv,
            keys: (under, then) => (scanned.push(under), kv.keys(under, then)),
          },
          done,
        ),
      );
    const s = tab(mem);
    await s.load();
    await s.save(big);
    scanned.length = 0;
    const times = [];
    for (let i = 0; i < 11; i++) {
      big = edit(big, `word${i}`, 3);
      const t = performance.now();
      await s.save(big);
      times.push(performance.now() - t);
    }
    const median = [...times].sort((a, b) => a - b)[5];
    console.log(
      `a typing save among ${mem.map.size} stored keys, median of 11: ${median.toFixed(1)} ms`,
    );
    const scope = mem.map.get(R.FORMAT_KEY).scope;
    assert.deepEqual(
      [...new Set(scanned)],
      [R.prefixes.versionsOf(scope, big.docs[3].id)],
    );
  }
});

test("a restore over a text with a damaged field repairs it", async () => {
  const mem = memory();
  const s = tab(mem);
  await s.load();
  const w = withHistory();
  await s.save(w);
  const scope = mem.map.get(R.FORMAT_KEY).scope;
  const key = R.keys.body(scope, w.docs[1].id);
  mem.map.set(key, { ...mem.map.get(key), originalMarkdown: 7 });
  const t = tab(mem);
  await assert.rejects(t.load());
  await t.save(w);
  same(await tab(mem).load(), normalV1(w));
});

test("tabs typing, restoring and handing back stale writing never store a text older than another tab saved", async () => {
  let accepted = 0;
  let refusedStale = 0;
  let restored = 0;
  for (let seed = 1; seed <= 120; seed++) {
    const r = random(seed);
    const { pick } = r;
    const mem = memory();
    const setup = tab(mem);
    await setup.load();
    await setup.save(withHistory());
    // Each file's writes, in order, by the reading each came from: a
    // reading is a tab's load or take-in of the file, and what it typed.
    const writes = new Map();
    const reading = new WeakMap();
    const from = new Map();
    // A restored file's reading, and the one it replaced in its tab: a
    // restore may write over what that tab wrote, and nothing else.
    const parent = new Map();
    /** A reading and those it replaced. */
    const mine = (by) => {
      const all = new Set();
      for (let x = by; x !== undefined; x = parent.get(x)) all.add(x);
      return all;
    };
    let readings = 0;
    const read = (d) => {
      const id = ++readings;
      from.set(id, (writes.get(d.id) ?? []).length);
      reading.set(d, id);
      return d;
    };
    const stored = () =>
      new Map(
        [...mem.map]
          .filter(([k]) => R.parseKey(k)?.kind === "body")
          .map(([, v]) => [v.id, v.markdown]),
      );
    const open = async () => {
      const storage = tab(mem);
      let w;
      w = await storage.load();
      w.docs.forEach(read);
      // Each file's latest reading in this tab.
      const latest = new Map(w.docs.map((d) => [d.id, reading.get(d)]));
      return { storage, w, seen: [w], latest };
    };
    const tabs = [await open(), await open(), await open()];
    let folders = tabs[0].w.folders;
    const maker = new Map();
    let n = 0;
    for (let step = 0; step < 40; step++) {
      const t = pick(tabs);
      const doc = pick(t.w.docs);
      const type = (d) => {
        const typed = { ...d, markdown: `${d.markdown} ${++n}` };
        reading.set(typed, reading.get(d));
        return typed;
      };
      const put = (w, d) => ({
        ...w,
        docs: w.docs.map((x) => (x.id === d.id ? d : x)),
      });
      /** `doc` changed by `f`, in the same reading. */
      const change = (f) => {
        const changed = f(doc);
        reading.set(changed, reading.get(doc));
        return put(t.w, changed);
      };
      const roll = r.int(1000) / 1000;
      let next;
      let stale = false;
      let restoring = false;
      if (roll < 0.4) next = put(t.w, type(doc));
      else if (roll < 0.45) {
        // A version restored: its text, saved with the workspace.
        if (!doc.revisions?.length) continue;
        next = change((d) =>
          workspaceSave({
            ...d,
            markdown: `${d.revisions[0].markdown} ${++n}`,
          }),
        );
      } else if (roll < 0.55) {
        // A handler holding a file from an earlier render puts it back.
        const old = pick(t.seen).docs.find((d) => d.id === doc.id);
        if (!old) continue;
        next = put(t.w, type(old));
        stale = reading.get(old) !== reading.get(doc);
      } else if (roll < 0.62) {
        // A handler holding the workspace of an earlier render changes it.
        const old = pick(t.seen);
        next = { ...old, folders: [...old.folders, `F${++n}`] };
        stale = old !== t.w;
      } else if (roll < 0.67)
        next = { ...t.w, folders: [...t.w.folders, `F${++n}`] };
      else if (roll < 0.72) {
        const added = read(makeDoc(`New ${++n}`, "", `New ${n}.`));
        t.latest.set(added.id, reading.get(added));
        next = { ...t.w, docs: [...t.w.docs, added] };
      } else if (roll < 0.76) {
        if (t.w.docs.length < 2) continue;
        const docs = t.w.docs.filter((d) => d !== doc);
        next = {
          ...t.w,
          docs,
          activeId: t.w.activeId === doc.id ? docs[0].id : t.w.activeId,
        };
      } else if (roll < 0.81)
        // A file chosen in the files panel, which may be behind.
        next = { ...t.w, activeId: doc.id };
      else if (roll < 0.84) next = change((d) => ({ ...d, title: `T${++n}` }));
      else if (roll < 0.87) {
        if (!doc.revisions?.length) continue;
        next = change((d) => ({
          ...d,
          revisions: d.revisions.map((v, k) =>
            k === 0 ? { ...v, name: `N${++n}` } : v,
          ),
        }));
      } else if (roll < 0.9) {
        if (!doc.revisions?.length) continue;
        next = change((d) => ({ ...d, revisions: d.revisions.slice(0, -1) }));
      } else if (roll < 0.95) {
        // A backup made earlier in this tab, restored.
        next = validateWorkspace(JSON.parse(JSON.stringify(pick(t.seen))));
        for (const d of next.docs) {
          const was = t.latest.get(d.id);
          read(d);
          if (was !== undefined) {
            parent.set(reading.get(d), was);
            from.set(reading.get(d), from.get(was));
          }
          t.latest.set(d.id, reading.get(d));
        }
        t.storage.restoring(next);
        restoring = true;
      } else {
        tabs[tabs.indexOf(t)] = await open();
        continue;
      }
      const before = stored();
      let refused = false;
      try {
        await t.storage.save(next);
      } catch (e) {
        assert.equal(
          e.message,
          S.SAVED_ELSEWHERE,
          `seed ${seed}: ${e.message}`,
        );
        refused = true;
      }
      for (const [id, text] of stored()) {
        if (before.get(id) === text) continue;
        const d = next.docs.find((x) => x.id === id);
        assert.equal(text, d?.markdown, `seed ${seed}: a text no save held`);
        const list = writes.get(id) ?? [];
        const by = reading.get(d);
        // Since the reading began, only that reading wrote the file (or,
        // for a restore, the readings it replaced).
        assert.ok(
          list.slice(from.get(by)).every((x) => mine(by).has(x)),
          `seed ${seed} step ${step}: ${id} saved over another tab's text`,
        );
        writes.set(id, [...list, by]);
        accepted++;
      }
      if (refused && stale) refusedStale++;
      if (restoring && !refused) restored++;
      // A tab's stale handler may drop a folder that tab made, as it
      // could before records; never one another tab made. What is stored
      // opens.
      const now = await tab(mem).load();
      for (const f of now.folders)
        if (!folders.includes(f)) maker.set(f, t.storage);
      assert.ok(
        folders.every(
          (f) => now.folders.includes(f) || maker.get(f) === t.storage,
        ),
        `seed ${seed} step ${step}: a folder another tab made is lost`,
      );
      folders = now.folders;
      t.w = next;
      t.seen = [...t.seen.slice(-4), next];
    }
  }
  // The model saved, and refused stale writing: it tested something.
  assert.ok(accepted > 600, `${accepted} saves`);
  assert.ok(refusedStale > 100, `${refusedStale} stale refused`);
  assert.ok(restored > 20, `${restored} restores saved`);
});

test("naming a version keeps the file's text current: typing after it saves", async () => {
  const mem = memory();
  const a = tab(mem);
  await a.load();
  await a.save(withHistory());
  const b = tab(mem);
  const wb = await b.load();
  const i = wb.docs.findIndex((d) => d.revisions?.length);
  const named = {
    ...wb,
    docs: wb.docs.map((d, n) =>
      n === i
        ? {
            ...d,
            revisions: d.revisions.map((r, k) =>
              k === 0 ? { ...r, name: "Plan" } : r,
            ),
          }
        : d,
    ),
  };
  await b.save(named);
  await b.save(edit(named, "more", i));
  const again = await tab(mem).load();
  assert.equal(again.docs[i].revisions[0].name, "Plan");
  assert.ok(again.docs[i].markdown.endsWith(" more"));
});

test("a restore whose save fails is still a restore when saved again", async () => {
  const mem = memory();
  const a = tab(mem);
  await a.load();
  await a.save(withHistory());
  const b = tab(mem);
  const w = await b.load();
  const backup = validateWorkspace(
    JSON.parse(JSON.stringify(edit(w, "restored"))),
  );
  b.restoring(backup);
  mem.fail = () => true;
  await assert.rejects(b.save(backup));
  mem.fail = null;
  await b.save(backup);
  const again = await tab(mem).load();
  assert.ok(again.docs[0].markdown.endsWith(" restored"));
});

test("a save of the writing from before a restore, made while it is under way, leaves the restore to its own save", async () => {
  const mem = memory();
  const a = tab(mem);
  await a.load();
  await a.save(withHistory());
  const b = tab(mem);
  const w = await b.load();
  const backup = validateWorkspace(
    JSON.parse(JSON.stringify(edit(w, "restored"))),
  );
  b.restoring(backup);
  // Typing that landed before the restore saves as typing…
  await b.save(edit(w, "typed"));
  // …and the restore, saved next, is still one; typing after it saves.
  await b.save(backup);
  const after = edit(backup, "more");
  await b.save(after);
  const again = await tab(mem).load();
  assert.ok(again.docs[0].markdown.endsWith(" restored more"));
  // A file held from before the restore isn't saved over it.
  await assert.rejects(
    b.save({
      ...after,
      docs: [edit(w, "stale").docs[0], ...after.docs.slice(1)],
    }),
    (e) => e.message === S.SAVED_ELSEWHERE,
  );
  assert.ok(
    (await tab(mem).load()).docs[0].markdown.endsWith(" restored more"),
  );
});

/** Two tabs open on writing with a named version, `a` and `b`. */
async function twoTabs() {
  const mem = memory();
  const first = tab(mem);
  await first.load();
  await first.save(withHistory());
  const a = tab(mem);
  const b = tab(mem);
  return { mem, a, b, wa: await a.load(), wb: await b.load() };
}
const refusedHere = (e) => e.message === S.SAVED_ELSEWHERE;
const chapter = (w) => w.docs.findIndex((d) => d.title === "Chapter");

test("a restore in a tab that hasn't read another tab's typing is refused, and stores nothing", async () => {
  const { mem, a, b, wa, wb } = await twoTabs();
  await b.save(edit(wb, "typed in b", chapter(wb)));
  const backup = validateWorkspace(
    JSON.parse(JSON.stringify(edit(wa, "backup", chapter(wa)))),
  );
  a.restoring(backup);
  const dump = mem.dump();
  await assert.rejects(a.save(backup), refusedHere);
  assert.equal(mem.dump(), dump);
});

test("opening a file another tab deleted writes nothing the writing can't open with", async () => {
  const { a, b, wa, wb, mem } = await twoTabs();
  const notes = wb.docs.find((d) => d.title === "Notes");
  await b.save({ ...wb, docs: wb.docs.filter((d) => d !== notes) });
  await a.save({ ...wa, activeId: notes.id }).catch(() => {});
  const w = await tab(mem).load();
  assert.ok(w.docs.some((d) => d.id === w.activeId));
});

test("renaming a file in a tab behind on its versions brings back none another tab deleted", async () => {
  const { a, b, wa, wb, mem } = await twoTabs();
  const i = chapter(wb);
  const unnamed = {
    ...wb,
    docs: wb.docs.map((d, n) =>
      n === i
        ? {
            ...d,
            revisions: d.revisions.map(({ name: _, ...r }) => r),
          }
        : d,
    ),
  };
  await b.save(unnamed);
  await b.save({
    ...unnamed,
    docs: unnamed.docs.map((d, n) =>
      n === i ? { ...d, revisions: d.revisions.slice(0, 1) } : d,
    ),
  });
  await assert.rejects(
    a.save({
      ...wa,
      docs: wa.docs.map((d, n) =>
        n === chapter(wa) ? { ...d, title: "Renamed" } : d,
      ),
    }),
    refusedHere,
  );
  const w = await tab(mem).load();
  assert.equal(w.docs[chapter(w)].revisions.length, 1);
});

test("naming a version in a tab behind on the workspace is refused", async () => {
  const { a, b, wa, wb, mem } = await twoTabs();
  await a.save({ ...wa, folders: [...wa.folders, "Later"] });
  const i = chapter(wb);
  const dump = mem.dump();
  await assert.rejects(
    b.save({
      ...wb,
      docs: wb.docs.map((d, n) =>
        n === i
          ? {
              ...d,
              revisions: [
                ...d.revisions,
                { id: "v3", markdown: d.markdown, at: at(3), name: "Mine" },
              ],
            }
          : d,
      ),
    }),
    refusedHere,
  );
  assert.equal(mem.dump(), dump);
});

test("a restore of another workspace counts no day's words twice", async () => {
  const mem = memory();
  const first = tab(mem);
  await first.load();
  const w0 = withHistory();
  w0.goals.days["2026-11-30"] = { words: 3, goal: 300 };
  await first.save(w0);
  const a = tab(mem);
  const w = await a.load();
  assert.equal(w.goals.days["2026-11-30"].words, 3);
  const backup = validateWorkspace(
    JSON.parse(JSON.stringify({ ...w, id: "another-workspace" })),
  );
  a.restoring(backup);
  await a.save(backup);
  const again = await tab(mem).load();
  assert.equal(again.id, "another-workspace");
  assert.equal(again.goals.days["2026-11-30"].words, 3);
});

test("a file with no read mark, its text stored, isn't saved", async () => {
  const { a, wa, mem } = await twoTabs();
  const i = chapter(wa);
  const copy = JSON.parse(JSON.stringify(edit(wa, "unmarked", i).docs[i]));
  const dump = mem.dump();
  await assert.rejects(
    a.save({ ...wa, docs: wa.docs.map((d, n) => (n === i ? copy : d)) }),
    refusedHere,
  );
  assert.equal(mem.dump(), dump);
});

// A file from the trash has no mark: `bringBack` puts it in as it was read.
const { bringBack } = await loadTs("core/bringBack.ts");
const { checkTrashed } = await loadTs("workspace.ts");
/** Brings `doc` back; `during` runs as soon as it is in the writing, before it
 *  is saved. */
async function backFromTrash(session, doc, during = () => {}) {
  const has = () => session.get().docs.some((d) => d.id === doc.id);
  const back = bringBack(doc.id, {
    session,
    trash: {
      read: async () => ({ id: doc.id, doc: clone(doc) }),
      remove: async () => {},
    },
    check: checkTrashed,
    makeDoc,
  });
  while (!has()) await Promise.resolve();
  during();
  return back;
}
const remove = (session, id) =>
  session.set((w) => ({ ...w, docs: w.docs.filter((d) => d.id !== id) }));
const typeIn = (session, id, text) =>
  session.set((w) => ({
    ...w,
    docs: w.docs.map((d) =>
      d.id === id ? { ...d, markdown: `${d.markdown} ${text}` } : d,
    ),
  }));
const savedIn = async (mem, id) =>
  (await tab(mem).load()).docs.find((d) => d.id === id)?.markdown;

test("typed in a file while it is brought back from the trash: it is saved, and so is what comes later", async () => {
  const { mem, a, b, storageA, storageB } = await twoSessions();
  // The other tab saved and was taken over: files are read a second time.
  type(b, "in b", chapter(b.get()));
  assert.equal(await b.save(), true);
  assert.equal(await a.adopt(storageA.newer), "adopted");
  const doc = { ...a.get().docs[chapter(a.get())] };
  const { id, markdown } = doc;
  // Brought back, deleted and brought back again.
  for (let i = 0; i < 2; i++) {
    remove(a, id);
    assert.equal(await a.save(), true);
    await backFromTrash(a, doc, () => typeIn(a, id, `during ${i}`));
    assert.equal(await a.save(), true);
    typeIn(a, id, "after");
    assert.equal(await a.save(), true);
    assert.equal(await savedIn(mem, id), `${markdown} during ${i} after`);
  }
  // Folders go on being saved, too, and the other tab goes on with it.
  a.set((w) => ({ ...w, folders: [...w.folders, "Added later"] }));
  assert.equal(await a.save(), true);
  assert.equal(await b.adopt(storageB.newer), "adopted");
  typeIn(b, id, "in b");
  assert.equal(await b.save(), true);
  assert.match(await savedIn(mem, id), / during 1 after in b$/);
});

test("typed in a brought back file during its first save and again during the second: the third is saved", async () => {
  const { mem, a } = await twoSessions();
  const doc = { ...a.get().docs[chapter(a.get())] };
  const { id, markdown } = doc;
  remove(a, id);
  assert.equal(await a.save(), true);
  await backFromTrash(a, doc, () => typeIn(a, id, "one"));
  // Made from a copy without a mark, as the second save isn't done either.
  const second = a.save();
  typeIn(a, id, "two");
  assert.equal(await second, true);
  assert.equal(await a.save(), true);
  assert.equal(await savedIn(mem, id), `${markdown} one two`);
});

test("a file brought back and typed in during its save: what another tab saved in it meanwhile is protected", async () => {
  const { mem, a, b, storageB } = await twoSessions();
  const doc = { ...a.get().docs[chapter(a.get())] };
  const { id } = doc;
  remove(a, id);
  assert.equal(await a.save(), true);
  await backFromTrash(a, doc);
  const held = a.get();
  assert.equal(await b.adopt(storageB.newer), "adopted");
  typeIn(b, id, "in b");
  assert.equal(await b.save(), true);
  typeIn(a, id, "in a");
  assert.equal(await a.save(), false);
  assert.equal(a.saveFailure(), S.SAVED_ELSEWHERE);
  assert.match(await savedIn(mem, id), / in b$/);
  // Folders of another tab, likewise.
  b.set((w) => ({ ...w, folders: [...w.folders, "Of b"] }));
  assert.equal(await b.save(), true);
  a.set({ ...held, folders: [...held.folders, "Of a"] });
  assert.equal(await a.save(), false);
  const { folders } = await tab(mem).load();
  assert.ok(folders.includes("Of b") && !folders.includes("Of a"));
});

test("that a file was stored here first is over once it is read again, restored or gone", async () => {
  const { mem, a, b, storageA, storageB } = await twoSessions();
  const doc = clone(a.get().docs[chapter(a.get())]);
  const { id } = doc;
  remove(a, id);
  assert.equal(await a.save(), true);
  await backFromTrash(a, doc);
  const stale = () => ({
    ...a.get(),
    docs: a
      .get()
      .docs.map((d) =>
        d.id === id ? { ...clone(doc), markdown: "stale" } : d,
      ),
  });
  // Read again, as another tab saved something.
  assert.equal(await b.adopt(storageB.newer), "adopted");
  typeIn(b, id, "in b");
  assert.equal(await b.save(), true);
  assert.equal(await a.adopt(storageA.newer), "adopted");
  await assert.rejects(storageA.save(stale()), refusedHere);
  // Brought back once more, and then a backup is restored.
  remove(a, id);
  assert.equal(await a.save(), true);
  await backFromTrash(a, doc, () => typeIn(a, id, "during"));
  assert.equal(await a.save(), true);
  const backup = validateWorkspace(JSON.parse(JSON.stringify(a.get())));
  storageA.restoring(backup);
  a.set(backup);
  assert.equal(await a.save(), true);
  await assert.rejects(storageA.save(stale()), refusedHere);
  // After the restore it can be brought back and typed in again.
  remove(a, id);
  assert.equal(await a.save(), true);
  await backFromTrash(a, doc, () => typeIn(a, id, "anew"));
  assert.equal(await a.save(), true);
  typeIn(a, id, "and on");
  assert.equal(await a.save(), true);
  assert.match(await savedIn(mem, id), / anew and on$/);
});

test("brought back here just after another tab did: the save is refused, and once the other's is taken over, only what is written on that is saved", async () => {
  const { mem, a, b, storageA, storageB } = await twoSessions();
  const doc = clone(a.get().docs[chapter(a.get())]);
  const { id } = doc;
  remove(a, id);
  assert.equal(await a.save(), true);
  assert.equal(await b.adopt(storageB.newer), "adopted");
  await backFromTrash(b, doc, () => typeIn(b, id, "in b"));
  assert.equal(await b.save(), true);
  await assert.rejects(backFromTrash(a, doc));
  assert.equal(a.unsaved(), true);
  const stale = clone(doc);
  // Taken over by hand: the session waits until nothing here is unsaved.
  const newer = await storageA.newer();
  a.set(newer(a.get()));
  const docs = a.get().docs.map((d) => (d.id === id ? stale : d));
  await assert.rejects(storageA.save({ ...a.get(), docs }), refusedHere);
  typeIn(a, id, "in a");
  assert.equal(await a.save(), true);
  assert.match(await savedIn(mem, id), / in b in a$/);
});

test("only a file stored first from a copy without a mark takes such copies", async () => {
  const { a, storageA } = await twoSessions();
  const doc = a.get().docs[chapter(a.get())];
  const { id } = doc;
  const changed = (text, from = doc) => ({
    ...a.get(),
    docs: a
      .get()
      .docs.map((d) => (d.id === from.id ? { ...clone(from), ...text } : d)),
  });
  const stale = { markdown: "stale" };
  // Unchanged, one passes, and the next is refused all the same.
  await storageA.save(changed({}));
  await assert.rejects(storageA.save(changed(stale)), refusedHere);
  // A new file has a mark.
  const made = makeDoc("Made here");
  a.set((w) => ({ ...w, docs: [...w.docs, made] }));
  assert.equal(await a.save(), true);
  await assert.rejects(storageA.save(changed(stale, made)), refusedHere);
  // So has one that comes back as the tab knew it, after it was brought back
  // from the trash and deleted.
  remove(a, id);
  assert.equal(await a.save(), true);
  await backFromTrash(a, clone(doc));
  const known = a.get().docs.find((d) => d.id === id);
  remove(a, id);
  assert.equal(await a.save(), true);
  a.set((w) => ({ ...w, docs: [...w.docs, known] }));
  assert.equal(await a.save(), true);
  await assert.rejects(storageA.save(changed(stale)), refusedHere);
});

test("after another tab restores another workspace, this tab's typing saves are refused and the restore stays", async () => {
  const { a, b, wa, wb, mem } = await twoTabs();
  const backup = validateWorkspace(
    JSON.parse(JSON.stringify({ ...wb, id: "restored-workspace" })),
  );
  b.restoring(backup);
  await b.save(backup);
  const other = wa.docs.find((d) => d.id !== wa.activeId);
  await assert.rejects(a.save({ ...wa, activeId: other.id }), refusedHere);
  await assert.rejects(a.save(edit(wa, "late", chapter(wa))), refusedHere);
  assert.equal((await tab(mem).load()).id, "restored-workspace");
});

test("while a restore is asked for, a file held from before an earlier restore is still refused", async () => {
  const { b, wb, mem } = await twoTabs();
  const i = chapter(wb);
  const old = wb.docs[i];
  const first = validateWorkspace(
    JSON.parse(JSON.stringify(edit(wb, "first restore", i))),
  );
  b.restoring(first);
  await b.save(first);
  b.restoring(
    validateWorkspace(JSON.parse(JSON.stringify(edit(first, "again", i)))),
  );
  await assert.rejects(
    b.save({
      ...first,
      docs: first.docs.map((d, n) =>
        n === i ? { ...old, markdown: `${old.markdown} stale` } : d,
      ),
    }),
    refusedHere,
  );
  const w = await tab(mem).load();
  assert.ok(w.docs[chapter(w)].markdown.endsWith(" first restore"));
});

test("a file refused here stays unsaved: saving it again is refused again", async () => {
  const { a, b, wa, wb, mem } = await twoTabs();
  await a.save(edit(wa, "typed in a", chapter(wa)));
  const mine = edit(wb, "typed in b", chapter(wb));
  await assert.rejects(b.save(mine), refusedHere);
  await assert.rejects(b.save(mine), refusedHere);
  const w = await tab(mem).load();
  assert.ok(w.docs[chapter(w)].markdown.endsWith(" typed in a"));
});

test("a restore gives every file it covers a new revision: a tab typing in one it left as it was is refused", async () => {
  const { a, b, wa, wb, mem } = await twoTabs();
  const notes = wa.docs.findIndex((d) => d.title === "Notes");
  await a.save(edit(wa, "typed in a", notes));
  const shown = edit(wa, "typed in a", notes);
  const backup = validateWorkspace(JSON.parse(JSON.stringify(shown)));
  a.restoring(backup);
  await a.save(backup);
  await assert.rejects(
    b.save(edit(wb, "typed in b", chapter(wb))),
    refusedHere,
  );
  const w = await tab(mem).load();
  assert.equal(w.docs[chapter(w)].markdown, wb.docs[chapter(wb)].markdown);
});

test("restoring a version in a tab behind on the workspace is refused, even with no version named", async () => {
  const { a, b, wa, wb, mem } = await twoTabs();
  await a.save({ ...wa, folders: [...wa.folders, "Later"] });
  const i = chapter(wb);
  const d = wb.docs[i];
  const dump = mem.dump();
  await assert.rejects(
    b.save({
      ...wb,
      docs: wb.docs.map((x, n) =>
        n === i
          ? workspaceSave({ ...d, markdown: d.revisions[0].markdown })
          : x,
      ),
    }),
    refusedHere,
  );
  assert.equal(mem.dump(), dump);
});

test("a workspace save keeps another tab's choice of file to open while it is there", async () => {
  const { a, b, wa, wb, mem } = await twoTabs();
  const notes = wb.docs.find((d) => d.title === "Notes");
  await b.save({ ...wb, activeId: notes.id });
  await a.save({ ...wa, folders: [...wa.folders, "Later"] });
  assert.equal((await tab(mem).load()).activeId, notes.id);
});

test("renaming a file in a tab behind on its unnamed versions brings back none another tab deleted", async () => {
  const { a, b, wa, wb, mem } = await twoTabs();
  const i = chapter(wb);
  await b.save({
    ...wb,
    docs: wb.docs.map((d, n) =>
      n === i ? { ...d, revisions: d.revisions.filter((r) => r.name) } : d,
    ),
  });
  await a
    .save({
      ...wa,
      docs: wa.docs.map((d, n) =>
        n === chapter(wa) ? { ...d, title: "Renamed" } : d,
      ),
    })
    .catch(() => {});
  const w = await tab(mem).load();
  const id = wb.docs[i].id;
  assert.deepEqual(
    w.docs.find((d) => d.id === id).revisions.map((r) => r.id),
    ["v2"],
  );
});

test("a tab is told when the file it shows, and only that, was saved in another tab", async () => {
  const { a, b, wa, wb } = await twoTabs();
  await a.save(edit(wa, "typed in a", chapter(wa)));
  const notes = wb.docs.find((d) => d.title === "Notes");
  assert.equal(await b.savedElsewhere(wb.docs[chapter(wb)].id), true);
  assert.equal(await b.savedElsewhere(notes.id), false);
  assert.equal(await b.savedElsewhere(), false);
});

// The desktop app: what it stored before is in its files, outside the
// database. Here a second store stands for the files.
const desktopTab = (mem, files, reads = { n: 0 }) => {
  const before = beforeBackend(files);
  return S.createStorage(
    recordsBackend(
      mem.transact,
      validateWorkspace,
      { ...before, read: () => (reads.n++, before.read()) },
      true,
    ),
    validateWorkspace,
  );
};

test("the desktop's files move once, whole, into an empty database; the files stay as they were", async () => {
  const w = withHistory();
  const files = await storedBefore(w);
  const kept = files.dump();
  const mem = memory();
  const reads = { n: 0 };
  same(await desktopTab(mem, files, reads).load(), normalV1(w));
  assert.equal(files.dump(), kept, "the files are untouched");
  assert.equal(mem.written.length, 1, "one transaction");
  assert.equal(mem.map.get(R.FORMAT_KEY).format, R.FORMAT);
  assert.equal(mem.map.has(MOVED_KEY), false);
  assert.equal(mem.map.has(S.WORKSPACE_KEY), false);
  const scope = mem.map.get(R.FORMAT_KEY).scope;
  assert.ok(mem.map.has(R.keys.version(scope, w.docs[1].id, "v2")));
  // From now on the records are the writing: the files aren't read again,
  // and a save leaves them as they are.
  const again = desktopTab(mem, files, reads);
  const opened = await again.load();
  assert.equal(reads.n, 1);
  const edited = edit(opened, "Typed after the move.");
  await again.save(edited);
  same(await desktopTab(mem, files).load(), normalV1(edited));
  assert.equal(files.dump(), kept);
});

test("a desktop move cut short writes nothing; the writing saves to the files, and the next start moves it", async () => {
  const w = withHistory();
  const files = await storedBefore(w);
  const mem = memory();
  mem.fail = () => true;
  const s = desktopTab(mem, files);
  const opened = await s.load();
  same(opened, normalV1(w));
  assert.equal(mem.map.size, 0, "the move wrote nothing");
  mem.fail = null;
  const edited = edit(opened, "Edited while the move couldn't be made.");
  await s.save(edited);
  assert.equal(mem.map.size, 0, "saved as before, in the files");
  same(await desktopTab(memory(), files).load(), normalV1(edited));
  same(await desktopTab(mem, files).load(), normalV1(edited), "and moved");
  assert.equal(mem.map.get(R.FORMAT_KEY).format, R.FORMAT);
});

test("desktop files whose history can't be read aren't moved, and open as before", async () => {
  const w = withHistory();
  const files = await storedBefore(w);
  const ref = S.referencedRefs(files.map.get(S.WORKSPACE_KEY))[0];
  files.map.set(S.HISTORY_PREFIX + ref, { version: 1, docId: "someone else" });
  const mem = memory();
  await assert.rejects(desktopTab(mem, files).load());
  assert.equal(mem.map.size, 0);
});

test("a new desktop install, with no files, starts empty and saves records", async () => {
  const mem = memory();
  const s = desktopTab(mem, memory());
  assert.equal(await s.load(), null);
  await s.save(initialWorkspace(false));
  assert.equal(mem.map.get(R.FORMAT_KEY).format, R.FORMAT);
});

// Taking over what another tab saved: `Session.adopt` over `newer`.
const { createSession } = await loadTs("core/session.ts");
const { trackWriting, dayKey } = await loadTs("goals.ts");

/** Two tabs as the app has them, each with a session, everything saved. */
async function twoSessions() {
  const tabs = await twoTabs();
  const open = async (storage, w) => {
    const session = createSession({
      track: trackWriting,
      save: (w) => storage.save(w),
      slow: () => new Promise(() => {}),
    });
    session.set(w);
    assert.equal(await session.save(), true);
    return session;
  };
  return {
    ...tabs,
    a: await open(tabs.a, tabs.wa),
    b: await open(tabs.b, tabs.wb),
    storageA: tabs.a,
    storageB: tabs.b,
  };
}
const type = (session, text, i) => session.set((w) => edit(w, text, i));
const textOf = (w, i = chapter(w)) => w.docs[i].markdown;
const words = (w) => w.goals?.days?.[dayKey(new Date())]?.words ?? 0;

test("a tab with nothing unsaved takes over another's text and folders, and both go on saving", async () => {
  const { mem, a, b, storageA, storageB } = await twoSessions();
  type(a, "typed in a", chapter(a.get()));
  a.set((w) => ({ ...w, folders: [...w.folders, "Later"] }));
  assert.equal(await a.save(), true);
  assert.equal(await b.adopt(storageB.newer), "adopted");
  assert.ok(textOf(b.get()).endsWith(" typed in a"));
  assert.ok(b.get().folders.includes("Later"));
  assert.equal(b.unsaved(), false);
  // Saving it again, as the app does after every change, writes nothing.
  const dump = mem.dump();
  assert.equal(await b.save(), true);
  assert.equal(mem.dump(), dump);
  assert.equal(await b.adopt(storageB.newer), "current");
  // Text and the workspace both save, and go back the other way.
  type(b, "then in b", chapter(b.get()));
  b.set((w) => ({ ...w, folders: [...w.folders, "Last"] }));
  assert.equal(await b.save(), true);
  assert.equal(await a.adopt(storageA.newer), "adopted");
  type(a, "and a", chapter(a.get()));
  assert.equal(await a.save(), true);
  const w = await tab(mem).load();
  assert.ok(textOf(w).endsWith(" typed in a then in b and a"));
  assert.ok(w.folders.includes("Last"));
});

test("text saved in a file the other tab doesn't show is taken over too", async () => {
  const { a, b, storageB } = await twoSessions();
  const notes = b.get().docs.findIndex((d) => d.title === "Notes");
  type(a, "typed in a", notes);
  await a.save();
  assert.equal(await b.adopt(storageB.newer), "adopted");
  type(b, "typed in b", notes);
  assert.equal(await b.save(), true);
});

for (const [how, act] of [
  ["applied", (b) => type(b, "typed here", chapter(b.get()))],
  ["still held", (b) => b.hold(() => {})],
  [
    "held back by Settings or still being heard",
    (b) =>
      b.beforeFinish(
        () => {},
        () => true,
      ),
  ],
])
  test(`typing during a take-over (${how}) stops it, and changes nothing the tab knows`, async () => {
    const { mem, a, b, storageB } = await twoSessions();
    type(a, "typed in a", chapter(a.get()));
    await a.save();
    const dump = mem.dump();
    let mine;
    const result = await b.adopt(async () => {
      const newer = await storageB.newer();
      act(b);
      mine = b.get();
      return newer;
    });
    assert.equal(result, "later");
    assert.equal(b.get(), mine);
    // Its typing is protected as before: refused, and nothing written over.
    type(b, "more", chapter(b.get()));
    assert.equal(await b.save(), false);
    assert.equal(b.saveFailure(), S.SAVED_ELSEWHERE);
    assert.equal(mem.dump(), dump);
    assert.ok(textOf(b.get()).endsWith(" more"));
  });

test("a take-over waits for the save under way, and one asked for meanwhile goes first", async () => {
  const { a, b, storageB } = await twoSessions();
  const notes = b.get().docs.findIndex((d) => d.title === "Notes");
  type(a, "typed in a", chapter(a.get()));
  await a.save();
  type(b, "typed in b", notes);
  const saving = b.save();
  assert.equal(await b.adopt(storageB.newer), "adopted");
  assert.equal(await saving, true);
  assert.ok(textOf(b.get(), notes).endsWith(" typed in b"));
  assert.ok(textOf(b.get()).endsWith(" typed in a"));

  // A save asked for during the read holds the writing from before it: were
  // it to follow the take-over, it would put the old folders back.
  const { a: c, b: d, storageB: storageD, mem: other } = await twoSessions();
  c.set((w) => ({ ...w, folders: [...w.folders, "Later"] }));
  await c.save();
  let again;
  const result = await d.adopt(async () => {
    const newer = await storageD.newer();
    again = d.save();
    return newer;
  });
  assert.equal(result, "later");
  await again;
  assert.ok((await tab(other).load()).folders.includes("Later"));
  assert.equal(await d.adopt(storageD.newer), "adopted");
  assert.ok(d.get().folders.includes("Later"));
});

test("a save that failed keeps the writing here: nothing is taken over it", async () => {
  const { a, b, storageB } = await twoSessions();
  type(a, "typed in a", chapter(a.get()));
  await a.save();
  type(b, "typed in b", chapter(b.get()));
  const mine = b.get();
  assert.equal(await b.save(), false);
  assert.equal(await b.adopt(storageB.newer), "later");
  assert.equal(b.get(), mine);
});

test("a read that fails, or finds damage or a newer version's writing, changes nothing; the next one works", async () => {
  const { mem, a, b, storageB } = await twoSessions();
  type(a, "typed in a", chapter(a.get()));
  a.set((w) => ({ ...w, folders: [...w.folders, "Later"] }));
  await a.save();
  const mine = b.get();
  const format = mem.map.get(R.FORMAT_KEY);
  const body = R.keys.body(format.scope, mine.docs[chapter(mine)].id);
  const node = R.keys.node(format.scope, mine.docs[chapter(mine)].id);
  const kept = { body: mem.map.get(body), node: mem.map.get(node) };
  const fails = async () => {
    const dump = mem.dump();
    await assert.rejects(b.adopt(storageB.newer));
    assert.equal(b.get(), mine);
    assert.equal(b.unsaved(), false);
    // Still behind: it can't save over what it hasn't read.
    await assert.rejects(
      storageB.save({ ...mine, folders: [...mine.folders, "Mine"] }),
    );
    assert.equal(mem.dump(), dump);
  };
  await assert.rejects(
    b.adopt(async () => {
      await storageB.newer();
      throw new Error("cut short");
    }),
  );
  assert.equal(b.get(), mine);
  mem.map.delete(node);
  await fails();
  mem.map.set(node, kept.node);
  mem.map.set(R.FORMAT_KEY, { ...format, format: R.FORMAT + 1 });
  await fails();
  mem.map.set(R.FORMAT_KEY, format);
  assert.equal(await b.adopt(storageB.newer), "adopted");
  type(b, "typed in b", chapter(b.get()));
  assert.equal(await b.save(), true);
});

test("a restore in the other tab is taken over, whatever workspace it restores, and writing from before it stays refused", async () => {
  for (const id of [undefined, "restored-workspace"]) {
    const { mem, a, b, storageA, storageB } = await twoSessions();
    const old = b.get();
    const backup = validateWorkspace(
      JSON.parse(
        JSON.stringify({
          ...edit(a.get(), "restored", chapter(a.get())),
          ...(id ? { id } : {}),
        }),
      ),
    );
    storageA.restoring(backup);
    a.set(backup);
    assert.equal(await a.save(), true);
    assert.equal(await b.adopt(storageB.newer), "adopted");
    assert.ok(textOf(b.get()).endsWith(" restored"));
    // A document still held from before it is never saved over it.
    const i = chapter(old);
    await assert.rejects(
      storageB.save({
        ...b.get(),
        docs: b
          .get()
          .docs.map((d, n) =>
            n === i ? { ...old.docs[i], markdown: "stale" } : d,
          ),
      }),
      refusedHere,
    );
    type(b, "typed in b", chapter(b.get()));
    assert.equal(await b.save(), true);
    // And a restore here, after taking one over.
    const next = validateWorkspace(JSON.parse(JSON.stringify(b.get())));
    storageB.restoring(next);
    b.set(next);
    assert.equal(await b.save(), true);
    const w = await tab(mem).load();
    assert.ok(textOf(w).endsWith(" restored typed in b"));
    assert.equal(w.id, id ?? old.id);
  }
});

test("text taken over isn't counted as written, and neither tab's words of today are lost", async () => {
  const { mem, a, b, storageA, storageB } = await twoSessions();
  const at = words(a.get());
  const inOpen = (session, text) =>
    type(
      session,
      text,
      session.get().docs.findIndex((d) => d.id === session.get().activeId),
    );
  inOpen(b, "one two");
  await b.save();
  await a.adopt(storageA.newer);
  assert.equal(words(a.get()), at + 2);
  inOpen(a, "three four five");
  await a.save();
  await b.adopt(storageB.newer);
  assert.equal(words(b.get()), at + 5);
  assert.equal(b.get().goals.session.words, 2, "written in this tab");
  inOpen(b, "six");
  await b.save();
  assert.equal(words(await tab(mem).load()), at + 6);
  assert.equal(b.get().goals.session.words, 3);
});

test("each tab keeps the file it shows; one deleted in the other gives way to another file", async () => {
  const { mem, a, b, storageA, storageB } = await twoSessions();
  const notes = b.get().docs.find((d) => d.title === "Notes").id;
  const essay = b.get().docs[chapter(b.get())].id;
  a.set((w) => ({ ...w, activeId: essay }));
  await a.save();
  b.set((w) => ({ ...w, activeId: notes }));
  await b.save();
  a.set((w) => ({ ...w, folders: [...w.folders, "Later"] }));
  await a.save();
  await b.adopt(storageB.newer);
  assert.equal(b.get().activeId, notes);
  a.set((w) => ({ ...w, docs: w.docs.filter((d) => d.id !== notes) }));
  // A is behind on nothing: B's choice of a file is no newer writing.
  assert.equal(await a.save(), true);
  assert.equal(await b.adopt(storageB.newer), "adopted");
  assert.ok(b.get().docs.some((d) => d.id === b.get().activeId));
  // Taking over never changes which file opens next.
  const dump = mem.dump();
  await b.save();
  assert.equal(mem.dump(), dump);
  assert.equal(await a.adopt(storageA.newer), "current");
});

test("with nothing newer stored, the records aren't read", async () => {
  const { mem, b, storageB } = await twoSessions();
  const reads = mem.rangeReads;
  assert.equal(await b.adopt(storageB.newer), "current");
  assert.equal(mem.rangeReads, reads);
});

// Exchanging the stored writing for one worked out from it, by something
// other than the writer: `Session.exchange`.
const exchange = (session, text, i) => {
  const before = session.get();
  return session.exchange(
    before,
    edit(before, text, i),
    () => true,
    (tell) => tell(),
  );
};

test("an exchange is saved like typing, counts no words, and another tab takes it over; both go on", async () => {
  const { mem, a, b, storageA, storageB } = await twoSessions();
  const i = chapter(a.get());
  const notes = b.get().docs.findIndex((d) => d.title === "Notes");
  // Another tab saved a different file: that stops nothing.
  type(b, "typed in b", notes);
  assert.equal(await b.save(), true);
  const count = words(a.get());
  assert.equal(await exchange(a, "came in", i), true);
  assert.equal(words(a.get()), count);
  assert.equal(await b.adopt(storageB.newer), "adopted");
  assert.ok(textOf(b.get(), i).endsWith(" came in"));
  type(b, "on in b", i);
  assert.equal(await b.save(), true);
  assert.equal(await a.adopt(storageA.newer), "adopted");
  type(a, "on in a", i);
  assert.equal(await a.save(), true);
  const w = await tab(mem).load();
  assert.ok(textOf(w, i).endsWith(" came in on in b on in a"));
  assert.ok(textOf(w, notes).endsWith(" typed in b"));
});

test("an exchange in a file another tab saved meanwhile is refused: that tab's text stays stored, and what is typed here stays here", async () => {
  const { mem, a, b, storageA } = await twoSessions();
  const i = chapter(a.get());
  type(b, "typed in b", i);
  assert.equal(await b.save(), true);
  const dump = mem.dump();
  const done = exchange(a, "came in", i);
  // Before the refusal is known.
  type(a, "typed in a", i);
  assert.equal(await done, false);
  assert.equal(await a.save(), false);
  assert.equal(a.saveFailure(), S.SAVED_ELSEWHERE);
  assert.ok(textOf(a.get(), i).endsWith(" came in typed in a"));
  assert.equal(mem.dump(), dump);
  assert.equal(exchange(a, "again", i), null);
  assert.equal(await a.adopt(storageA.newer), "later");
  // The other tab, and the page opened again, go on with what is stored.
  type(b, "more", i);
  assert.equal(await b.save(), true);
  assert.ok(textOf(await tab(mem).load(), i).endsWith(" typed in b more"));
});

for (const [when, act, result] of [
  [
    "nothing was typed since: the other tab's writing comes in",
    null,
    "adopted",
  ],
  [
    "something was typed since: it stays",
    (a, i) => type(a, "mine", i),
    "later",
  ],
  [
    "typing is held since: it stays",
    (a, i) => void a.hold(() => type(a, "mine", i)),
    "later",
  ],
])
  test(`a new file refused as another tab made a folder, and ${when}`, async () => {
    const { mem, a, b, storageA } = await twoSessions();
    const i = chapter(a.get());
    b.set((w) => ({ ...w, folders: [...w.folders, "Later"] }));
    assert.equal(await b.save(), true);
    const before = a.get();
    const after = {
      ...before,
      docs: [...before.docs, makeDoc("Incoming", "came in")],
    };
    const done = a.exchange(
      before,
      after,
      () => true,
      (tell) => tell(),
    );
    assert.equal(await done, false);
    act?.(a, i);
    assert.equal(await a.adopt(storageA.newer), result);
    a.flush();
    if (act) {
      // As with two tabs both typed in.
      assert.ok(textOf(a.get(), i).endsWith(" mine"));
      assert.equal(await a.save(), false);
      assert.equal(a.saveFailure(), S.SAVED_ELSEWHERE);
      return;
    }
    assert.ok(a.get().folders.includes("Later"));
    assert.ok(!a.get().docs.some((d) => d.title === "Incoming"));
    assert.equal(a.unsaved(), false);
    // It saves again, and the file can come in once more.
    type(a, "a page of mine", i);
    assert.equal(await a.save(), true);
    assert.equal(await exchange(a, "came in", i), true);
    const w = await tab(mem).load();
    assert.ok(textOf(w, i).endsWith(" a page of mine came in"));
    assert.ok(w.folders.includes("Later"));
  });

/** How much is stored now, as `limit` counts it. */
const used = (mem) => [...mem.map.values()].reduce((n, v) => n + size(v), 0);
/** Back to what is stored, if a save had no room: nothing of it was kept. */
const goBack = (session, before) =>
  session.adopt(async () =>
    session.stored() === before ? () => before : null,
  );

test("on a nearly full disk, a sentence typed after an exchange that found no room is saved, once the exchange is taken back", async () => {
  const { mem, a } = await twoSessions();
  const i = chapter(a.get());
  mem.limit = used(mem) + 3000;
  const before = a.get();
  assert.equal(await exchange(a, "x".repeat(20_000), i), false);
  assert.equal(await goBack(a, before), "adopted");
  assert.equal(a.unsaved(), false);
  type(a, "A sentence.", i);
  assert.equal(await a.save(), true);
  const text = textOf(await tab(mem).load(), i);
  assert.ok(text.endsWith(" A sentence."));
  assert.ok(!text.includes("xxx"));
});

test("an exchange isn't taken back over a sentence typed before its save failed, nor if a second save stored it", async () => {
  const { mem, a } = await twoSessions();
  const i = chapter(a.get());
  mem.limit = used(mem) + 3000;
  let before = a.get();
  let done = exchange(a, "x".repeat(20_000), i);
  type(a, "A sentence.", i);
  assert.equal(await done, false);
  assert.equal(await goBack(a, before), "later");
  assert.ok(textOf(a.get(), i).endsWith(" A sentence."));
  // It can't be saved before there is room for both.
  assert.equal(await a.save(), false);
  mem.limit = Infinity;
  assert.equal(await a.save(), true);

  before = a.get();
  mem.limit = 1;
  done = exchange(a, "came in", i);
  const second = a.save();
  assert.equal(await done, false);
  mem.limit = Infinity;
  assert.equal(await goBack(a, before), "current");
  assert.equal(await second, true);
  assert.ok(textOf(a.get(), i).endsWith(" came in"));
});

test("an exchange without room for it changes nothing stored, twice in a row, and is stored once there is room", async () => {
  const { mem, a } = await twoSessions();
  const i = chapter(a.get());
  const dump = mem.dump();
  mem.limit = 1;
  assert.equal(await exchange(a, "came in", i), false);
  assert.equal(exchange(a, "came in", i), null);
  assert.equal(await a.save(), false);
  assert.equal(mem.dump(), dump);
  assert.ok(textOf(a.get(), i).endsWith(" came in"));
  type(a, "typed", i);
  mem.limit = Infinity;
  assert.equal(await a.save(), true);
  assert.ok(textOf(await tab(mem).load(), i).endsWith(" came in typed"));
});

// Batches of sync's: the save that stores one says so (`asBatch`).

/** A batch comes in: text in the file `i`, or what `make` does. */
const comesIn = (session, id, i, make = (w) => edit(w, "came in", i)) => {
  const before = session.get();
  return session.exchange(
    before,
    asBatch(make(before), { set: "keys", id }),
    () => true,
    (tell) => tell(),
  );
};
/** What is stored of it: its id, and whether its text is. */
const batchIn = async (mem) => [
  mem.map.get(BATCH_KEY)?.last.keys,
  textOf(await tab(mem).load()).includes(" came in"),
];

test("a batch and its id are stored together or not at all, whatever is written beside them", async () => {
  const { mem, a, storageA } = await twoSessions();
  const i = chapter(a.get());
  const dump = mem.dump();
  const keys = new Set();
  mem.fail = (key) => void keys.add(key);
  assert.equal(await comesIn(a, "A", i), true);
  mem.fail = null;
  assert.ok(keys.has(BATCH_KEY) && keys.size > 2);
  assert.deepEqual(await batchIn(mem), ["A", true]);
  assert.equal(await storageA.hasBatch("keys", "A"), true);
  // Cut short at each of its keys.
  for (const kind of ["body", "batch", "saveId"]) {
    const { mem, a, storageA } = await twoSessions();
    const before = a.get();
    mem.fail = (key) => key.includes(kind);
    assert.equal(await comesIn(a, "A", chapter(before)), false, kind);
    mem.fail = null;
    assert.equal(mem.map.has(BATCH_KEY), false, kind);
    assert.equal(await goBack(a, before), "adopted");
    assert.equal(await storageA.hasBatch("keys", "A"), false, kind);
    // The page goes on, and the next batch is stored.
    type(a, "typed", chapter(before));
    assert.equal(await a.save(), true, kind);
    assert.deepEqual(await batchIn(mem), [undefined, false], kind);
    assert.equal(await comesIn(a, "B", chapter(before)), true, kind);
    assert.deepEqual(await batchIn(mem), ["B", true], kind);
  }
  assert.notEqual(mem.dump(), dump);
});

test("a batch that isn't saved at first is stored with what is typed on it, and its id with that, once", async () => {
  const H = await loadTs("history.ts");
  const { deleteFile } = await loadTs("core/files.ts");
  const { mem, a, storageA } = await twoSessions();
  const i = chapter(a.get());
  mem.limit = 1;
  assert.equal(await comesIn(a, "A", i), false);
  // All that the writer does on the page, and what the app does by itself.
  type(a, "typed", i);
  const notes = a.get().docs.find((d) => d.title === "Notes").id;
  a.set((w) => deleteFile(w, notes, makeDoc));
  a.set((w) => H.limitHistory({ ...w, folders: [...w.folders, "Later"] }));
  assert.equal(await a.save(), false);
  assert.equal(mem.map.has(BATCH_KEY), false);
  mem.limit = Infinity;
  assert.equal(await a.save(), true);
  assert.deepEqual(await batchIn(mem), ["A", true]);
  // Later saves leave it alone: another batch's stays.
  mem.map.set(BATCH_KEY, { format: 1, last: { keys: "B" } });
  type(a, "more", i);
  assert.equal(await a.save(), true);
  a.set((w) => ({ ...w, folders: [...w.folders, "Last"] }));
  assert.equal(await a.save(), true);
  assert.equal(await storageA.hasBatch("keys", "B"), true);
});

test("whatever is done on the page before a batch is stored, its id is stored with it", async () => {
  const F = await loadTs("core/files.ts");
  const H = await loadTs("history.ts");
  const { withFileBack } = await loadTs("core/bringBack.ts");
  const { applyReplace } = await loadTs("projectReplace.ts");
  const { setScrollFolder } = await loadTs("core/scrollMarks.ts");
  const notes = (w) => w.docs.find((d) => d.title === "Notes");
  const renamed = (w, ...to) => F.planRename(w, notes(w).id, ...to).update(w);
  const ways = {
    typing: (w) =>
      F.patchDoc(w, notes(w).id, (d) => ({ ...d, markdown: "Typed." })),
    "a named version": (w) =>
      F.patchDoc(w, notes(w).id, (d) => ({
        ...d,
        revisions: H.saveNamedVersion(d, "Mine"),
      })),
    "a new file": (w) => F.addFile(w, makeDoc("New", "Book", ""), "Book"),
    "a file from outside": (w) => {
      const entry = { name: "In", folder: "", markdown: "In." };
      return F.addImported(w, [entry], [makeDoc("In", "", "In.")], makeDoc);
    },
    "a file renamed": (w) => renamed(w, "Other"),
    "a file moved": (w) => renamed(w, "Notes", "Ideas"),
    "a file deleted": (w) => F.deleteFile(w, notes(w).id, makeDoc),
    "a file back from Trash": (w) =>
      withFileBack(w, { ...notes(w), id: "back" }, makeDoc).workspace,
    "a new folder": (w) => F.addFolder(w, "", "New").workspace,
    "a folder moved": (w) =>
      F.planMoveFolder(w, "Book", "Ideas/Book").workspace,
    "a folder deleted": (w) => F.deleteFolder(w, "Ideas").workspace,
    "a folder opened as one text": (w) => setScrollFolder(w, "Book", true),
    "replaced in all files": (w) => {
      const { id, markdown } = notes(w);
      const plan = { id, before: markdown, after: "Replaced." };
      return applyReplace(w, [plan], "").workspace;
    },
    "older versions removed": (w) => H.cleanUpHistory(w, 1).workspace,
    "versions thinned out": (w) => H.limitHistory(w, 1),
    settings: (w) => ({ ...w, settings: { ...w.settings, width: 1 } }),
    goals: (w) => ({ ...w, goals: { ...w.goals, daily: 5 } }),
  };
  for (const [what, change] of Object.entries(ways)) {
    const { mem, a } = await twoSessions();
    const i = chapter(a.get());
    mem.limit = 1;
    assert.equal(await comesIn(a, "A", i), false);
    mem.limit = Infinity;
    const before = a.get();
    a.set(change);
    assert.notEqual(a.get(), before, what);
    assert.equal(await a.save(), true, what);
    assert.deepEqual(await batchIn(mem), ["A", true], what);
  }
});

test("a batch that changes no record leaves its id too", async () => {
  const { mem, a } = await twoSessions();
  assert.equal(await comesIn(a, "A", 0, (w) => ({ ...w })), true);
  assert.equal(mem.map.get(BATCH_KEY).last.keys, "A");
});

test("another tab takes over a batch and finds its id; a tab that is behind is never told anything", async () => {
  const { a, b, storageB } = await twoSessions();
  const i = chapter(a.get());
  assert.equal(await comesIn(a, "A", i), true);
  await assert.rejects(storageB.hasBatch("keys", "A"), {
    message: S.SAVED_ELSEWHERE,
  });
  await assert.rejects(storageB.hasBatch("keys", "B"), {
    message: S.SAVED_ELSEWHERE,
  });
  assert.equal(await b.adopt(storageB.newer), "adopted");
  assert.equal(await storageB.hasBatch("keys", "A"), true);
  assert.ok(textOf(b.get(), i).endsWith(" came in"));
});

test("a batch that isn't there never will be: a tab that has it unsaved is refused, and has what was typed in it, as if another tab had saved", async () => {
  /** What the tab with the batch is told and has, once `other` was done. */
  const refused = async (other, isTyped) => {
    const t = await twoSessions();
    const { mem, a, b, storageA } = t;
    const i = chapter(a.get());
    mem.limit = 1;
    assert.equal(await comesIn(a, "A", i), false);
    if (isTyped) type(a, "A sentence.", i);
    mem.limit = Infinity;
    await other(t);
    const dump = mem.dump();
    const told = [];
    a.onSave(({ kind, error }) => told.push([kind, error?.message]));
    const saved = await a.save();
    assert.equal(mem.dump(), dump, "nothing of it is stored");
    const isNext = async () => {
      type(a, "And one more.", i);
      return a.save();
    };
    const got = {
      saved,
      failure: a.saveFailure(),
      elsewhere: await storageA.savedElsewhere(a.get().docs[i].id),
      adopted: await a.adopt(storageA.newer),
      text: textOf(a.get(), i),
      backup: JSON.stringify(a.get()).includes("A sentence."),
      next: await isNext(),
      told,
    };
    // The other tab goes on.
    if (isTyped) type(b, "On in b.", i);
    assert.equal(await b.save(), true);
    assert.equal((await batchIn(mem))[1], false);
    return got;
  };
  const asks = async ({ storageB }) =>
    assert.equal(await storageB.hasBatch("keys", "A"), false);
  const saves = async ({ b }) => {
    b.set((w) => ({ ...w, folders: [...w.folders, "Later"] }));
    assert.equal(await b.save(), true);
  };
  const typed = await refused(asks, true);
  assert.deepEqual(typed, await refused(saves, true));
  assert.equal(typed.saved, false);
  assert.equal(typed.failure, S.SAVED_ELSEWHERE);
  assert.ok(typed.text.endsWith(" came in A sentence."));
  assert.ok(typed.backup);
  // Nothing typed: the tab takes over what is stored, and saves again.
  const not = await refused(asks, false);
  assert.deepEqual(not, await refused(saves, false));
  assert.deepEqual([not.adopted, not.next], ["adopted", true]);
});

test("asked for a batch that isn't there, this tab goes on saving, and only typing in another", async () => {
  const { a, b, storageA } = await twoSessions();
  const i = chapter(a.get());
  assert.equal(await storageA.hasBatch("keys", "A"), false);
  assert.equal(await storageA.hasBatch("keys", "A"), false);
  a.set((w) => ({ ...w, folders: [...w.folders, "Later"] }));
  assert.equal(await a.save(), true);
  type(b, "typed", i);
  assert.equal(await b.save(), true);
});

test("the storage from before records can't say whether a batch is stored", async () => {
  for (const hasId of [true, false]) {
    const mem = await storedBefore(withHistory());
    // The oldest writing has no save id, and then this tab knows of none.
    if (!hasId) mem.map.delete(S.SAVE_ID_KEY);
    mem.fail = (key) => key === MOVED_KEY;
    const s = tab(mem);
    await s.load();
    const dump = mem.dump();
    for (const id of ["A", undefined])
      await assert.rejects(s.hasBatch("keys", id), {
        message: S.SAVED_ELSEWHERE,
      });
    assert.equal(mem.dump(), dump);
  }
});

test("asked while the save of a batch is under way, the answer waits for it", async () => {
  const { mem, a, storageA } = await twoSessions();
  const next = edit(a.get(), "came in", chapter(a.get()));
  const saved = storageA.save(asBatch(next, { set: "keys", id: "A" }));
  assert.equal(await storageA.hasBatch("keys", "A"), true);
  await saved;
  assert.deepEqual(await batchIn(mem), ["A", true]);
});

test("another tab's typing was read, and is taken over only after this tab asked for a batch that isn't there: both go on saving", async () => {
  const { a, b, storageA, storageB } = await twoSessions();
  const i = chapter(a.get());
  for (let times = 1; times <= 2; times++) {
    type(b, `typed ${times}`, i);
    assert.equal(await b.save(), true);
    const read = async () => {
      const newer = await storageA.newer();
      assert.equal(await storageA.hasBatch("keys", "A"), false);
      assert.equal(await storageA.hasBatch("keys", "B"), false);
      return newer;
    };
    assert.equal(await a.adopt(read), "adopted");
    assert.ok(textOf(a.get(), i).endsWith(` typed ${times}`));
    a.set((w) => ({ ...w, folders: [...w.folders, `New ${times}`] }));
    assert.equal(await a.save(), true);
    type(a, "here", i);
    assert.equal(await a.save(), true);
    assert.equal(await b.adopt(storageB.newer), "adopted");
  }
});

test("each set of keys has the id of its last batch, also if two take turns", async () => {
  const { mem, a, storageA } = await twoSessions();
  for (const [set, id] of [
    ["x", "1"],
    ["y", "2"],
    ["x", "3"],
  ]) {
    const before = a.get();
    const after = asBatch(edit(before, id, 0), { set, id });
    const show = (tell) => tell();
    const saved = a.exchange(before, after, () => true, show);
    assert.equal(await saved, true);
  }
  const last = { x: "3", y: "2" };
  assert.deepEqual(mem.map.get(BATCH_KEY), { format: 1, last });
  assert.equal(await storageA.hasBatch("y", "2"), true);
  assert.equal(await storageA.hasBatch("x", "1"), false);
  // Without an id it is only read.
  const dump = mem.dump();
  assert.equal(await storageA.hasBatch("x"), false);
  assert.equal(mem.dump(), dump);
});

test("what a later Faden wrote about batches, or what is damaged, is never a no and never written over; the writing is saved as always", async () => {
  for (const [is, stored] of [
    ["newer", { format: 2, last: "another form" }],
    ["damaged", { format: 1 }],
    ["damaged", { format: 1, last: { keys: 7 } }],
    ["damaged", null],
    ["damaged", "A"],
  ]) {
    const { mem, a, storageA } = await twoSessions();
    const i = chapter(a.get());
    mem.map.set(BATCH_KEY, stored);
    const dump = mem.dump();
    assert.equal(await storageA.hasBatch("keys"), is);
    assert.equal(await storageA.hasBatch("keys", "A"), is);
    assert.equal(await comesIn(a, "A", i), false);
    assert.equal(mem.dump(), dump);
    a.set(() => a.stored());
    type(a, "typed", i);
    assert.equal(await a.save(), true, is);
    assert.ok(textOf(await tab(mem).load(), i).endsWith(" typed"));
    assert.deepEqual(mem.map.get(BATCH_KEY), stored);
  }
});

test("the id of a batch is no record, and in no backup", async () => {
  const { mem, a } = await twoSessions();
  assert.equal(await comesIn(a, "A", chapter(a.get())), true);
  assert.ok(!BATCH_KEY.startsWith(RECORDS_PREFIX));
  assert.equal(R.parseKey(BATCH_KEY), null);
  const backup = JSON.stringify(a.get());
  assert.ok(!/"A"|batch/.test(backup));
  // Restored: the writing is the backup's, and the key is no part of it.
  const s = tab(mem);
  await s.load();
  const { workspace: w } = readBackup(JSON.parse(backup));
  s.restoring(w);
  await s.save(w);
  same(await tab(mem).load(), a.get());
  assert.equal(mem.map.get(BATCH_KEY).last.keys, "A");
});

test("without sync a start and a save read, write and ask for nothing else", async () => {
  const mem = memory();
  const { transact } = mem;
  let asked = [];
  mem.transact = (mode, body) =>
    transact(mode, (kv, done) => {
      const own = [mode];
      asked.push(own);
      const kind = (key) =>
        R.parseKey(key)?.kind ?? (key.endsWith(".") ? "all under it" : key);
      const note = (what) => (key) => own.push(`${what} ${kind(key)}`);
      body(
        {
          read(keys, under, then) {
            keys.forEach(note("read"));
            if (under !== null) note("list")(under);
            kv.read(keys, under, then);
          },
          keys: (under, then) => (note("keys")(under), kv.keys(under, then)),
          put: (key, v) => (note("put")(key), kv.put(key, v)),
          delete: (key) => (note("delete")(key), kv.delete(key)),
        },
        done,
      );
    });
  const during = async (run) => {
    asked = [];
    await run();
    return asked;
  };
  const guard = [
    `read ${R.FORMAT_KEY}`,
    `read ${S.SAVE_ID_KEY}`,
    `read ${S.WORKSPACE_KEY}`,
  ];
  const first = tab(mem);
  await first.load();
  let w = withHistory();
  await first.save(w);

  const s = tab(mem);
  let opened;
  assert.deepEqual(await during(async () => (opened = await s.load())), [
    ["readonly", ...guard, "list all under it"],
  ]);
  w = opened;
  assert.deepEqual(await during(() => s.save(w)), [["readwrite", ...guard]]);
  w = edit(w, "typed");
  assert.deepEqual(await during(() => s.save(w)), [
    ["readwrite", ...guard, "read body", "keys version", "put body"],
  ]);
  w = { ...w, folders: [...w.folders, "Later"] };
  const saved = await during(() => s.save(w));
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0].slice(0, 5), ["readwrite", ...guard, "read open"]);
  assert.deepEqual(
    saved[0].slice(5).filter((x) => !/^put (folder|workspace)$/.test(x)),
    [`put ${S.SAVE_ID_KEY}`],
  );
});
