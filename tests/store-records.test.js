// The writing as records (src/store): a workspace becomes records and comes
// back as it was, ids are the same every time, keys hold any id, and the
// rules admit every workspace the app accepts while finding damage. Nothing
// here is stored.
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

globalThis.window ??= {};
const { prepare, hydrate } = await loadTs("store/prepare.ts");
const { fromV1, toV1, legacyFolderId, backupOf } =
  await loadTs("store/convert.ts");
const { problems, newProblems, recordProblem } = await loadTs("store/rules.ts");
const R = await loadTs("store/records.ts");
const { readMap, keys } = R;
import {
  asValue,
  at,
  hostile,
  IDS,
  normalV1,
  random,
  scopeOf,
  visible,
} from "./store-workspaces.js";
const { validateWorkspace, readBackup, initialWorkspace, makeDoc } =
  await loadTs("workspace.ts");
const { allFolders } = await loadTs("treeOrder.ts");
const same = (a, b, message) => assert.equal(asValue(a), asValue(b), message);

test("a workspace becomes records and comes back as it was, for many workspaces", () => {
  for (let seed = 1; seed <= 300; seed++) {
    const w = hostile(seed);
    const scope = scopeOf(w);
    const { records } = fromV1(w, scope);
    const back = toV1(readMap(records), scope).workspace;
    same(back, normalV1(w), `seed ${seed}`);
    same(visible(back), visible(w), `seed ${seed}: what the writer sees`);
    same(validateWorkspace(structuredClone(back)), back, `seed ${seed}: opens`);
  }
});

test("what normal form leaves out is only what it lists", () => {
  const w = hostile(3);
  const n = normalV1(w);
  delete w.goals.session;
  w.folders = [...new Set(w.folders.filter(Boolean))];
  same(n, w);
});

test("the same writing converted twice, or restored twice, gets the same ids", () => {
  for (let seed = 1; seed <= 50; seed++) {
    const w = hostile(seed);
    const scope = scopeOf(w);
    same(
      Object.fromEntries(fromV1(w, scope).records),
      Object.fromEntries(fromV1(structuredClone(w), scope).records),
      `seed ${seed}`,
    );
  }
});

test("records made again from their own workspace are the same records", () => {
  for (let seed = 1; seed <= 50; seed++) {
    const w = hostile(seed);
    const scope = scopeOf(w);
    const { records } = fromV1(w, scope);
    const { workspace, folderIds } = toV1(readMap(records), scope);
    same(
      Object.fromEntries(fromV1(workspace, scope, { folderIds }).records),
      Object.fromEntries(records),
      `seed ${seed}`,
    );
  }
});

test("a folder's id: from its path for writing made before ids, kept when given", () => {
  const w = initialWorkspace(false);
  w.docs.push(makeDoc("One", "Book/Part one"));
  const scope = scopeOf(w);
  const { records, folderIds } = fromV1(w, scope);
  assert.equal(folderIds.get("Book"), legacyFolderId(w.id, "Book"));
  const part = folderIds.get("Book/Part one");
  assert.deepEqual(records.get(keys.folder(scope, part)), {
    id: part,
    name: "Part one",
    parent: folderIds.get("Book"),
    listed: null,
  });
  assert.equal(records.get(keys.node(scope, w.docs[1].id)).parent, part);
  // Renamed, a folder keeps its id when the caller gives it at its new path.
  const renamed = structuredClone(w);
  renamed.docs[1].folder = "Novel/Part one";
  const again = fromV1(renamed, scope, {
    folderIds: new Map([
      ["Novel", folderIds.get("Book")],
      ["Novel/Part one", part],
    ]),
  });
  assert.equal(
    again.records.get(keys.folder(scope, folderIds.get("Book"))).name,
    "Novel",
  );
});

test("each record has one owner: the workspace, the person, or the device", () => {
  const w = hostile(5);
  const scope = scopeOf(w);
  const { records } = fromV1(w, scope);
  const d =
    w.docs.find((d) => d.chat.length || d.proposals.length) ?? w.docs[0];
  const workspace = `faden.w.${R.encodeId(scope.workspace)}.`;
  const person = `${workspace}u.me.`;
  const device = `${workspace}d.here.`;
  for (const key of records.keys()) {
    const owner = key.startsWith(person)
      ? "person in workspace"
      : key.startsWith(device)
        ? "device"
        : key.startsWith(workspace)
          ? "workspace"
          : key.startsWith("faden.u.me.")
            ? "person"
            : "none";
    assert.notEqual(owner, "none", key);
  }
  assert.equal(records.get(keys.body(scope, d.id)).chat, undefined);
  assert.deepEqual(records.get(keys.mine(scope, d.id)).chat, d.chat);
  assert.equal(records.get(keys.settings(scope)).fontSize, undefined);
  assert.equal(records.get(keys.prefs(scope)).fontSize, w.settings.fontSize);
  assert.equal(records.get(keys.goals(scope)).days, undefined);
  assert.deepEqual(records.get(keys.open(scope)), { doc: w.activeId });
  // A folder goal names its folder by id.
  const targets = records.get(keys.targets(scope)).targets;
  const book = targets.find((t) => t.path === "Book");
  if (allFolders(w).includes("Book"))
    assert.equal(book.id, legacyFolderId(w.id, "Book"));
  assert.equal(targets.find((t) => t.path === "Nowhere").id, undefined);
});

test("writing whose versions are stored elsewhere is refused, not converted without them", () => {
  const w = initialWorkspace(false);
  w.docs[0].historyRef = "gone";
  assert.throws(() => fromV1(w, scopeOf(w)), /version history/);
});

test("keys hold any id, read back, and have one spelling", () => {
  const scope = { workspace: "p.\u0000q", person: "\ud800", device: "d|x" };
  for (const id of [...IDS, "", "~0041", "a.b.c", "\u0000"]) {
    for (const [kind, key] of [
      ["node", keys.node(scope, id)],
      ["version", keys.version(scope, id, id + "v")],
      ["source", keys.source(scope, id)],
      ["mine", keys.mine(scope, id)],
      ["file", keys.file(scope, id)],
      ["day", keys.day(scope, id, "session")],
    ]) {
      const parsed = R.parseKey(key);
      assert.equal(parsed.kind, kind, key);
      assert.equal(parsed.ids[0], id);
      assert.ok(R.inScope(parsed, scope));
    }
  }
  assert.equal(R.parseKey(keys.node(scope, "a") + ".b"), null);
  // "A" has one spelling: "~0041" is not it.
  assert.equal(R.parseKey("faden.w.p.node.~0041"), null);
  assert.equal(R.parseKey("faden.w.p.node.A").ids[0], "A");
  assert.equal(R.parseKey("faden.w.p.source.s.01"), null);
  assert.ok(
    !R.inScope(
      R.parseKey(keys.node({ ...scope, workspace: "other" }, "a")),
      scope,
    ),
  );
});

test("derived ids join their parts so no two lists of parts meet", () => {
  assert.notEqual(
    legacyFolderId("p", "q\u0000Notes"),
    legacyFolderId("p\u0000q", "Notes"),
  );
  assert.notEqual(
    legacyFolderId("p", "q:Notes"),
    legacyFolderId("p:q", "Notes"),
  );
});

test("a restored backup's folders take ids from the backup's own workspace", () => {
  const w = initialWorkspace(false);
  w.id = "theirs";
  w.docs.push(makeDoc("One", "Notes"));
  const here = { workspace: "mine", person: "me", device: "here" };
  const a = fromV1(w, here).folderIds.get("Notes");
  assert.equal(a, fromV1(structuredClone(w), here).folderIds.get("Notes"));
  assert.equal(a, legacyFolderId("theirs", "Notes"));
});

test("restoring a workspace's own backup changes no folder id", () => {
  const w = initialWorkspace(false);
  w.docs.push(makeDoc("One", "Notes"));
  const scope = scopeOf(w);
  const given = new Map([["Notes", "assigned-id"]]);
  const records = fromV1(w, scope, { folderIds: given }).records;
  const backup = JSON.parse(JSON.stringify(backupOf(readMap(records), scope)));
  const again = fromV1(validateWorkspace(prepare(backup)), scope);
  assert.equal(again.folderIds.get("Notes"), "assigned-id");
});

test("a backup without a workspace id converts the same every time", () => {
  const raw = JSON.parse(JSON.stringify(initialWorkspace(false)));
  delete raw.id;
  raw.docs.push({ ...raw.docs[0], id: "two", title: "Two", folder: "Notes" });
  raw.docs[0].revisions = [
    { markdown: "old", at: at(1) },
    { markdown: "old", at: at(1) },
  ];
  const convert = () => {
    const w = validateWorkspace(prepare(structuredClone(raw)));
    return Object.fromEntries(fromV1(w, scopeOf(w)).records);
  };
  same(convert(), convert());
  const w = validateWorkspace(prepare(structuredClone(raw)));
  assert.notEqual(w.docs[0].revisions[0].id, w.docs[0].revisions[1].id);
});

test("an id given at the door doesn't change when another item goes", () => {
  const raw = JSON.parse(JSON.stringify(initialWorkspace(false)));
  raw.docs[0].revisions = [
    { markdown: "first", at: at(1) },
    { markdown: "same", at: at(2), name: "a\u0000b", description: "c" },
    { markdown: "same", at: at(2), name: "a", description: "b\u0000c" },
  ];
  const all = prepare(structuredClone(raw)).docs[0].revisions.map((r) => r.id);
  raw.docs[0].revisions.splice(0, 2);
  assert.equal(prepare(structuredClone(raw)).docs[0].revisions[0].id, all[2]);
  // Sources sharing an id: each gets its own, and keeps it.
  const source = (id, notes) => ({
    id,
    title: "T",
    url: "https://example.org",
    notes,
    content: "",
    links: [],
  });
  raw.sources = [source("s", "b"), source("s", "c")];
  const ids = prepare(structuredClone(raw)).sources.map((x) => x.id);
  assert.equal(ids[0], "s");
  assert.notEqual(ids[1], "s");
  raw.sources = [source("x", "a"), ...raw.sources];
  assert.deepEqual(
    prepare(structuredClone(raw))
      .sources.slice(1)
      .map((x) => x.id),
    ids,
  );
});

test("nothing the app can make is refused at the door; values that aren't data are", () => {
  const w = JSON.parse(JSON.stringify(initialWorkspace(false)));
  w.folders = ["Part\u007fOne"];
  w.docs[0].id = "a\u0001b";
  let deep = { type: "doc", content: [] };
  for (let i = 0; i < 300; i++) deep = { type: "blockquote", content: [deep] };
  w.docs[0].content = deep;
  assert.doesNotThrow(() => prepare(w));
  const withMap = structuredClone(w);
  withMap.docs[0].extraField = new Map([["a", 1]]);
  assert.throws(() => prepare(withMap), /plain/);
  const cycle = structuredClone(w);
  cycle.docs[0].self = cycle.docs[0];
  assert.throws(() => prepare(cycle), /plain/);
});

test("converting what the app accepts makes no damage, only names it already had", () => {
  for (let seed = 1; seed <= 300; seed++) {
    const w = hostile(seed);
    const { records } = fromV1(w, scopeOf(w));
    for (const p of problems(readMap(records)))
      assert.match(p.text, /^(name|same)/, `seed ${seed}: ${p.text}`);
    for (const [key, value] of records)
      assert.equal(recordProblem(key, value), null, `seed ${seed}: ${key}`);
  }
});

test("the rules find damage, and a name problem made worse", () => {
  const w = initialWorkspace(false);
  w.docs.push(makeDoc("One", "Book"), makeDoc("one", "book"));
  const scope = scopeOf(w);
  const good = fromV1(
    validateWorkspace(JSON.parse(JSON.stringify(w))),
    scope,
  ).records;
  const texts = (m) => problems(readMap(m)).map((p) => p.text);
  const changed = (change) => {
    const copy = new Map(structuredClone([...good]));
    change(copy);
    return newProblems(readMap(good), readMap(copy)).map((p) => p.text);
  };
  // Carried over as it was: two folders and two files the same but for case.
  // Two folders and two files the same but for case; the two folders are
  // also in one parent.
  assert.equal(texts(good).filter((t) => t.startsWith("same")).length, 6);
  assert.deepEqual(
    changed(() => {}),
    [],
  );
  const [, one] = w.docs;
  const node = keys.node(scope, one.id);
  // A third file in the group is new.
  assert.equal(
    changed((m) => {
      const d = makeDoc("ONE", "Book");
      m.set(keys.node(scope, d.id), {
        ...m.get(node),
        id: d.id,
        title: "ONE",
        n: 9,
      });
      m.set(keys.body(scope, d.id), {
        ...m.get(keys.body(scope, one.id)),
        id: d.id,
      });
    }).filter((t) => t.startsWith("same file")).length,
    1,
  );
  // A bad name made into another bad name is new.
  const odd = structuredClone(good);
  odd.set(node, { ...odd.get(node), title: "  " });
  const worse = new Map(structuredClone([...odd]));
  worse.set(node, { ...worse.get(node), title: "bad/name" });
  assert.equal(newProblems(readMap(odd), readMap(worse)).length, 1);
  // A file whose folder is gone, a folder inside itself, a bad key.
  const book = [...good].find(([, f]) => f.name === "Book")[1].id;
  assert.ok(
    changed((m) => m.set(keys.folder(scope, book), { deleted: "now" })).some(
      (t) => t.endsWith(": folder"),
    ),
  );
  assert.ok(
    changed((m) =>
      m.set(keys.folder(scope, book), {
        ...m.get(keys.folder(scope, book)),
        parent: book,
      }),
    ).some((t) => t.endsWith(": loop")),
  );
  const bad = `faden.w.${R.encodeId(scope.workspace)}.node.x.y`;
  assert.ok(changed((m) => m.set(bad, {})).includes(`bad key ${bad}`));
  // No files left in the workspace.
  assert.ok(
    changed((m) => {
      for (const d of w.docs) {
        m.set(keys.node(scope, d.id), { deleted: "now" });
        m.delete(keys.body(scope, d.id));
      }
    }).some((t) => t.endsWith("no files")),
  );
  // Other people's and devices' records are no problem.
  assert.deepEqual(
    changed((m) => {
      const other = { ...scope, person: "bob", device: "phone" };
      m.set(keys.assistant(other), { chat: [], conversations: [] });
      m.set(keys.mine(other, one.id), {
        chat: [],
        proposals: [],
        translations: {},
      });
      m.set(keys.file(other, one.id), { handle: "h" });
      m.set(keys.prefs(other), { openToLibrary: false, fontSize: 20 });
    }),
    [],
  );
});

test("each record's shape and contents match its key", () => {
  const w = initialWorkspace(false);
  const scope = scopeOf(w);
  const { records } = fromV1(w, scope);
  const d = w.docs[0].id;
  assert.equal(
    recordProblem(keys.workspace(scope), {
      ...records.get(keys.workspace(scope)),
      id: "other",
    }),
    `${keys.workspace(scope)}: shape`,
  );
  assert.equal(
    recordProblem(keys.body(scope, d), { id: d }),
    `${keys.body(scope, d)}: shape`,
  );
  assert.equal(
    recordProblem(keys.body(scope, d), null),
    `${keys.body(scope, d)}: shape`,
  );
  assert.equal(
    recordProblem(keys.body(scope, d), { deleted: "now" }),
    `${keys.body(scope, d)}: deleted`,
  );
  assert.equal(recordProblem(keys.node(scope, d), { deleted: "now" }), null);
  assert.equal(
    recordProblem(keys.version(scope, d, "v"), {
      doc: "other",
      i: 0,
      revision: { id: "v", markdown: "", at: at(1) },
    }),
    `${keys.version(scope, d, "v")}: shape`,
  );
});

test("required records stay, shapes are checked, and an inherited name can't get worse", () => {
  const w = initialWorkspace(false);
  w.docs.push(makeDoc("Plan", "Book"), makeDoc("plan", "Book"));
  const scope = scopeOf(w);
  const good = fromV1(
    validateWorkspace(JSON.parse(JSON.stringify(w))),
    scope,
  ).records;
  const changed = (change) => {
    const copy = new Map(structuredClone([...good]));
    change(copy);
    return newProblems(readMap(good), readMap(copy)).map((p) => p.text);
  };
  assert.deepEqual(
    changed((m) => m.delete(keys.settings(scope))),
    [`missing ${keys.settings(scope)}`],
  );
  assert.deepEqual(
    changed((m) => m.delete(keys.prefs(scope))),
    [`missing ${keys.prefs(scope)}`],
  );
  // "Plan" and "plan" were there; two exact "Plan" are new.
  const second = w.docs[2].id;
  assert.ok(
    changed((m) =>
      m.set(keys.node(scope, second), {
        ...m.get(keys.node(scope, second)),
        title: "Plan",
      }),
    ).some((t) => t.startsWith("same exactly")),
  );
  assert.equal(
    recordProblem(keys.targets(scope), {}),
    `${keys.targets(scope)}: shape`,
  );
  assert.equal(
    recordProblem(keys.assistant(scope), { chat: 123, conversations: [] }),
    `${keys.assistant(scope)}: shape`,
  );
});

test("a day's words are the sum of its sessions'; its goal is its own record", () => {
  const w = initialWorkspace(false);
  w.goals = { daily: 100, days: { "2026-12-01": { words: 30, goal: 100 } } };
  const scope = scopeOf(w);
  const records = fromV1(
    validateWorkspace(JSON.parse(JSON.stringify(w))),
    scope,
  ).records;
  assert.deepEqual(
    records.get(keys.day(scope, "2026-12-01", `legacy.${scope.workspace}`)),
    {
      words: 30,
    },
  );
  assert.deepEqual(records.get(keys.goal(scope, "2026-12-01")), { goal: 100 });
  records.set(keys.day(scope, "2026-12-01", "tab-2"), { words: 12 });
  assert.deepEqual(toV1(readMap(records), scope).workspace.goals.days, {
    "2026-12-01": { words: 42, goal: 100 },
  });
});

test("two folders a backup gives one id both survive, with ids of their own", () => {
  const w = initialWorkspace(false);
  w.docs.push(makeDoc("A", "One"), makeDoc("B", "Two"));
  const raw = JSON.parse(JSON.stringify(w));
  raw.folderIds = { One: "dup", Two: "dup" };
  const convert = () => {
    const ready = validateWorkspace(prepare(structuredClone(raw)));
    return fromV1(ready, scopeOf(ready));
  };
  const { folderIds, records } = convert();
  assert.equal(folderIds.get("One"), "dup");
  assert.equal(folderIds.get("Two"), legacyFolderId(raw.id, "Two"));
  same(Object.fromEntries(convert().records), Object.fromEntries(records));
  const back = toV1(readMap(records), scopeOf(raw)).workspace;
  assert.deepEqual(
    back.docs.slice(1).map((d) => d.folder),
    ["One", "Two"],
  );
  // A caller passing such a mapping after preparing is a mistake, refused.
  assert.throws(
    () =>
      fromV1(w, scopeOf(w), {
        folderIds: new Map([
          ["One", "x"],
          ["Two", "x"],
        ]),
      }),
    /one id/,
  );
});

test("ids from contents don't depend on the order fields were written in", () => {
  const raw = JSON.parse(JSON.stringify(initialWorkspace(false)));
  raw.docs[0].revisions = [
    { markdown: "old", at: at(1), name: "N" },
    { id: "original", markdown: "o", at: at(0) },
  ];
  raw.sources = [
    {
      id: "s",
      title: "T",
      url: "https://example.org",
      notes: "a",
      content: "",
      links: [],
    },
    {
      id: "s",
      title: "T",
      url: "https://example.org",
      notes: "b",
      content: "",
      links: [],
    },
  ];
  const reversed = (o) =>
    o && typeof o === "object" && !Array.isArray(o)
      ? Object.fromEntries(
          Object.entries(o)
            .reverse()
            .map(([k, v]) => [k, reversed(v)]),
        )
      : Array.isArray(o)
        ? o.map(reversed)
        : o;
  const ids = (w) => {
    const p = prepare(w);
    return [p.docs[0].revisions.map((r) => r.id), p.sources.map((x) => x.id)];
  };
  assert.deepEqual(
    ids(structuredClone(raw)),
    ids(reversed(structuredClone(raw))),
  );
});

test("the order of versions doesn't depend on the time zone", async () => {
  const { execFileSync } = await import("node:child_process");
  const script = `
    import { loadTs } from "./tests/load-ts.js";
    globalThis.window = {};
    const { fromV1, toV1 } = await loadTs("store/convert.ts");
    const { prepare } = await loadTs("store/prepare.ts");
    const { validateWorkspace, initialWorkspace } = await loadTs("workspace.ts");
    const R = await loadTs("store/records.ts");
    const raw = JSON.parse(JSON.stringify(initialWorkspace(false)));
    raw.id = "p";
    raw.docs[0].revisions = [{ id: "a", markdown: "a", at: "2024-01-01T00:00:00" }, { id: "b", markdown: "b", at: "2024-01-01T02:00:00Z" }];
    const w = validateWorkspace(prepare(raw));
    const scope = { workspace: "p", person: "me", device: "d" };
    const records = fromV1(w, scope).records;
    const back = toV1(R.readMap(records), scope).workspace;
    console.log(JSON.stringify([[...records].filter(([k]) => k.includes(".version.")).map(([, v]) => [v.revision.id, v.i]), back.docs[0].revisions.map((r) => r.id)]));
  `;
  const run = (tz) =>
    execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, TZ: tz },
      encoding: "utf8",
    });
  const utc = run("UTC");
  assert.equal(run("America/Los_Angeles"), utc);
  assert.match(utc, /\[\["a",0\],\["b",1\]\]/);
});

test("a document with versions inline and a reference to stored ones keeps the inline ones", () => {
  const w = JSON.parse(JSON.stringify(initialWorkspace(false)));
  w.docs[0].revisions = [{ id: "v", markdown: "old", at: at(1) }];
  w.docs[0].historyRef = "elsewhere";
  const ready = validateWorkspace(prepare(hydrate(w, new Map())));
  const back = toV1(
    readMap(fromV1(ready, scopeOf(ready)).records),
    scopeOf(ready),
  ).workspace;
  assert.deepEqual(
    back.docs[0].revisions.map((r) => r.id),
    ["v"],
  );
  assert.equal(back.docs[0].historyRef, undefined);
});

test("history is put back only as the app would read it", () => {
  const raw = JSON.parse(JSON.stringify(initialWorkspace(false)));
  raw.docs[0].historyRef = "ref";
  const doc = raw.docs[0].id;
  for (const record of [
    { version: 2, docId: doc, revisions: [] },
    { version: 1, docId: "other", revisions: [] },
    { version: 1, docId: doc, revisions: [{ markdown: 1 }] },
  ])
    assert.equal(
      hydrate(raw, new Map([["ref", record]])).docs[0].revisions,
      undefined,
    );
  assert.equal(
    hydrate(raw, new Map([["ref", { version: 1, docId: doc, revisions: [] }]]))
      .docs[0].revisions.length,
    0,
  );
});

test("a move that puts two names alike in one folder, or a goal for a folder gone, is a problem", () => {
  const w = initialWorkspace(false);
  w.docs.push(makeDoc("essay", "f"), makeDoc("Essay", "F"));
  const scope = scopeOf(w);
  const good = fromV1(validateWorkspace(JSON.parse(JSON.stringify(w))), scope);
  const changed = (change) => {
    const copy = new Map(structuredClone([...good.records]));
    change(copy);
    return newProblems(readMap(good.records), readMap(copy)).map((p) => p.text);
  };
  const essay = keys.node(scope, w.docs[1].id);
  assert.ok(
    changed((m) =>
      m.set(essay, { ...m.get(essay), parent: good.folderIds.get("F") }),
    ).some((t) => t.startsWith("same in")),
  );
  assert.deepEqual(
    changed((m) =>
      m.set(keys.targets(scope), {
        targets: [{ scope: "folder", id: "missing-folder", words: 5 }],
      }),
    ),
    [`${keys.targets(scope)}: folder`],
  );
  assert.deepEqual(
    changed((m) =>
      m.set(keys.targets(scope), {
        targets: [
          { scope: "folder", id: "missing-folder", path: "Old", words: 5 },
        ],
      }),
    ),
    [],
  );
});

test("old history gets the same ids every time, stored apart or inline, reserved id or none", () => {
  const raw = JSON.parse(JSON.stringify(initialWorkspace(false)));
  const doc = raw.docs[0];
  doc.historyRef = "ref";
  const history = new Map([
    [
      "ref",
      {
        version: 1,
        docId: doc.id,
        revisions: [
          { markdown: "old", at: at(1) },
          { id: "original", markdown: "older", at: at(0) },
        ],
      },
    ],
  ]);
  const ids = () =>
    validateWorkspace(
      prepare(hydrate(structuredClone(raw), history)),
    ).docs[0].revisions.map((r) => r.id);
  const first = ids();
  assert.deepEqual(ids(), first);
  assert.ok(!first.includes("original"));
  // History that can't be put back in is refused, not lost.
  const lost = validateWorkspace(
    prepare(hydrate(structuredClone(raw), new Map())),
  );
  assert.throws(() => fromV1(lost, scopeOf(lost)), /version history/);
});

test("the shape checks refuse what the reader can't read", () => {
  const scope = { workspace: "p", person: "me", device: "here" };
  assert.equal(
    recordProblem(keys.targets(scope), { targets: [null] }),
    `${keys.targets(scope)}: shape`,
  );
  assert.equal(
    recordProblem(keys.folder(scope, "f"), {
      id: "f",
      name: "F",
      parent: null,
      listed: null,
      order: [1],
    }),
    `${keys.folder(scope, "f")}: shape`,
  );
  assert.equal(
    recordProblem(keys.workspace(scope), {
      id: "p",
      generation: 0,
      orphanOrder: [["x", null]],
    }),
    `${keys.workspace(scope)}: shape`,
  );
});
