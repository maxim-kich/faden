// A round of sending (src/platform/sync/round.ts) against the server's own
// code: whatever stops it wherever, the server has the writing in the end, and
// the writing itself is never touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADA, codeIn } from "./account-site.js";
import { device, lost, once, unanswered } from "./account-app.js";
import { site } from "./locked-files-site.js";
import { file, named } from "./sync-devices.js";
import { loadTs } from "./load-ts.js";

const { deletedFiles, traceOf } = await loadTs("core/trashTrace.ts");
const { noteDeletion, settle } = await loadTs("sync/progress.ts");
const { withDeletions } = await loadTs("core/sync/sending.ts");

let held = false;
Object.defineProperty(globalThis.navigator, "locks", {
  configurable: true,
  value: {
    async request(_name, _how, run) {
      if (held) return run(null);
      held = true;
      try {
        return await run({});
      } finally {
        held = false;
      }
    },
  },
});

/** A disk with enough room: 20 files in a plan. */
let quota = 1e12;
Object.defineProperty(globalThis.navigator, "storage", {
  configurable: true,
  value: { estimate: async () => ({ quota, usage: 0 }) },
});

const MINUTE = 60_000;
const writingOf = (docs, folders = []) => ({
  version: 1,
  docs,
  folders,
  activeId: docs[0]?.id,
  settings: {},
  sources: [],
});
/** A device that sends, with `docs`: the same one for most tests, as each takes
 *  a second and much memory. `isNew`: one of its own, for a test that spoils
 *  it. */
let shared;
const start = async (docs, folders = [], isNew = false) =>
  (isNew ? await make() : await (shared ??= make())).anew(docs, folders);
async function make() {
  const w = await site();
  const d = await device(w);
  await w.invite(ADA);
  await d.askForCode(ADA, w.now);
  await d.enterCode(codeIn((await w.sent()).at(-1).text), w.now);
  assert.equal((await (await d.newRecoveryKey()).save()).keys, "ready");
  const { connection: by } = await d.connection();
  by.end();
  const rounds = await d.rounds();
  let count = 0;
  const s = {
    w,
    d,
    by,
    writing: null,
    trash: [],
    behind: false,
    memory: rounds.begin(),
    here: {
      isBehind: async () => s.behind,
      stored: () => s.writing,
      trash: async () => deletedFiles(s.trash),
      forgetTrace: async (id) =>
        void (s.trash = s.trash.filter((x) => x.id !== id)),
      spare: (ids) => (s.whole = ids),
      device: "Mac, Safari",
      newId: () => `send-${++count}`,
      now: () => w.now,
    },
    /** As at the beginning. */
    async anew(docs, folders) {
      s.writing = writingOf(docs, folders);
      s.trash = [];
      s.behind = false;
      d.net = (_asked, go) => go();
      d.asked.length = 0;
      held = false;
      s.reload();
      // Made by the first look.
      await d.openAbout(by.set);
      Object.assign(d.syncDb(), { stored: new Map(), refused: false });
      await d.switchSending(by.set, by.account, true);
      await w.db.prepare("DELETE FROM item").run();
      const none = "used = 0, rows_until = 0, bytes_until = 0";
      await w.db.prepare(`UPDATE account SET ${none}`).run();
      return s;
    },
    /** The page was closed and is opened again. */
    reload() {
      s.memory = rounds.begin();
    },
    once: () => rounds.sendRound(s.here, s.memory),
    /** Until there is no more to send at once. */
    async send() {
      for (let i = 0; i < 40; i++) {
        const before = JSON.stringify(s.writing);
        const end = await s.once();
        assert.equal(JSON.stringify(s.writing), before);
        if (end.is !== "again") return end;
      }
      assert.fail("It never ends.");
    },
    change(id, how) {
      const docs = s.writing.docs.map((x) => (x.id === id ? how(x) : x));
      s.writing = { ...s.writing, docs };
    },
    write(id, markdown) {
      w.now += MINUTE;
      const updated = new Date(w.now).toISOString();
      s.change(id, (x) => ({ ...x, markdown, updated }));
    },
    delete(id) {
      w.now += MINUTE;
      const doc = s.writing.docs.find((x) => x.id === id);
      s.trash.push({ version: 1, id: `t${w.now}`, deletedAt: w.now, doc });
      const docs = s.writing.docs.filter((x) => x.id !== id);
      s.writing = { ...s.writing, docs };
    },
    /** Deletes all in Trash for good. */
    emptyTrash() {
      s.trash = s.trash.map((x) => (x.doc ? traceOf(x) : x));
      assert.ok(!/markdown|title/.test(JSON.stringify(s.trash)));
    },
    bringBack(id) {
      const { doc } = s.trash.findLast((x) => x.doc.id === id);
      s.writing = { ...s.writing, docs: [...s.writing.docs, doc] };
      s.trash = s.trash.filter((x) => x.doc !== doc);
    },
    /** What the server has, opened with the account's key. */
    async there() {
      const { connection: by } = await d.connection();
      const all = { files: {}, versions: {}, deleted: [], list: null };
      let page = { next: 0, more: true };
      while (page.more) {
        page = await d.askChanges(by, page.next, 0);
        assert.equal(page.is, "ok");
        for (const { id } of page.changes) {
          const got = await d.fetchItem(by, id, 0);
          const unit = await d.openUnit(by.key, id, got);
          if (unit.kind === "file") all.files[unit.file.id] = unit.file;
          else if (unit.kind === "version")
            all.versions[unit.revision.id] = unit.revision;
          else if (unit.kind === "deleted") all.deleted.push(unit.file);
          else if (unit.kind === "list") all.list = unit;
          else assert.fail(`${unit.kind} on the server`);
        }
      }
      by.end();
      return all;
    },
    /** The server has the writing, all of it and nothing else. */
    async same() {
      const { files, versions, list } = await s.there();
      const said = (x) => [x.id, x.title, x.markdown, x.comments];
      const byId = (a, b) => (a[0] < b[0] ? -1 : 1);
      assert.deepEqual(
        Object.values(files).map(said).sort(byId),
        s.writing.docs.map(said).sort(byId),
      );
      for (const doc of s.writing.docs)
        for (const v of doc.revisions ?? []) {
          if (!v.name) continue;
          assert.equal(versions[v.id]?.markdown, v.markdown);
          assert.equal(versions[v.id]?.name, v.name);
        }
      const paths = new Map(list.folders.map((f) => [f.id, f]));
      for (const doc of s.writing.docs) {
        const place = list.places.find(([id]) => id === doc.id)?.[1] ?? "";
        const leaf = doc.folder.split("/").at(-1);
        assert.equal(place ? paths.get(place).name : "", leaf);
      }
      await w.holds();
    },
  };
  return s;
}
const chapters = () => [
  file("a", "It was night.", { revisions: [named("v1", "Night.")] }),
  file("b", "It was day.", { folder: "Part 1" }),
  file("c", "It rained."),
];

test("everything goes: files, folders and named versions", async () => {
  const s = await start(chapters(), ["Part 1"]);
  assert.deepEqual(await s.send(), { is: "done" });
  await s.same();
  // Nothing is sent again.
  s.d.asked.length = 0;
  assert.deepEqual(await s.send(), { is: "done" });
  assert.deepEqual(s.d.asked, []);
  s.reload();
  assert.deepEqual(await s.send(), { is: "done" });
  assert.deepEqual(s.d.asked, []);
});

test("a change goes alone, a deletion with its versions", async () => {
  const s = await start(chapters(), ["Part 1"]);
  await s.send();
  s.write("b", "It was noon.");
  s.d.asked.length = 0;
  assert.equal((await s.send()).is, "done");
  assert.equal(s.d.asked.length, 1);
  await s.same();
  s.delete("a");
  assert.equal((await s.send()).is, "done");
  assert.deepEqual((await s.there()).deleted, ["a"]);
  const rows = await s.w.rows("item");
  assert.equal(rows.filter((row) => row.file).length, 1);
  // Brought back: sent over its deletion.
  s.bringBack("a");
  assert.equal((await s.send()).is, "done");
  await s.same();
});

test("a file that is only missing isn't deleted there", async () => {
  const s = await start(chapters());
  await s.send();
  const was = s.writing;
  s.writing = { ...was, docs: was.docs.filter((x) => x.id !== "a") };
  // An entry from before it was last written.
  const doc = was.docs[0];
  const deletedAt = Date.parse(doc.updated) - 1;
  const updated = new Date(deletedAt - 1).toISOString();
  s.trash.push({ version: 1, id: "t", deletedAt, doc: { ...doc, updated } });
  assert.equal((await s.send()).is, "done");
  assert.ok((await s.there()).files.a);
});

/** What the writer may do while it isn't known what arrived. */
const MEANWHILE = {
  nothing: () => {},
  "writes on": (s) => s.write("a", "It was a dark night."),
  "renames it": (s) => s.change("a", (x) => ({ ...x, title: "One" })),
  "moves it": (s) => s.change("a", (x) => ({ ...x, folder: "Part 1" })),
  "clears a name": (s) =>
    s.change("a", (x) => ({
      ...x,
      revisions: x.revisions.map(({ name: _, ...v }) => v),
    })),
  "names a version anew": (s) =>
    s.change("a", (x) => ({
      ...x,
      revisions: x.revisions.map((v) => ({ ...v, name: "First" })),
    })),
  "takes all of it back": (s) => {
    s.w.now += MINUTE;
    Object.assign(s, s.before);
  },
  "deletes it": (s) => s.delete("a"),
  "deletes it and brings it back": (s) => (s.delete("a"), s.bringBack("a")),
};
/** The answers lost, or the page closed, at each point of the round. */
for (const [what, meanwhile] of Object.entries(MEANWHILE))
  for (const [how, isFirst] of [
    ["the first time", true],
    ["later on", false],
  ])
    test(`stopped anywhere ${how}, and the writer ${what}`, async () => {
      const s = await start(chapters(), ["Part 1"]);
      const begin = async () => {
        await s.anew(chapters(), ["Part 1"]);
        s.before = { writing: s.writing, trash: [] };
        if (isFirst) return;
        assert.equal((await s.send()).is, "done");
        s.change("b", (x) => ({ ...x, folder: "" }));
        s.write("a", "It was late.");
        s.change("a", (x) => ({
          ...x,
          revisions: [
            { ...x.revisions[0], name: "First of all" },
            named("v2", "Late.", "Second"),
          ],
        }));
        s.delete("c");
      };
      const settled = async () => {
        s.d.net = (_asked, go) => go();
        meanwhile(s);
        assert.equal((await s.send()).is, "done");
        await s.same();
        // And what the writer does after that.
        s.write("b", "The end.");
        assert.equal((await s.send()).is, "done");
        await s.same();
      };
      // One answer is lost and the rest goes on, or nobody answers any more.
      for (const [net, isAll] of [
        [lost, true],
        [unanswered, true],
        [unanswered, false],
      ])
        for (let n = 0; ; n++) {
          await begin();
          let i = 0;
          s.d.net = (asked, go) =>
            (isAll ? i++ >= n : i++ === n) ? net(asked, go) : go();
          const end = await s.send();
          if (i <= n) break;
          assert.match(
            end.is,
            isAll ? /^no-answer$/ : /^(no-answer|not-available)$/,
            `request ${n}`,
          );
          if (n % 2) s.reload();
          await settled();
        }
      for (let n = 0; ; n++) {
        await begin();
        const db = s.d.syncDb();
        let i = 0;
        let close;
        const closed = new Promise((resolve) => (close = resolve));
        db.closed = () => (i++ === n ? (close("closed"), true) : i > n);
        const end = await Promise.race([s.send(), closed]);
        // What was under way may still arrive.
        await new Promise((resolve) => setTimeout(resolve, 5));
        db.closed = () => false;
        if (end !== "closed") break;
        held = false;
        s.reload();
        await settled();
      }
    });

test("a deletion whose answer is lost, and the file is brought back", async () => {
  for (const net of [lost, unanswered])
    for (const closes of [true, false]) {
      const s = await start(chapters());
      await s.send();
      s.delete("a");
      s.d.net = once("POST", net);
      assert.equal((await s.send()).is, "not-available");
      if (closes) s.reload();
      s.bringBack("a");
      assert.equal((await s.send()).is, "done");
      await s.same();
    }
});

test("nothing is sent before it is known that nothing was there", async () => {
  const s = await start(chapters());
  s.d.net = lost;
  assert.equal((await s.once()).is, "no-answer");
  const { by } = s;
  assert.equal((await s.d.openAbout(by.set)).started, false);
  // Something another device sent.
  s.d.net = (_asked, go) => go();
  const { connection } = await s.d.connection();
  const unit = { kind: "list", folders: [], places: [], sends: ["x"] };
  const id = await s.d.serverId(connection.key, unit);
  const key = await s.d.newItemKey(connection.key, id);
  await s.d.saveUnit(connection, unit, { base: 0, restored: 0, key });
  connection.end();
  assert.deepEqual(await s.send(), { is: "not-empty" });
  assert.equal((await s.w.rows("item")).length, 1);
  assert.equal((await s.d.openAbout(by.set)).started, false);
});

test("another device's change is never written over", async () => {
  const s = await start(chapters());
  await s.send();
  const { connection: by } = await s.d.connection();
  const { files } = await s.there();
  const there = { ...files.a, markdown: "Elsewhere.", sends: ["one", "two"] };
  const unit = { kind: "file", file: there };
  const id = await s.d.serverId(by.key, unit);
  const { key } = await s.d.fetchItem(by, id, 0);
  await s.d.saveUnit(by, unit, { base: 1, restored: 0, key });
  by.end();
  s.write("a", "Here.");
  assert.deepEqual(await s.send(), { is: "another-device" });
  s.delete("a");
  assert.deepEqual(await s.send(), { is: "another-device" });
  assert.equal((await s.there()).files.a.markdown, "Elsewhere.");
});

test("no round without need: off, another tab, newer writing, no sign-in", async () => {
  const s = await start(chapters(), [], true);
  const { by } = s;
  s.d.asked.length = 0;
  held = true;
  assert.deepEqual(await s.once(), { is: "elsewhere" });
  held = false;
  s.behind = true;
  assert.deepEqual(await s.once(), { is: "behind" });
  s.behind = false;
  await s.d.switchSending(by.set, by.account, false);
  assert.deepEqual(await s.once(), { is: "off" });
  await s.d.switchSending(by.set, by.account, true);
  await s.d.signOut();
  assert.equal((await s.once()).is, "nobody");
  assert.ok(!s.d.asked.some((asked) => asked.includes("/api/sync")));
});

test("switched off or signed out in the middle: nothing more is sent", async () => {
  for (const stop of [
    (s) => s.d.switchSending(s.by.set, s.by.account, false),
    (s) => s.d.signOut(),
    (s) => s.d.forgetNotes(s.by.account, new Map()),
  ]) {
    const s = await start(chapters(), [], true);
    let puts = 0;
    s.d.net = async (asked, go) => {
      if (asked.startsWith("PUT /api/sync") && ++puts === 1) await stop(s);
      return go();
    };
    assert.match((await s.send()).is, /changed|nobody/);
    assert.ok(puts <= 4, "only what was under way");
    const kept = s.d.syncDb().stored;
    const after = structuredClone(kept);
    s.d.net = (_asked, go) => go();
    await s.once();
    assert.deepEqual(kept, after);
  }
});

test("too large, and a server that fails with one: the others go", async () => {
  const s = await start(chapters());
  const { connection: by } = await s.d.connection();
  const idOf = (unit) => s.d.serverId(by.key, unit);
  const a = await idOf({ kind: "file", file: { id: "a" } });
  const b = await idOf({ kind: "file", file: { id: "b" } });
  by.end();
  s.d.net = async (asked, go) => {
    if (asked === `PUT /api/sync/items/${a}`)
      return Response.json({ error: "too-large" }, { status: 413 });
    if (asked === `PUT /api/sync/items/${b}`)
      return Response.json({ error: "not-available" }, { status: 503 });
    return go();
  };
  assert.equal((await s.send()).is, "not-available");
  assert.deepEqual([...s.memory.left.all()], [['["a"]', "too-large"]]);
  assert.deepEqual(Object.keys((await s.there()).files), ["c"]);
  for (const text of ["One.", "Two."]) {
    s.write("c", text);
    assert.equal((await s.send()).is, "not-available");
  }
  assert.equal(s.memory.left.all().get('["b"]'), "refused");
  s.d.asked.length = 0;
  assert.equal((await s.send()).is, "done");
  assert.deepEqual(s.d.asked, []);
  // Changed, they are tried again.
  s.d.net = (_asked, go) => go();
  s.write("a", "Short.");
  s.write("b", "Short, too.");
  assert.equal((await s.send()).is, "done");
  assert.equal(s.memory.left.all().size, 0);
  await s.same();
});

test("a server that is away gets few requests", async () => {
  const docs = Array.from({ length: 30 }, (_, i) => file(`f${i}`, `Text ${i}`));
  const s = await start(docs);
  s.d.net = async (asked, go) =>
    asked.startsWith("PUT /api/sync")
      ? Response.json({ error: "not-available" }, { status: 503 })
      : go();
  s.d.asked.length = 0;
  assert.equal((await s.once()).is, "not-available");
  assert.ok(s.d.asked.length < 10);
  assert.equal(s.memory.left.all().size, 0);
});

/** The server's id of an item. */
async function idOf(s, unit) {
  const { connection: by } = await s.d.connection();
  const id = await s.d.serverId(by.key, unit);
  by.end();
  return id;
}
const aFile = (id) => ({ kind: "file", file: { id } });
const aVersion = (file, id) => ({ kind: "version", file, revision: { id } });
const says = (status, error, more) => () =>
  Response.json({ error, ...more }, { status });
const away = says(503, "not-available");
const DAY = "2027-01-04T10:00:00.000Z";
/** What another device of the writer sends. */
async function sentElsewhere(s, unit, base = 1) {
  const { connection: by } = await s.d.connection();
  const id = await s.d.serverId(by.key, unit);
  const { key = await s.d.newItemKey(by.key, id) } = await s.d.fetchItem(
    by,
    id,
    0,
  );
  const said = await s.d.saveUnit(by, unit, { base, restored: 0, key });
  assert.equal(said.is, "ok");
  by.end();
}

test("one item that can't be asked for, or never gets an answer, holds up nothing else", async () => {
  for (const [method, fails] of [
    ["GET", away],
    ["GET", lost],
    ["PUT", away],
    ["PUT", lost],
  ]) {
    const s = await start(chapters(), ["Part 1"]);
    await s.send();
    const id = await idOf(s, aFile("a"));
    if (method === "GET") {
      s.write("a", "Whose answer is lost.");
      s.d.net = once(`PUT /api/sync/items/${id}`, unanswered);
      await s.send();
    }
    s.d.net = (asked, go) =>
      asked === `${method} /api/sync/items/${id}` ? fails() : go();
    s.write("a", "Not to be had.");
    s.write("b", "Long.");
    s.change("b", (x) => ({ ...x, folder: "" }));
    s.delete("c");
    assert.equal((await s.send()).is, "not-available");
    const { files, deleted, list } = await s.there().catch(() => ({}));
    if (method === "PUT") {
      assert.equal(files.b.markdown, "Long.");
      assert.deepEqual(deleted, ["c"]);
      assert.ok(!list.places.some(([file, at]) => file === "b" && at));
    }
    // It is tried a few times, and once more when it changed.
    for (const text of ["1", "2", "3"]) {
      s.write("b", text);
      await s.send();
    }
    assert.equal((await s.send()).is, "done");
    s.d.net = (_asked, go) => go();
    assert.equal((await s.there()).files.b.markdown, "3");
    s.write("a", "At last.");
    assert.equal((await s.send()).is, "done");
    await s.same();
  }
});

test("a deleted file that can't be asked for holds up nothing", async () => {
  const s = await start(chapters());
  await s.send();
  s.writing = { ...s.writing, docs: [...s.writing.docs, file("n", "New.")] };
  const id = await idOf(s, aFile("n"));
  s.d.net = once(`PUT /api/sync/items/${id}`, unanswered);
  await s.send();
  s.delete("n");
  s.d.net = (asked, go) =>
    asked === `GET /api/sync/items/${id}` ? away() : go();
  for (const text of ["Goes on, too.", "And on.", "Goes on."]) {
    s.write("a", text);
    assert.equal((await s.send()).is, "not-available");
  }
  // After a few times it is left out.
  assert.equal((await s.send()).is, "done");
  s.d.net = (_asked, go) => go();
  assert.equal((await s.there()).files.a.markdown, "Goes on.");
  s.reload();
  assert.equal((await s.send()).is, "done");
  assert.deepEqual((await s.there()).deleted, ["n"]);
});

test("a file doesn't go before its versions have", async () => {
  const s = await start(chapters());
  const id = await idOf(s, aVersion("a", "v1"));
  s.d.net = (asked, go) =>
    asked === `PUT /api/sync/items/${id}` ? away() : go();
  assert.equal((await s.once()).is, "not-available");
  s.d.net = (_asked, go) => go();
  assert.deepEqual(Object.keys((await s.there()).files).sort(), ["b", "c"]);
  assert.equal((await s.send()).is, "done");
  await s.same();
});

test("a deletion goes after the clock was put back, and an old entry deletes nothing", async () => {
  const s = await start(chapters());
  await s.send();
  s.w.now += 60 * MINUTE;
  s.write("a", "By a clock that is ahead.");
  await s.send();
  s.w.now -= 60 * MINUTE;
  s.delete("a");
  assert.equal((await s.send()).is, "done");
  assert.deepEqual((await s.there()).deleted, ["a"]);
  // Deleted and brought back, with its entry left over and its time moved.
  const [entry] = s.trash;
  s.bringBack("a");
  await s.send();
  s.w.now += 90 * MINUTE;
  s.write("a", "Written later.");
  await s.send();
  s.trash = [{ ...entry, deletedAt: s.w.now + 60 * MINUTE }];
  const docs = s.writing.docs.filter((x) => x.id !== "a");
  s.writing = { ...s.writing, docs };
  assert.equal((await s.send()).is, "done");
  assert.equal((await s.there()).files.a.markdown, "Written later.");
});

test("a file brought back in a round that stopped, and deleted again: the server is told", async () => {
  const s = await start(chapters());
  await s.send();
  const before = await s.d.openNotes(s.by.set);
  // The deletion was noted, and the file is back before it was told.
  const at = new Date(s.w.now).toISOString();
  const deleting = noteDeletion(before.progress, "a", at);
  const progress = settle(deleting, s.writing.docs, false);
  assert.equal(progress.files.get("a").deleted, true);
  await s.d.saveNotes(before, { progress, keys: before.keys });
  s.write("a", "Written since.");
  s.delete("a");
  assert.equal((await s.send()).is, "done");
  assert.deepEqual((await s.there()).deleted, ["a"]);
  // One that another device deleted, and that this one had only in Trash: it
  // may have been back in between.
  const doc = { ...chapters()[1], id: "x" };
  const noted = { rev: 1, deleted: true, sends: [], trashed: false };
  const files = new Map([["x", noted]]);
  const trash = [{ deletedAt: 1, doc }];
  const told = withDeletions({ ...progress, files }, [], trash);
  assert.ok(told.deleting.has("x"));
});

test("deleted for good before a round: the server is told all the same", async () => {
  const s = await start(chapters());
  await s.send();
  s.delete("a");
  s.emptyTrash();
  assert.equal((await s.send()).is, "done");
  assert.deepEqual((await s.there()).deleted, ["a"]);
  assert.equal(s.trash.length, 1);
  // Then the trace goes, too.
  s.write("b", "Goes on.");
  await s.send();
  assert.deepEqual(s.trash, []);
  // One that was sent without an answer.
  s.writing = { ...s.writing, docs: [...s.writing.docs, file("n", "New.")] };
  s.d.net = once("PUT", unanswered);
  await s.send();
  s.delete("n");
  s.emptyTrash();
  s.reload();
  assert.equal((await s.send()).is, "done");
  assert.deepEqual((await s.there()).deleted.sort(), ["a", "n"]);
  // One the server never had.
  s.writing = { ...s.writing, docs: [...s.writing.docs, file("m", "New.")] };
  s.delete("m");
  s.emptyTrash();
  assert.equal((await s.send()).is, "done");
  assert.deepEqual(s.trash, []);
  await s.w.holds();
});

test("deleted for good here, and brought back or changed elsewhere: that stays", async () => {
  // The server knew it was deleted, and another device brings it back.
  const s = await start(chapters());
  await s.send();
  const { a } = (await s.there()).files;
  s.delete("a");
  await s.send();
  await sentElsewhere(s, { kind: "file", file: { ...a, back: 2 } }, 2);
  s.emptyTrash();
  s.write("b", "Goes on.");
  assert.equal((await s.send()).is, "done");
  assert.equal((await s.there()).files.a.markdown, a.markdown);
  assert.deepEqual(s.trash, []);
  // It didn't know yet, and another device goes on writing.
  const t = await start(chapters());
  await t.send();
  const was = (await t.there()).files.a;
  const more = { markdown: "Written elsewhere.", sends: ["elsewhere"] };
  await sentElsewhere(t, { kind: "file", file: { ...was, ...more } });
  t.delete("a");
  t.emptyTrash();
  assert.equal((await t.send()).is, "another-device");
  assert.equal((await t.there()).files.a.markdown, "Written elsewhere.");
});

test("a cleared name whose answer is lost is this device's own", async () => {
  const s = await start(chapters());
  await s.send();
  const notes = await s.d.openNotes(s.by.set);
  const clearing = new Map([['["a","v1"]', DAY]]);
  const progress = { ...notes.progress, clearing };
  await s.d.saveNotes(notes, { progress, keys: notes.keys });
  s.change("a", (x) => ({ ...x, revisions: [] }));
  s.d.net = once("POST", unanswered);
  assert.equal((await s.send()).is, "not-available");
  assert.equal((await s.send()).is, "done");
  // One that another device cleared isn't.
  const t = await start(chapters());
  await t.send();
  const deletion = { sends: [], at: DAY, device: "iPhone" };
  await sentElsewhere(t, {
    ...{ kind: "cleared", file: "a", version: "v1", deletion },
  });
  t.change("a", (x) => ({
    ...x,
    revisions: x.revisions.map((v) => ({ ...v, name: "Anew" })),
  }));
  assert.equal((await t.send()).is, "another-device");
});

test("a deletion goes though the text was written by a clock put back since", async () => {
  const s = await start(chapters());
  s.w.now += 60 * MINUTE;
  s.write("a", "By a clock that is ahead.");
  await s.send();
  s.w.now -= 90 * MINUTE;
  s.write("a", "By one put right.");
  await s.send();
  s.delete("a");
  assert.equal((await s.send()).is, "done");
  assert.deepEqual((await s.there()).deleted, ["a"]);
});

test("a name cleared here is noted by the round, and until then its version stays whole", async () => {
  const s = await start(chapters());
  const clear = () =>
    s.change("a", (x) => ({
      ...x,
      revisions: x.revisions.map(({ name: _, ...v }) => v),
    }));
  // It may have arrived.
  s.d.net = once("PUT", unanswered);
  await s.once();
  s.d.net = (_asked, go) => go();
  assert.deepEqual(s.whole, ["v1"]);
  assert.equal((await s.send()).is, "done");
  assert.deepEqual(s.whole, ["v1"]);
  const before = s.w.now;
  clear();
  assert.equal((await s.send()).is, "done");
  const { progress } = await s.d.openNotes(s.by.set);
  const at = new Date(before).toISOString();
  assert.deepEqual(progress.cleared, new Map([['["a","v1"]', at]]));
  assert.deepEqual(progress.clearing, new Map());
  assert.equal((await s.there()).versions.v1.name, undefined);
  // Thinned out later: nobody asks for it any more, and it isn't noted anew.
  s.w.now += MINUTE;
  s.write("a", "On it goes.");
  s.d.asked.length = 0;
  assert.equal((await s.send()).is, "done");
  assert.equal(s.d.asked.length, 1);
  const { progress: then } = await s.d.openNotes(s.by.set);
  assert.deepEqual(then.cleared, progress.cleared);
});

test("a name cleared while it isn't known whether the version arrived is noted, too", async () => {
  const s = await start(chapters());
  s.d.net = (asked, go) =>
    asked.startsWith("PUT") ? unanswered(asked, go) : go();
  await s.send();
  s.d.net = (_asked, go) => go();
  s.change("a", (x) => ({
    ...x,
    revisions: x.revisions.map(({ name: _, ...v }) => v),
  }));
  assert.equal((await s.send()).is, "done");
  const { progress } = await s.d.openNotes(s.by.set);
  assert.deepEqual([...progress.cleared.keys()], ['["a","v1"]']);
  await s.same();
});

test("an item that can't be read stops only itself, and is left as it is", async () => {
  const s = await start(chapters());
  await s.send();
  const { a } = (await s.there()).files;
  await sentElsewhere(s, { kind: "file", file: { ...a, title: 5 } });
  s.write("a", "Not to be sent.");
  s.write("b", "It was noon.");
  assert.equal((await s.send()).is, "done");
  assert.deepEqual([...s.memory.left.all()], [['["a"]', "unreadable"]]);
  const idA = await idOf(s, aFile("a"));
  const row = (await s.w.rows("item")).find(({ id }) => id === idA);
  assert.equal(row.version, 2);
  // It isn't asked for again before it was changed here.
  s.write("c", "It snowed.");
  s.d.asked.length = 0;
  assert.equal((await s.send()).is, "done");
  assert.equal(s.d.asked.length, 1);
  s.write("a", "Nor this.");
  s.d.asked.length = 0;
  assert.equal((await s.send()).is, "done");
  assert.ok(s.d.asked.some((asked) => asked.startsWith("GET")));
});

test("if nothing can be read, it isn't the items: the round stops", async () => {
  const docs = ["a", "b", "c", "d", "e"].map((id) => file(id, `Text ${id}.`));
  const s = await start(docs);
  await s.send();
  const { files } = await s.there();
  for (const one of Object.values(files))
    await sentElsewhere(s, { kind: "file", file: { ...one, title: 5 } });
  for (const { id } of docs) s.write(id, "Not to be sent.");
  assert.equal((await s.send()).is, "damaged");
});

test("what waits for room in the account doesn't wait longer after the clock was put back", async () => {
  const { leftOut } = await loadTs("core/sync/sending.ts");
  const left = leftOut();
  const said = { is: "full", used: 1, limit: 1 };
  left.full('["a"]', 600 * MINUTE, said);
  left.look([], 605 * MINUTE);
  assert.equal(left.isFull(), said);
  left.look([], 5 * MINUTE);
  assert.equal(left.isFull(), null);
  assert.equal(left.all().size, 0);
});

/** What stops a round, and with it all that comes after. */
const STOPS = {
  "the look at other tabs fails": {
    is: "behind",
    before: (s) => (s.here.isBehind = () => Promise.reject(Error("no"))),
  },
  "the notes are of another account": {
    is: "damaged",
    async before(s) {
      const { stored } = s.d.syncDb();
      const name = `${s.by.set}.about`;
      stored.set(name, { ...stored.get(name), account: "b2".repeat(16) });
    },
  },
  "a deletion this device didn't make": {
    is: "another-device",
    async before(s) {
      const { sends } = (await s.there()).files.a;
      const deletion = { sends, at: DAY, device: "iPhone" };
      await sentElsewhere(s, { kind: "deleted", file: "a", deletion });
    },
  },
  "a version from a newer app": {
    is: "newer",
    async before(s) {
      const { a } = (await s.there()).files;
      await sentElsewhere(s, { kind: "file", file: { ...a, format: 2 } });
    },
  },
  "an older version than the server said": {
    is: "damaged",
    async before(s) {
      const { connection: by } = await s.d.connection();
      const id = await s.d.serverId(by.key, aFile("a"));
      let old;
      s.d.net = async (_asked, go) => {
        const answer = await go();
        const bytes = await answer.clone().arrayBuffer();
        const { status, headers } = answer;
        old = () => new Response(bytes, { status, headers });
        return answer;
      };
      await s.d.fetchItem(by, id, 0);
      by.end();
      s.d.net = once("PUT", unanswered);
      s.write("a", "Whose answer is lost.");
      await s.send();
      s.d.net = (asked, go) => (asked.startsWith("GET") ? old() : go());
    },
  },
  "too many requests": {
    ...{ is: "wait", seconds: 60 },
    put: says(429, "too-many"),
  },
  "too much in an hour": {
    ...{ is: "wait", seconds: 700 },
    put: says(429, "later", { seconds: 700 }),
  },
  "too much in a day": {
    ...{ is: "wait", seconds: 7000 },
    put: says(429, "today", { seconds: 7000 }),
  },
};
for (const [what, { before, put, ...end }] of Object.entries(STOPS))
  test(`it stops: ${what}`, async () => {
    const s = await start(chapters());
    const { isBehind } = s.here;
    assert.equal((await s.send()).is, "done");
    await before?.(s);
    if (put) s.d.net = (asked, go) => (asked.startsWith("PUT") ? put() : go());
    s.write("a", "Not to be sent.");
    assert.deepEqual(await s.send(), end);
    s.here.isBehind = isBehind;
    s.d.net = (_asked, go) => go();
    const rows = await s.there().catch(() => null);
    assert.notEqual(rows?.files.a?.markdown, "Not to be sent.");
  });

test("only a part of what was there before is told: that is something, too", async () => {
  const s = await start(chapters());
  s.d.net = async (_asked, go) => {
    const page = await (await go()).json();
    return Response.json({ ...page, more: true, next: 1 });
  };
  assert.equal((await s.send()).is, "not-empty");
});

test("Trash can't be read: nothing is taken for deleted, and the rest goes", async () => {
  const s = await start(chapters());
  await s.send();
  s.delete("a");
  s.write("b", "Goes on.");
  const { trash } = s.here;
  s.here.trash = () => Promise.reject(Error("no"));
  assert.equal((await s.send()).is, "done");
  s.here.trash = trash;
  const { files, deleted } = await s.there();
  assert.equal(files.b.markdown, "Goes on.");
  assert.deepEqual(deleted, []);
});

test("a text the server lost, in a version that isn't newer: no endless tries", async () => {
  const s = await start(chapters());
  await s.send();
  s.write("a", "Whose answer is lost.");
  s.d.net = once("PUT", unanswered);
  await s.send();
  s.d.asked.length = 0;
  s.d.net = (asked, go) =>
    asked.startsWith("GET") ? says(404, "lost", { version: 1 })() : go();
  assert.equal((await s.once()).is, "not-available");
  assert.ok(s.d.asked.length < 5);
});

test("a full account: folders still go, and new files are tried again after a while", async () => {
  const s = await start(chapters(), ["Part 1"]);
  await s.send();
  await s.w.db.prepare("UPDATE account SET used = 100000000").run();
  const long = file("d", "New. ".repeat(2000));
  s.writing = { ...s.writing, docs: [...s.writing.docs, long] };
  assert.equal((await s.send()).is, "full");
  s.change("a", (x) => ({ ...x, folder: "Part 1" }));
  await s.send();
  const { places } = (await s.there()).list;
  assert.ok(places.find(([id]) => id === "a")[1]);
  await s.w.db.prepare("UPDATE account SET used = 1000").run();
  assert.equal((await s.there()).files.d, undefined);
  await s.send();
  assert.equal((await s.there()).files.d, undefined);
  s.w.now += 10 * MINUTE;
  assert.equal((await s.send()).is, "done");
  assert.ok((await s.there()).files.d);
});

test("a full account: what is there is changed, what is new waits", async () => {
  const s = await start([...chapters(), file("long", "Night. ".repeat(9000))]);
  await s.send();
  await s.w.db.prepare("UPDATE account SET used = 100000000").run();
  s.writing.docs.push(file("d", "New."));
  s.write("a", "It was dark.");
  const end = await s.send();
  assert.deepEqual(end, { is: "full", used: 100000000, limit: 100000000 });
  const { files } = await s.there();
  assert.equal(files.a.markdown, "It was dark.");
  assert.equal(files.d, undefined);
  // Nor is anything else that is new tried for a while.
  s.d.asked.length = 0;
  s.writing = { ...s.writing, docs: [...s.writing.docs, file("e", "Newer.")] };
  await s.send();
  // The list takes hardly any room.
  const list = `PUT /api/sync/items/${await idOf(s, { kind: "list" })}`;
  const others = s.d.asked.filter((x) => x.startsWith("PUT") && x !== list);
  assert.deepEqual(others, []);
  // Something is deleted there: at once.
  s.delete("long");
  await s.w.db.prepare("UPDATE account SET used = 90000000").run();
  assert.equal((await s.send()).is, "done");
  assert.deepEqual(
    Object.keys((await s.there()).files).sort(),
    s.writing.docs.map((x) => x.id).sort(),
  );
});

test("no room for the notes: nothing is sent, and nothing else is hurt", async () => {
  const s = await start(chapters());
  const before = structuredClone(s.d.syncDb().stored);
  s.d.syncDb().refused = true;
  assert.equal((await s.once()).is, "no-room");
  assert.ok(!s.d.asked.some((asked) => asked.startsWith("PUT /api/sync")));
  assert.deepEqual(s.d.syncDb().stored, before);
  s.d.syncDb().refused = false;
  assert.equal((await s.send()).is, "done");
  await s.same();
});

test("a restored server stops it, and one restored before doesn't", async () => {
  const restore = async (s) => {
    await s.w.db.prepare("UPDATE site SET restored = 1").run();
    const bytes = Buffer.from('{"site":"live","restored":1}');
    s.w.files.set("site", { ...s.w.files.get("site"), bytes });
  };
  const s = await start(chapters(), [], true);
  await s.send();
  await restore(s);
  s.write("a", "Later.");
  assert.deepEqual(await s.send(), { is: "restored", restored: 1 });
  const fresh = await start(chapters(), [], true);
  await restore(fresh);
  assert.deepEqual(await fresh.send(), { is: "done" });
  const rows = await fresh.w.rows("item");
  assert.ok(rows.every((row) => row.version >= 2 ** 32));
});

test("a file with 2,500 versions is deleted with all of them", async () => {
  const revisions = Array.from({ length: 2500 }, (_, i) =>
    named(`v${i}`, `Text ${i}`),
  );
  const s = await start([file("a", "It was night."), file("b", "Day.")]);
  await s.send();
  // Noted as sent: only the deletion is tried here.
  const notes = await s.d.openNotes(s.by.set);
  const versions = new Map(
    revisions.map((v) => [
      JSON.stringify(["a", v.id]),
      { rev: 1, print: "p", named: true },
    ]),
  );
  await s.d.saveNotes(notes, {
    progress: { ...notes.progress, versions },
    keys: notes.keys,
  });
  s.delete("a");
  s.d.asked.length = 0;
  assert.equal((await s.send()).is, "done");
  assert.deepEqual(
    s.d.asked.map((asked) => asked.split("/").at(-1)),
    ["versions", "versions", "delete", s.d.asked.at(-1).split("/").at(-1)],
  );
});

/** The server's row of a unit, changed behind everybody's back. */
async function spoil(s, unit, set) {
  const { connection: by } = await s.d.connection();
  const id = await s.d.serverId(by.key, unit);
  by.end();
  if (set)
    await s.w.db.prepare(`UPDATE item SET ${set} WHERE id = ?1`).bind(id).run();
  return id;
}
const A = { kind: "file", file: { id: "a" } };
const V1 = { kind: "version", file: "a", revision: { id: "v1" } };

test("a text the server lost is sent again", async () => {
  const s = await start(chapters());
  await s.send();
  s.write("a", "It was dark.");
  const id = await spoil(s, A);
  s.d.net = once("PUT", unanswered);
  assert.equal((await s.send()).is, "not-available");
  for (const name of [...s.w.files.keys()])
    if (name.includes(id)) s.w.files.delete(name);
  assert.equal((await s.send()).is, "done");
  await s.same();
  assert.ok((await s.w.rows("item")).some((row) => row.version === 3));
});

test("a version whose text the server let go of is sent again", async () => {
  const s = await start(chapters());
  await s.send();
  await spoil(s, V1, "state = 'emptied', version = 2, save = '', size = 0");
  s.change("a", (x) => ({
    ...x,
    revisions: x.revisions.map((v) => ({ ...v, name: "First" })),
  }));
  assert.equal((await s.send()).is, "done");
  assert.equal((await s.there()).versions.v1.name, "First");
});

test("a server that has less than it had stops it", async () => {
  const s = await start(chapters());
  await s.send();
  const id = await spoil(s, A);
  const row = (await s.w.rows("item")).find((row) => row.id === id);
  s.write("a", "It was dark.");
  await s.send();
  await spoil(s, A, `version = 1, save = '${row.save}', size = ${row.size}`);
  s.write("a", "It was light.");
  assert.deepEqual(await s.send(), { is: "damaged" });
});

test("the folders go only once the files that were in them have", async () => {
  const s = await start(chapters(), ["Part 1"]);
  await s.send();
  s.delete("b");
  s.writing = { ...s.writing, folders: [] };
  s.d.net = async (asked, go) =>
    asked.startsWith("POST")
      ? Response.json({ error: "not-available" }, { status: 503 })
      : go();
  assert.equal((await s.send()).is, "not-available");
  const parts = async () =>
    (await s.there()).list.folders.filter((f) => f.name === "Part 1").length;
  assert.equal(await parts(), 1);
  s.d.net = (_asked, go) => go();
  assert.equal((await s.send()).is, "done");
  assert.equal(await parts(), 0);
});

test("another device's deletion isn't taken for this one's", async () => {
  const s = await start(chapters());
  await s.send();
  const { connection: by } = await s.d.connection();
  const deletion = { sends: ["one"], at: "2027-01-04T10:00:00.000Z" };
  const unit = {
    kind: "deleted",
    file: "a",
    deletion: { ...deletion, device: "iPhone, Safari" },
  };
  const id = await s.d.serverId(by.key, unit);
  const { key } = await s.d.fetchItem(by, id, 0);
  await s.d.saveUnit(by, unit, { base: 1, restored: 0, key });
  by.end();
  s.delete("a");
  assert.deepEqual(await s.send(), { is: "another-device" });
});

test("while nobody answers, the notes don't pile up", async () => {
  const s = await start(chapters());
  await s.send();
  s.d.net = lost;
  for (const text of ["One.", "Two.", "Three."]) {
    s.write("a", text);
    assert.equal((await s.send()).is, "no-answer");
  }
  const { progress } = await s.d.openNotes(s.by.set);
  assert.equal(progress.sent.get("a").length, 1);
});

test("the first notes of new keys spare what those of the earlier ones did", async () => {
  const s = await start(chapters());
  const old = "52".repeat(16);
  await s.d.switchSending(old, s.by.account, true);
  const cleared = new Map([['["a","v9"]', "2027-01-04T10:00:00.000Z"]]);
  const from = await s.d.openNotes(old);
  const progress = { ...from.progress, cleared };
  await s.d.saveNotes(from, { progress, keys: new Map() });
  assert.deepEqual(await s.send(), { is: "done" });
  const { progress: now } = await s.d.openNotes(s.by.set);
  assert.deepEqual(now.cleared, cleared);
});

test("an item keeps the key it was first sent with", async () => {
  const s = await start(chapters());
  const id = await spoil(s, A);
  s.d.net = once(`PUT /api/sync/items/${id}`, unanswered);
  assert.equal((await s.send()).is, "not-available");
  const keyOf = async () =>
    (await s.w.rows("item")).find((row) => row.id === id).key;
  const key = await keyOf();
  // The notes have another one by now.
  const notes = await s.d.openNotes(s.by.set);
  const keys = new Map([...notes.keys].filter(([of]) => of !== id));
  await s.d.saveNotes(notes, { progress: notes.progress, keys });
  s.reload();
  assert.equal((await s.send()).is, "done");
  s.write("a", "Later.");
  assert.equal((await s.send()).is, "done");
  assert.equal(await keyOf(), key);
  await s.same();
});

test("many files go in several plans, and none where there is no room", async () => {
  const docs = Array.from({ length: 45 }, (_, i) =>
    file(`f${i}`, `Text ${i}`, { folder: "Part 1" }),
  );
  const s = await start(docs, ["Part 1"]);
  quota = 1000;
  try {
    assert.deepEqual(await s.once(), { is: "no-room" });
    assert.ok(!s.d.asked.some((asked) => asked.startsWith("PUT")));
  } finally {
    quota = 1e12;
  }
  let rounds = 0;
  while ((await s.once()).is === "again") rounds++;
  assert.equal(rounds, 2);
  await s.same();
});
