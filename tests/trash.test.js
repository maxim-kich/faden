// The trash (src/core/trash.ts) with the app's own session and storage: the
// steps of deleting a file and of bringing it back, stopped between any two
// of them, never leave a text in neither place.
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const T = {
  ...(await loadTs("core/trash.ts")),
  ...(await loadTs("core/bringBack.ts")),
};
const { deletedFiles, traceOf } = await loadTs("core/trashTrace.ts");
const { deleteFile } = await loadTs("core/files.ts");
const { createSession } = await loadTs("core/session.ts");
const { recordsBackend } = await loadTs("store/saved.ts");
const { createStorage, SAVED_ELSEWHERE } = await loadTs("historyStorage.ts");
const { treeDocs } = await loadTs("treeOrder.ts");
const { checkTrashed, initialWorkspace, makeDoc, validateWorkspace } =
  await loadTs("workspace.ts");

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 28, 12);

/** The writing's store: a transaction is kept or dropped whole. */
function device() {
  const map = new Map();
  const under = (work, prefix) =>
    [...work.keys()].filter((k) => k.startsWith(prefix)).sort();
  const transact = async (_mode, body) => {
    const work = new Map(map);
    let value;
    body(
      {
        read: (keys, prefix, then) =>
          then(
            keys.map((k) => structuredClone(work.get(k))),
            prefix === null
              ? []
              : under(work, prefix).map((k) => [
                  k,
                  structuredClone(work.get(k)),
                ]),
          ),
        keys: (prefix, then) => then(under(work, prefix)),
        put: (k, v) => work.set(k, structuredClone(v)),
        delete: (k) => work.delete(k),
      },
      (v) => (value = v),
    );
    map.clear();
    for (const [k, v] of work) map.set(k, v);
    return value;
  };
  const before = {
    read: async () => ({ workspace: undefined, history: new Map() }),
    commit: async () => assert.fail("saved as before records"),
  };
  /** The trash's database. `full`: no more room in it. */
  const stored = new Map();
  const trash = {
    stored,
    full: false,
    keep: async (entry) => {
      if (trash.full)
        throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
      stored.set(entry.id, structuredClone(entry));
    },
    read: async (id) => structuredClone(stored.get(id)),
    remove: async (id) => void stored.delete(id),
  };
  /** A tab that opens the writing. */
  async function tab() {
    const storage = createStorage(
      recordsBackend(transact, validateWorkspace, before),
      validateWorkspace,
    );
    const saves = { fail: false };
    const session = createSession({
      track: (_, after) => after,
      save: (w) =>
        saves.fail ? Promise.reject(new Error("cut short")) : storage.save(w),
      slow: () => new Promise(() => {}),
    });
    const t = {
      storage,
      session,
      saves,
      find: (id) => session.get().docs.find((d) => d.id === id),
      del: (id, options = {}) =>
        T.moveToTrash(id, {
          session,
          trash,
          flush: () => session.flush(),
          asked: () => true,
          remove: () => session.set((w) => deleteFile(w, id, makeDoc)),
          now: NOW,
          ...options,
        }),
      back: (entry) =>
        T.bringBack(entry, {
          session,
          trash,
          stored: async () => [...stored.values()],
          check: checkTrashed,
          makeDoc,
        }),
      type: (id, markdown) => {
        session.set((w) => ({
          ...w,
          docs: w.docs.map((d) => (d.id === id ? { ...d, markdown } : d)),
        }));
        return session.save();
      },
      /** What the trash's list shows here. */
      listed: () =>
        [...stored.values()].filter((e) => !T.inWriting(session.get().docs, e)),
    };
    session.set((await storage.load()) ?? writing());
    await session.save();
    return t;
  }
  return { tab, trash };
}

const chapter = () => ({
  ...makeDoc("Chapter", "Book", "The chapter as it is."),
  id: "chapter",
  revisions: [
    { id: "v1", markdown: "Draft.", at: "2026-12-01T10:00:00Z", name: "First" },
  ],
  comments: [
    {
      id: "c1",
      quote: "chapter",
      text: "Is it one?",
      author: "You",
      resolved: false,
      replies: [],
      created: "2026-12-02T10:00:00Z",
      updated: "2026-12-02T10:00:00Z",
      anchor: { text: "chapter", prefix: "The ", suffix: " as", offset: 4 },
    },
  ],
});
function writing() {
  const w = initialWorkspace(false);
  w.docs.push(chapter(), { ...makeDoc("Notes", "", "Notes."), id: "notes" });
  w.folders = ["Book"];
  return w;
}

test("a deleted file is brought back with its id, folder, versions and comments, and goes on being saved", async () => {
  const { tab, trash } = device();
  const t = await tab();
  const was = structuredClone(t.find("chapter"));
  assert.equal(await t.del("chapter"), true);
  assert.ok(await t.session.save());
  assert.equal((await tab()).find("chapter"), undefined);

  const [entry] = t.listed();
  assert.equal((await t.back(entry.id)).id, "chapter");
  assert.deepEqual(structuredClone(t.find("chapter")), was);
  assert.equal(trash.stored.size, 0);
  assert.ok(await t.type("chapter", "Typed since."));
  const again = await tab();
  assert.equal(again.find("chapter").markdown, "Typed since.");
  assert.deepEqual(again.find("chapter").revisions, was.revisions);
  assert.deepEqual(again.find("chapter").comments, was.comments);
});

test("the file leaves the writing only once its copy is stored, with what was typed meanwhile", async () => {
  const { tab, trash } = device();
  const t = await tab();
  const keep = trash.keep;
  let typed = false;
  trash.keep = async (entry) => {
    assert.ok(t.find("chapter"), "still in the writing");
    await keep(entry);
    if (!typed) await t.type("chapter", "Typed as it was stored.");
    typed = true;
  };
  await t.del("chapter");
  assert.equal(t.find("chapter"), undefined);
  assert.deepEqual(
    t.listed().map((e) => e.doc.markdown),
    ["Typed as it was stored."],
  );
  assert.equal(trash.stored.size, 1);
});

test("an older state of a file, from before a version was named, is brought back: the version keeps its name", async () => {
  const { tab, trash } = device();
  const t = await tab();
  const entry = (id, deletedAt, names) => {
    const doc = structuredClone(t.find("chapter"));
    doc.revisions = names.map((name, i) => ({
      id: `v${i}`,
      markdown: `Draft ${i}.`,
      at: "2026-12-01T10:00:00Z",
      ...(name && { name }),
    }));
    return trash.keep({ version: 1, id, deletedAt, doc });
  };
  // Named later, named before and cleared later, and never named.
  await entry("oldest", NOW - 3000, ["Before", "Before", ""]);
  await entry("old", NOW - 2000, ["", "", ""]);
  await entry("newer", NOW - 1000, ["Kept", "Kept", ""]);
  await entry("newest", NOW, ["Kept", "", ""]);
  t.session.set((w) => deleteFile(w, "chapter", makeDoc));
  await t.session.save();
  await t.back("old");
  const names = (await tab()).find("chapter").revisions.map((v) => v.name);
  assert.deepEqual(names, ["Kept", undefined, undefined]);
});

for (const [what, revisions] of [
  ["a version that is none", [null]],
  ["a name that is no text", [{ name: 7 }]],
])
  test(`a later entry with ${what} doesn't keep an older one from coming back, and nothing of it gets into the writing`, async () => {
    const { tab, trash } = device();
    const t = await tab();
    const version = {
      id: "v1",
      markdown: "Draft.",
      at: "2026-12-01T10:00:00Z",
    };
    const entry = (id, deletedAt, revisions) => {
      const doc = { ...structuredClone(t.find("chapter")), revisions };
      return trash.keep({ version: 1, id, deletedAt, doc });
    };
    await entry("old", NOW - 1000, [version]);
    const damaged = revisions.map((v) => v && { ...version, ...v });
    await entry("new", NOW, damaged);
    t.session.set((w) => deleteFile(w, "chapter", makeDoc));
    await t.session.save();
    await t.back("old");
    const [back] = (await tab()).find("chapter").revisions;
    assert.equal(back.markdown, "Draft.");
    assert.equal(back.name, undefined);
  });

test("a crash as a file comes back whose version got its name later: Trash doesn't list it, and a second press makes no second file", async () => {
  const { tab, trash } = device();
  const t = await tab();
  const entry = (id, deletedAt, markdown, name) => {
    const doc = structuredClone(t.find("chapter"));
    const version = {
      id: "v1",
      markdown: "Draft.",
      at: "2026-12-01T10:00:00Z",
    };
    doc.revisions = [{ ...version, ...(name && { name, description: "Why" }) }];
    return trash.keep({ version: 1, id, deletedAt, doc: { ...doc, markdown } });
  };
  await entry("old", NOW - 1000, "Text.");
  await entry("new", NOW, "Later text.", "Kept");
  t.session.set((w) => deleteFile(w, "chapter", makeDoc));
  await t.session.save();
  const { remove } = trash;
  trash.remove = async () => {
    throw new Error("cut short");
  };
  await t.back("old");
  trash.remove = remove;
  const next = await tab();
  assert.equal(next.find("chapter").revisions[0].name, "Kept");
  assert.deepEqual(
    next.listed().map((e) => e.id),
    ["new"],
  );
  trash.stored.delete("new");
  await next.back("old");
  assert.equal(next.session.get().docs.length, t.session.get().docs.length);
});

test("a crash between the two saves of a deletion leaves the file in the writing, and the trash doesn't list it", async () => {
  const { tab, trash } = device();
  const t = await tab();
  t.saves.fail = true;
  await t.del("chapter");
  assert.equal(await t.session.save(), false);
  // The app opens again.
  const next = await tab();
  assert.equal(next.find("chapter").markdown, "The chapter as it is.");
  assert.equal(trash.stored.size, 1);
  assert.deepEqual(next.listed(), []);
});

test("a crash between the two saves of bringing back leaves the file in both, listed once", async () => {
  const { tab, trash } = device();
  const t = await tab();
  await t.del("chapter");
  await t.session.save();
  trash.remove = async () => {
    throw new Error("cut short");
  };
  await t.back([...trash.stored.keys()][0]);
  const next = await tab();
  assert.ok(next.find("chapter"));
  assert.equal(trash.stored.size, 1);
  assert.deepEqual(next.listed(), []);
});

test("a file brought back that can't be saved stays in the trash", async () => {
  const { tab, trash } = device();
  const t = await tab();
  await t.del("chapter");
  await t.session.save();
  const [id] = trash.stored.keys();
  // Not even begun while the deletion itself isn't stored.
  t.session.set((w) => ({ ...w }));
  t.saves.fail = true;
  await assert.rejects(t.back(id), /cut short/);
  assert.equal(t.find("chapter"), undefined);
  // Begun, and then not stored.
  t.saves.fail = false;
  await t.session.save();
  const save = t.session.save;
  let saves = 0;
  t.session.save = () => {
    if (++saves === 2) t.saves.fail = true;
    return save();
  };
  await assert.rejects(t.back(id), /cut short/);
  assert.equal(trash.stored.size, 1);
  assert.equal((await tab()).find("chapter"), undefined);
});

test("without room for the copy nothing is deleted", async () => {
  const { tab, trash } = device();
  const t = await tab();
  trash.full = true;
  await assert.rejects(t.del("chapter"), { name: "QuotaExceededError" });
  assert.ok(t.find("chapter"));
});

test("a deletion called off while the copy is stored deletes nothing and leaves nothing in the trash", async () => {
  const { tab, trash } = device();
  const t = await tab();
  let asked = true;
  const keep = trash.keep;
  trash.keep = async (entry) => {
    await keep(entry);
    asked = false;
  };
  assert.equal(await t.del("chapter", { asked: () => asked }), false);
  assert.ok(t.find("chapter"));
  assert.equal(trash.stored.size, 0);
});

test("two tabs: one in the middle of deleting, and one that is behind", async () => {
  const { tab, trash } = device();
  const a = await tab();
  const b = await tab();
  // `a` has stored the copy and not yet the writing: `b` lists nothing.
  await a.del("chapter");
  assert.deepEqual(b.listed(), []);
  await a.session.save();
  assert.equal(a.listed().length, 1);
  // `b` still shows the file. Deleting there too is refused, and loses
  // nothing: each deletion has its own copy.
  await b.type("notes", "Notes, more.");
  await b.del("chapter");
  assert.equal(await b.session.save(), false);
  assert.equal(b.session.saveFailure(), SAVED_ELSEWHERE);
  assert.equal(trash.stored.size, 2);
  const c = await tab();
  assert.equal(c.find("chapter"), undefined);
  assert.equal(c.listed().length, 2);
});

test("a restored backup with an older text of a file in the trash: the newer text stays there, and comes back as a file of its own", async () => {
  const { tab } = device();
  const t = await tab();
  const backup = structuredClone(t.session.get());
  await t.type("chapter", "Newer, never backed up.");
  await t.del("chapter");
  await t.session.save();
  const restored = validateWorkspace(backup);
  t.storage.restoring(restored);
  t.session.set(restored);
  assert.ok(await t.session.save());

  const [entry, ...rest] = t.listed();
  assert.equal(rest.length, 0);
  const back = await t.back(entry.id);
  assert.notEqual(back.id, "chapter");
  assert.equal(back.title, "Chapter 2");
  assert.ok(await t.type(back.id, "Newer, typed in."));
  const next = await tab();
  assert.equal(next.find("chapter").markdown, "The chapter as it is.");
  assert.equal(next.find(back.id).markdown, "Newer, typed in.");
  assert.deepEqual(next.find(back.id).revisions, entry.doc.revisions);
});

test("a file deleted and brought back after a restore in the same tab goes on being saved", async () => {
  const { tab } = device();
  const t = await tab();
  const restored = validateWorkspace(structuredClone(t.session.get()));
  t.storage.restoring(restored);
  t.session.set(restored);
  await t.session.save();
  await t.del("chapter");
  await t.session.save();
  await t.back(t.listed()[0].id);
  assert.ok(await t.type("chapter", "Typed since."));
  assert.equal((await tab()).find("chapter").markdown, "Typed since.");
});

test("a file whose folder is gone comes back at the top level, under a free name, without a link to a disk file another file has", () => {
  const w = { ...writing(), folders: [] };
  w.docs = [
    { ...makeDoc("Chapter", ""), id: "other", fileHandle: "h", fileHash: "1" },
  ];
  const file = { ...chapter(), fileHandle: "h", fileHash: "0" };
  const { doc, workspace } = T.withFileBack(w, file, makeDoc);
  assert.deepEqual(
    [doc.id, doc.folder, doc.title, doc.fileHandle, doc.fileHash],
    ["chapter", "", "Chapter 2", undefined, undefined],
  );
  assert.equal(workspace.activeId, w.activeId);
  // A link no other file has stays.
  const free = T.withFileBack({ ...w, docs: [] }, file, makeDoc).doc;
  assert.equal(free.fileHandle, "h");
});

test("a file comes back to its place in the folder, or last if none is known", () => {
  const w = initialWorkspace();
  w.folders = ["Book"];
  const [b, a, z] = ["B", "A", "Z"].map((title) => ({
    ...makeDoc(title, "Book", title),
    id: title,
  }));
  w.docs = [b, a, z];
  const back = (order) =>
    treeDocs(
      T.withFileBack(deleteFile({ ...w, order }, "A", makeDoc), a, makeDoc)
        .workspace,
    ).map((d) => d.id);
  assert.deepEqual(back({ Book: ["Z", "A", "B"] }), ["Z", "A", "B"]);
  assert.deepEqual(back({ Book: ["Z", "B"] }), ["Z", "B", "A"]);
  assert.deepEqual(back(undefined), ["B", "Z", "A"]);
});

test("a damaged copy never gets into the writing", async () => {
  const { tab, trash } = device();
  const t = await tab();
  await t.del("chapter");
  await t.session.save();
  const [entry] = trash.stored.values();
  entry.doc.comments = [{ id: 1 }];
  const before = t.session.get();
  await assert.rejects(t.back(entry.id), /copy in the trash is damaged/);
  assert.equal(t.session.get(), before);
  assert.equal(trash.stored.size, 1);
});

test("a file stays 30 days", () => {
  assert.equal(T.trashExpired(NOW, NOW + 30 * DAY), false);
  assert.equal(T.trashExpired(NOW, NOW + 37 * DAY - 1), false);
  assert.equal(T.trashExpired(NOW, NOW + 37 * DAY), true);
  assert.equal(T.trashDaysLeft(NOW, NOW), 30);
  assert.equal(T.trashDaysLeft(NOW, NOW + DAY), 29);
  assert.equal(T.trashDaysLeft(NOW, NOW + 30 * DAY - 1), 1);
  assert.equal(T.trashDaysLeft(NOW, NOW + 36 * DAY), 1);
  // Deleted under a clock that was ahead.
  assert.equal(T.trashDaysLeft(NOW + 5 * DAY, NOW), 30);
});

test("an entry of a later version is not read as one of this one", () => {
  const entry = { version: 1, id: "e", deletedAt: NOW, doc: chapter() };
  assert.equal(T.isTrashEntry(entry), true);
  assert.equal(T.isTrashEntry({ ...entry, version: 2 }), false);
  // What stays of a file deleted for good is none either.
  const trace = traceOf(entry);
  for (const bad of [null, "e", {}, { ...entry, doc: null }, trace])
    assert.equal(T.isTrashEntry(bad), false);
  const { id, updated } = entry.doc;
  assert.deepEqual(deletedFiles([null, NOW, {}, entry, trace]), [
    entry,
    { doc: { id, updated }, deletedAt: NOW, trace: "e" },
  ]);
});

test("a clock put right, or a long time away, never ends a file's 30 days", () => {
  /** Looks at the trash at `times`; how old a file deleted at the first of
   *  them then counts, in days. */
  const age = (...times) => {
    let deletedAt = times[0];
    let last = times[0];
    for (const now of times.slice(1)) {
      const jump = T.clockJump(last, now);
      if (jump === null) continue;
      deletedAt += jump;
      last = now;
    }
    return (times.at(-1) - deletedAt) / DAY;
  };
  const day = (n) => NOW + n * DAY;
  // A month behind, or ahead, and put right; and away for two months.
  for (const n of [31, -31, 60]) assert.ok(age(NOW, day(n)) <= 7, `${n}`);
  // Ahead and back again takes nothing from its time but that once.
  assert.equal(age(NOW, day(400), day(1)), 7);
  // Looked at every day, or every week, the days count as they are.
  assert.equal(age(...Array.from({ length: 38 }, (_, i) => day(i))), 37);
  assert.equal(age(NOW, day(7), day(14), day(21)), 21);
  // Minutes add up.
  assert.equal(
    age(...Array.from({ length: 289 }, (_, i) => NOW + i * 600_000)),
    2,
  );
});

for (const [what, change] of [
  [
    "a comment",
    (d) => ({ ...d, comments: [{ ...d.comments[0], id: "c2", text: "New." }] }),
  ],
  [
    "a named version",
    (d) => ({
      ...d,
      revisions: [
        ...d.revisions,
        {
          id: "v2",
          markdown: d.markdown,
          at: "2026-12-03T10:00:00Z",
          name: "B",
        },
      ],
    }),
  ],
  ["a new title", (d) => ({ ...d, title: "Renamed" })],
])
  test(`a restored backup without ${what} the file in the trash has: it stays listed, and comes back beside the restored one`, async () => {
    const { tab, trash } = device();
    const t = await tab();
    const backup = structuredClone(t.session.get());
    t.session.set((w) => ({
      ...w,
      docs: w.docs.map((d) => (d.id === "chapter" ? change(d) : d)),
    }));
    await t.del("chapter");
    await t.session.save();
    const restored = validateWorkspace(backup);
    t.storage.restoring(restored);
    t.session.set(restored);
    await t.session.save();
    const was = JSON.parse(JSON.stringify(t.find("chapter")));

    const [entry] = t.listed();
    assert.ok(entry);
    // Cut short before its copy leaves the trash: then it isn't listed too.
    const { remove } = trash;
    trash.remove = async () => {
      throw new Error("cut short");
    };
    const back = await t.back(entry.id);
    trash.remove = remove;
    const next = await tab();
    assert.equal(trash.stored.size, 1);
    assert.deepEqual(next.listed(), []);
    assert.equal((await next.back(entry.id)).id, back.id);
    assert.equal(trash.stored.size, 0);

    assert.notEqual(back.id, "chapter");
    assert.deepEqual(JSON.parse(JSON.stringify(next.find("chapter"))), was);
    assert.deepEqual(next.find(back.id).comments, entry.doc.comments);
    assert.deepEqual(next.find(back.id).revisions, entry.doc.revisions);
  });
