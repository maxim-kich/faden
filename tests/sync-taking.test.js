// Two devices of one writer that send and take in (src/platform/sync/), each
// with the app's own session, storage and notes, against the server's own code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADA, codeIn } from "./account-site.js";
import { device } from "./account-app.js";
import { loadTs } from "./load-ts.js";
import { putBack, savedRows, site } from "./locked-files-site.js";
import { restore } from "../scripts/restore-accounts.mjs";
import { clone, memory, size, tab } from "./store-memory.js";
import { file, named } from "./sync-devices.js";

const { createSession } = await loadTs("core/session.ts");
const { initialWorkspace, makeDoc } = await loadTs("workspace.ts");
const { BATCH_KEY } = await loadTs("store/saved.ts");
const { changesPage } = await loadTs("syncPage.ts");
const { deleteFile } = await loadTs("core/files.ts");
const { withFileBack } = await loadTs("core/bringBack.ts");

Object.defineProperty(globalThis.navigator, "locks", {
  configurable: true,
  value: { request: async (_name, _how, run) => run({}) },
});
let quota = 1e12;
Object.defineProperty(globalThis.navigator, "storage", {
  configurable: true,
  value: { estimate: async () => ({ quota, usage: 0 }) },
});
const never = new Promise(() => {});

/** Two devices with the same keys. The server is empty before each test. */
let shared;
/** All that were ever sent, for the ids. */
let sends = 0;
async function make() {
  const w = await site();
  await w.invite(ADA);
  const signIn = async () => {
    const d = await device(w);
    await d.askForCode(ADA, w.now);
    await d.enterCode(codeIn((await w.sent()).at(-1).text), w.now);
    return d;
  };
  const first = await signIn();
  const made = await first.newRecoveryKey();
  assert.equal((await made.save()).keys, "ready");
  w.now += 5 * 60_000;
  const second = await signIn();
  assert.equal((await second.openWithRecoveryKey(made.code)).keys, "ready");
  return { w, first, second };
}

/** The app on one device, opened with what is stored there. */
async function app(d, name, { w }) {
  const { connection: by } = await d.connection();
  const rules = await d.rounds();
  const mem = memory();
  const { transact } = mem;

  const a = {
    d,
    mem,
    rules,
    session: null,
    /** What the writer does while a batch is being worked out. */
    onAsked: null,
    trash: [],
    /** Says why Trash can't take an entry. */
    refusesTrash: () => null,
    /** Copies of the whole writing, as [what, "pending" or "counts"]. */
    copies: new Map(),
    refusesCopy: () => null,
    spared: [],
    version: "1",
    writes: 0,
    /** What the page does as its writing changes. */
    shown: {
      prepare: async () => {},
      ready: () => true,
      show: (tell) => tell(),
    },
    /** The page is closed at this moment: each write of the notes or of the
     *  writing has one before it and one after. */
    closeAt: Infinity,
    moments: 0,
    /** What was being written then. */
    at: "",
    async open() {
      a.closeAt = Infinity;
      a.moments = 0;
      a.at = "";
      const storage = tab(mem);
      a.memory = rules.begin();
      a.session = createSession({
        track: (_before, after) => after,
        save: (writing) => storage.save(writing),
        slow: () => never,
      });
      a.newer = storage.newer;
      a.hasBatch = storage.hasBatch;
      a.page = changesPage({
        session: a.session,
        page: () => a.shown,
        newer: storage.newer,
        pause: 0,
      });
      const stored = await storage.load();
      a.session.set(stored ?? initialWorkspace(false));
      assert.equal(await a.session.save(), true);
    },
    get writing() {
      return a.session.get();
    },
    doc: (id) => a.writing.docs.find((x) => x.id === id),
    async change(id, extra) {
      w.now += 60_000;
      const updated = new Date(w.now).toISOString();
      a.session.set((w) => ({
        ...w,
        docs: w.docs.map((x) =>
          x.id === id ? { ...x, updated, ...extra } : x,
        ),
      }));
      assert.equal(await a.session.save(), true);
    },
    async put(docs, folders = []) {
      a.session.set((w) => ({ ...w, docs, folders, activeId: docs[0].id }));
      assert.equal(await a.session.save(), true);
    },
    /** The writer deletes a file: a copy goes to Trash first. */
    async remove(...ids) {
      for (const id of ids)
        a.trash.push({
          version: 1,
          id: `trash ${++sends}`,
          deletedAt: w.now,
          doc: clone(a.doc(id)),
        });
      a.session.set((w) =>
        ids.reduce((w, id) => deleteFile(w, id, makeDoc), w),
      );
      return a.session.save();
    },
    /** And brings it back. */
    async restore(id) {
      const entry = a.trash.find(({ doc }) => doc.id === id);
      const doc = clone(entry.doc);
      // As the app does (core/bringBack.ts): the deletion is stored first.
      if (!(await a.session.save()) || a.doc(id)) return false;
      a.session.set((w) => withFileBack(w, doc, makeDoc).workspace);
      const isSaved = await a.session.save();
      if (isSaved) a.trash = a.trash.filter((one) => one !== entry);
      return isSaved;
    },
    here: {
      isBehind: async () => !!(await a.newer()),
      stored: () => a.session.stored(),
      trash: async () => a.trash,
      forgetTrace: async () => {},
      spare: (ids) => a.spared.push(...ids),
      device: `${name}, Safari`,
      newId: () => `${name}-${++sends}`,
      now: () => w.now,
      taking: {
        quiet: () => a.page.quiet(),
        isUnsaved: () => a.page.isUnsaved(),
        hasBatch: (...batch) => a.hasBatch(...batch),
        write(...change) {
          a.writes++;
          return a.page.write(...change);
        },
        trash: {
          async keep(entries) {
            if (isClosed("before Trash")) return never;
            for (const entry of entries) {
              const why = a.refusesTrash(entry);
              if (why) throw why;
            }
            const had = new Set(a.trash.map(({ id }) => id));
            const ids = entries.map(({ id }) => id);
            const others = a.trash.filter(({ id }) => !ids.includes(id));
            a.trash = [...others, ...clone(entries)];
            if (isClosed("after Trash")) return never;
            return ids.filter((id) => !had.has(id));
          },
          async remove(id) {
            a.trash = a.trash.filter((entry) => entry.id !== id);
          },
        },
        copies: {
          newId: () => `copy ${++sends}`,
          async keep(id, writing) {
            if (isClosed("before the copy")) return never;
            const why = a.refusesCopy();
            if (why) throw why;
            a.copies.set(id, [clone(writing), "pending"]);
            if (isClosed("after the copy")) return never;
          },
          // As in the app, neither ever fails.
          async count(id) {
            const copy = a.copies.get(id);
            if (copy) a.copies.set(id, [copy[0], "counts"]);
          },
          drop: async (id) => void a.copies.delete(id),
        },
        nameOf: ({ why, device: from }) =>
          why === "original text"
            ? { name: "Original" }
            : {
                name: `From ${from.split(",")[0]}`,
                description: "Changed on both devices",
              },
        isKept: () => true,
        blank: () => file("blank", "", { title: "Untitled" }),
        get version() {
          return a.version;
        },
      },
    },
    /** One round. "closed" if the page was closed in the middle of it. */
    round: () =>
      Promise.race([
        rules.sendRound(a.here, a.memory),
        (a.closed = new Promise((done) => {
          a.onClosed = () => done({ is: "closed" });
        })),
      ]),
    async sync() {
      for (let i = 0; i < 20; i++) {
        const end = await a.round();
        if (end.is !== "again") return end.is;
      }
      return "it never ends";
    },
    notes: () => d.openNotes(by.set),
  };
  const isClosed = (what) => {
    if (a.at) return true;
    if (++a.moments < a.closeAt) return false;
    a.at = what;
    a.onClosed();
    return true;
  };
  mem.transact = async (mode, body) => {
    const what = mode === "readwrite" && "the writing";
    if (what && isClosed(`before ${what}`)) return never;
    const given = await transact(mode, body);
    return what && isClosed(`after ${what}`) ? never : given;
  };
  await d.openAbout(by.set);
  d.syncDb().stored = new Map();
  let half = 0;
  d.syncDb().closed = () =>
    isClosed(`${half++ % 2 ? "after" : "before"} the notes`);
  await d.switchSending(by.set, by.account, true);
  await a.open();
  return a;
}
async function start(docs, folders) {
  shared ??= await make();
  const { w, first, second } = shared;
  for (const d of [first, second]) d.net = (_asked, send) => send();
  await w.db.prepare("DELETE FROM item").run();
  for (const name of [...w.files.keys()])
    if (name.startsWith("files/")) w.files.delete(name);
  const none = "used = 0, rows_until = 0, bytes_until = 0";
  await w.db.prepare(`UPDATE account SET ${none}`).run();
  const mac = await app(first, "Mac", shared);
  const iPhone = await app(second, "iPhone", shared);
  await mac.put(docs, folders);
  assert.equal(await mac.sync(), "done");
  return { w, mac, iPhone };
}
const inTrash = (x) => x.trash.map(({ doc }) => doc.markdown);
const full = () => new DOMException("Full.", "QuotaExceededError");

/** What the writer sees on a device, whatever the order it came in. The Welcome
 *  and empty files stay where they are. */
const seen = ({ rules, writing: { docs, folders } }) => ({
  folders: [...folders].sort(),
  files: docs
    .filter((doc) => !rules.isUntouched(doc))
    .map(({ id, title, folder, markdown, revisions = [] }) => ({
      ...{ id, title, folder, markdown },
      versions: revisions
        .filter((v) => v.name)
        .map((v) => `${v.id} ${v.name}: ${v.markdown}`)
        .sort(),
    }))
    .sort((x, y) => (x.id < y.id ? -1 : 1)),
});

test("a second device gets all the writing, and what each changes comes to the other", async () => {
  const chapter = file("a", "One.", { revisions: [named("v1", "First.")] });
  const { mac, iPhone } = await start(
    [chapter, file("b", "Two.", { folder: "Notes" })],
    ["Notes", "Empty"],
  );
  assert.equal(await iPhone.sync(), "done");
  assert.deepEqual(seen(iPhone), seen(mac));
  assert.equal(seen(iPhone).files.length, 2);
  // It is on the disk, and there is nothing more to take in or to send.
  const { writes } = iPhone;
  await iPhone.open();
  assert.equal(await iPhone.sync(), "done");
  assert.equal(iPhone.writes, writes);
  assert.deepEqual(seen(iPhone), seen(mac));

  await mac.change("a", { markdown: "One, on the Mac." });
  await iPhone.change("b", { markdown: "Two, on the iPhone." });
  for (const x of [mac, iPhone, mac]) assert.equal(await x.sync(), "done");
  assert.deepEqual(seen(iPhone), seen(mac));
  assert.equal(mac.doc("a").markdown, "One, on the Mac.");
  assert.equal(mac.doc("b").markdown, "Two, on the iPhone.");
  // Each item keeps the key it was locked with first.
  const [here, there] = [await iPhone.notes(), await mac.notes()];
  assert.ok(here.keys.size >= 4);
  assert.deepEqual([...here.keys].sort(), [...there.keys].sort());
});

test("the page may be closed before and after each write of taking in: both devices end with the same writing, and no text is lost", async () => {
  const { mac, iPhone } = await start([
    file("a", "One."),
    file("b", "Two."),
    file("c", "Three."),
  ]);
  assert.equal(await iPhone.sync(), "done");
  const places = new Set();
  let isOver = false;
  for (let n = 1; !isOver; n++) {
    assert.ok(n < 60, "every moment was tried");
    await iPhone.change("c", { markdown: `Three, on the iPhone, ${n}.` });
    await iPhone.change("b", { markdown: `Two, ${n}.` });
    await mac.change("a", { markdown: `One, ${n}.` });
    await mac.change("c", { markdown: `Three, on the Mac, ${n}.` });
    assert.equal(await mac.sync(), "done");
    iPhone.moments = 0;
    iPhone.closeAt = n;
    const end = await iPhone.sync();
    isOver = end === "done";
    assert.ok(isOver || end === "closed", end);
    if (!isOver) places.add(iPhone.at);
    await iPhone.open();
    const where = `closed at moment ${n}, ${[...places].at(-1)}`;
    for (const x of [iPhone, mac, iPhone])
      assert.equal(await x.sync(), "done", where);
    assert.deepEqual(seen(iPhone), seen(mac), where);
    assert.equal(mac.doc("a").markdown, `One, ${n}.`, where);
    assert.equal(mac.doc("b").markdown, `Two, ${n}.`, where);
    // The later text stands, and the other is a version, once.
    assert.equal(mac.doc("c").markdown, `Three, on the Mac, ${n}.`, where);
    const kept = mac.doc("c").revisions.filter((v) => v.name);
    const mine = kept.filter((v) => v.markdown.includes(`iPhone, ${n}.`));
    assert.deepEqual(
      mine.map((v) => v.name),
      ["From iPhone"],
      where,
    );
    assert.equal((await iPhone.notes()).progress.expecting, undefined);
  }
  assert.deepEqual([...places].sort(), [
    "after the notes",
    "after the writing",
    "before the notes",
    "before the writing",
  ]);
});

test("closed at any moment while all of the writing comes to an empty Faden, it goes on where it was", async () => {
  const docs = Array.from({ length: 23 }, (_, i) =>
    file(`f${i}`, `Text ${i}.`, {
      folder: i % 2 ? "Odd" : "",
      ...(i % 5 || { revisions: [named(`v${i}`, `Before ${i}.`)] }),
    }),
  );
  const { mac, iPhone } = await start(docs, ["Odd"]);
  let closings = 0;
  for (; ; closings++) {
    assert.ok(closings < 60, "it gets on");
    iPhone.moments = 0;
    iPhone.closeAt = 1 + closings;
    const end = await iPhone.sync();
    if (end === "done") break;
    assert.equal(end, "closed");
    await iPhone.open();
  }
  // Not in the next test.
  iPhone.closeAt = Infinity;
  assert.ok(closings > 3);
  assert.deepEqual(seen(iPhone), seen(mac));
  assert.equal(await mac.sync(), "done");
  assert.deepEqual(seen(iPhone), seen(mac));
});

test("a writer who types while a batch is worked out is never overtaken: it is worked out again, or later, and what they wrote is sent", async () => {
  const { mac, iPhone } = await start([file("a", "One."), file("b", "Two.")]);
  assert.equal(await iPhone.sync(), "done");
  await mac.change("a", { markdown: "One, on the Mac." });
  assert.equal(await mac.sync(), "done");
  let typed = 0;
  let times = 1;
  iPhone.d.net = async (asked, send) => {
    const answer = await send();
    if (/^GET .*items/.test(asked) || /^GET .*changes/.test(asked))
      if (typed < times)
        await iPhone.change("b", { markdown: `Two, and ${++typed}.` });
    return answer;
  };
  assert.equal(await iPhone.sync(), "done");
  assert.equal(iPhone.doc("a").markdown, "One, on the Mac.");
  assert.equal(await mac.sync(), "done");
  assert.deepEqual(seen(iPhone), seen(mac));

  // Typing each time the page is about to change.
  await mac.change("a", { markdown: "One, once more." });
  assert.equal(await mac.sync(), "done");
  const { write } = iPhone.here.taking;
  iPhone.here.taking.write = async (...change) => {
    await iPhone.change("b", { markdown: "Two, all the time." });
    return write(...change);
  };
  assert.equal(await iPhone.sync(), "busy");
  assert.equal(iPhone.doc("a").markdown, "One, on the Mac.");
  assert.equal((await iPhone.notes()).progress.expecting, undefined);
  assert.equal(await mac.sync(), "done");
  assert.equal(mac.doc("b").markdown, "Two, all the time.");
  iPhone.here.taking.write = write;
  assert.equal(await iPhone.sync(), "done");
  assert.deepEqual(seen(iPhone), seen(mac));
});

test("what came in and finds no room changes nothing, and isn't tried again before 15 minutes; sending goes on", async () => {
  const { w, mac, iPhone } = await start([
    file("a", "One."),
    file("b", "Two."),
  ]);
  assert.equal(await iPhone.sync(), "done");
  await mac.change("a", { markdown: "long ".repeat(4000) });
  assert.equal(await mac.sync(), "done");
  const used = () =>
    [...iPhone.mem.map.values()].reduce((n, v) => n + size(v), 0);
  iPhone.mem.limit = used() + 3000;
  await iPhone.change("b", { markdown: "Two, on the iPhone." });
  const { writes } = iPhone;
  assert.equal(await iPhone.sync(), "no-room");
  assert.equal(iPhone.writes, writes + 1);
  assert.equal(iPhone.doc("a").markdown, "One.");
  assert.equal(iPhone.session.unsaved(), false);
  assert.equal(await mac.sync(), "done");
  assert.equal(mac.doc("b").markdown, "Two, on the iPhone.");
  // The writer goes on, and it is saved and sent. What waits here is refused,
  // and not sent again and again.
  await iPhone.change("a", { markdown: "One, on the iPhone." });
  await iPhone.change("b", { markdown: "Two, further." });
  assert.equal(await iPhone.sync(), "no-room");
  assert.equal(iPhone.writes, writes + 1);
  assert.equal(await mac.sync(), "done");
  assert.equal(mac.doc("b").markdown, "Two, further.");
  iPhone.mem.limit = Infinity;
  w.now += 15 * 60_000;
  for (const x of [iPhone, mac]) assert.equal(await x.sync(), "done");
  assert.deepEqual(seen(iPhone), seen(mac));

  // The browser says beforehand that there is none: the page isn't touched.
  await mac.change("a", { markdown: "long ".repeat(5000) });
  assert.equal(await mac.sync(), "done");
  quota = 40_000;
  const before = iPhone.writes;
  assert.equal(await iPhone.sync(), "no-room");
  quota = 1e12;
  assert.equal(iPhone.writes, before);
  assert.equal((await iPhone.notes()).progress.expecting, undefined);
  // A clock that is put back doesn't make it wait longer.
  w.now -= 60 * 60_000;
  assert.equal(await iPhone.sync(), "done");
  w.now += 60 * 60_000;
  assert.deepEqual(seen(iPhone), seen(mac));
});

test("without room for the notes of what came in, nothing changes, and what is written here is sent", async () => {
  const { mac, iPhone } = await start([file("a", "One."), file("b", "Two.")]);
  assert.equal(await iPhone.sync(), "done");
  await mac.change("a", { markdown: "One, on the Mac." });
  assert.equal(await mac.sync(), "done");
  await iPhone.change("b", { markdown: "Two, on the iPhone." });
  const { trash, newId } = iPhone.here;
  let asked = 0;
  iPhone.here.trash = () => {
    // The first is before anything is taken in.
    if (++asked > 1) iPhone.d.syncDb().refused = true;
    return trash();
  };
  let ids = 0;
  iPhone.here.newId = () => {
    // The first is the batch's, the next ones are for what is sent.
    if (++ids > 1) iPhone.d.syncDb().refused = false;
    return newId();
  };
  assert.equal(await iPhone.sync(), "no-room");
  assert.equal(iPhone.doc("a").markdown, "One.");
  assert.equal(await mac.sync(), "done");
  assert.equal(mac.doc("b").markdown, "Two, on the iPhone.");
});

for (const closes of [false, true])
  test(`another tab saved one of two files meanwhile${closes ? ", and the page is closed right after" : ""}: neither is stored, and nothing of either side is lost`, async () => {
    const { w, mac, iPhone } = await start([
      file("a", "One."),
      file("b", "Two."),
    ]);
    assert.equal(await iPhone.sync(), "done");
    await mac.change("a", { markdown: "One, on the Mac." });
    await mac.change("b", { markdown: "Two, on the Mac." });
    assert.equal(await mac.sync(), "done");
    const other = tab(iPhone.mem);
    const theirs = await other.load();
    const { write } = iPhone.here.taking;
    let how;
    iPhone.here.taking.write = async (...change) => {
      iPhone.here.taking.write = write;
      w.now += 60_000;
      const updated = new Date(w.now).toISOString();
      const docs = theirs.docs.map((x) =>
        x.id === "a" ? { ...x, updated, markdown: "One, in a tab." } : x,
      );
      await other.save({ ...theirs, docs });
      how = await write(...change);
      if (closes) iPhone.onClosed();
      return closes ? never : how;
    };
    assert.equal(await iPhone.sync(), closes ? "closed" : "behind");
    assert.equal(how, "behind");
    if (closes) await iPhone.open();
    // The other tab's writing was taken over instead.
    assert.equal(iPhone.doc("a").markdown, "One, in a tab.");
    assert.equal(iPhone.doc("b").markdown, "Two.");
    assert.equal(iPhone.session.unsaved(), false);
    for (const x of [iPhone, mac, iPhone]) assert.equal(await x.sync(), "done");
    assert.deepEqual(seen(iPhone), seen(mac));
    assert.equal(mac.doc("b").markdown, "Two, on the Mac.");
    const { markdown, versions } = seen(mac).files[0];
    const texts = [markdown, ...versions].join();
    assert.match(texts, /One, in a tab\./);
    assert.match(texts, /One, on the Mac\./);
  });

test("another tab's writing, taken over while a batch it refused is being saved, isn't taken for the batch", async () => {
  const { w, mac, iPhone } = await start([file("a", "One.")]);
  assert.equal(await iPhone.sync(), "done");
  const storage = tab(iPhone.mem);
  const writing = await storage.load();
  await mac.change("a", { markdown: "One, on the Mac." });
  assert.equal(await mac.sync(), "done");
  // The later text, by another tab of the iPhone.
  w.now += 60_000;
  const updated = new Date(w.now).toISOString();
  const docs = writing.docs.map((doc) =>
    doc.id === "a" ? { ...doc, updated, markdown: "One, in a tab." } : doc,
  );
  let took;
  iPhone.shown.show = (tell) => {
    tell();
    iPhone.shown.show = (tell) => tell();
    // Its message comes while the batch is being saved.
    took = iPhone.session.adopt(iPhone.newer);
  };
  const { write } = iPhone.here.taking;
  let how;
  iPhone.here.taking.write = async (...change) => {
    iPhone.here.taking.write = write;
    await storage.save({ ...writing, docs });
    return (how = await write(...change));
  };
  assert.equal(await iPhone.sync(), "behind");
  assert.equal(await took, "adopted");
  assert.equal(how, "behind");
  for (const x of [iPhone, mac, iPhone]) assert.equal(await x.sync(), "done");
  assert.deepEqual(seen(iPhone), seen(mac));
  assert.equal(mac.doc("a").markdown, "One, in a tab.");
});

test("signed out while the page gets ready: nothing is changed any more, and nothing of it goes on listening", async () => {
  for (const what of ["stopped", "the page is gone"]) {
    const { mac, iPhone } = await start([file("a", "One.")]);
    assert.equal(await iPhone.sync(), "done");
    await mac.change("a", { markdown: "One, on the Mac." });
    assert.equal(await mac.sync(), "done");
    const { shown } = iPhone;
    shown.prepare = async () => {
      if (what === "stopped") iPhone.page.stop();
      else iPhone.shown = null;
    };
    assert.equal(await iPhone.sync(), "busy", what);
    assert.equal(iPhone.doc("a").markdown, "One.");
    iPhone.shown = shown;
    shown.prepare = async () => {};
  }
  let heard = 0;
  const subscribe = () => (heard++, () => heard--);
  const page = changesPage({ session: { subscribe, waiting: () => false } });
  assert.equal(heard, 1);
  page.stop();
  assert.equal(heard, 0);
  assert.equal(await page.quiet(), false);
});

test("typed in while a batch finds no room: it stays on the page, and once there is room nothing is lost", async () => {
  const { mac, iPhone } = await start([file("a", "One."), file("b", "Two.")]);
  assert.equal(await iPhone.sync(), "done");
  await mac.change("a", { markdown: "long ".repeat(4000) });
  assert.equal(await mac.sync(), "done");
  const all = [...iPhone.mem.map.values()];
  iPhone.mem.limit = all.reduce((n, v) => n + size(v), 0) + 3000;
  iPhone.shown.show = (tell) => {
    tell();
    queueMicrotask(() =>
      iPhone.session.set((w) => ({
        ...w,
        docs: w.docs.map((x) =>
          x.id === "b" ? { ...x, markdown: "Two, typed." } : x,
        ),
      })),
    );
  };
  assert.equal(await iPhone.sync(), "behind");
  assert.equal(iPhone.doc("b").markdown, "Two, typed.");
  assert.equal(iPhone.session.unsaved(), true);
  iPhone.mem.limit = Infinity;
  iPhone.shown.show = (tell) => tell();
  assert.equal(await iPhone.session.save(), true);
  await iPhone.change("b", { markdown: "Two, typed on." });
  for (const x of [iPhone, mac]) assert.equal(await x.sync(), "done");
  assert.deepEqual(seen(iPhone), seen(mac));
  assert.equal(mac.doc("b").markdown, "Two, typed on.");
  // What came in isn't taken for a change of the writer's.
  assert.deepEqual(seen(mac).files[0].versions, []);
});

test("a file another device sent just before is taken in, and then sent on it", async () => {
  const { mac, iPhone } = await start([file("a", "One.")]);
  assert.equal(await iPhone.sync(), "done");
  await iPhone.change("a", { markdown: "One, on the iPhone." });
  let isFirst = true;
  iPhone.d.net = async (asked, send) => {
    if (asked.startsWith("PUT") && isFirst) {
      isFirst = false;
      await mac.change("a", { markdown: "One, on the Mac." });
      assert.equal(await mac.sync(), "done");
    }
    return send();
  };
  assert.equal(await iPhone.sync(), "done");
  assert.equal(isFirst, false);
  assert.equal(await mac.sync(), "done");
  assert.deepEqual(seen(iPhone), seen(mac));
  const [doc] = seen(mac).files;
  assert.equal(doc.markdown, "One, on the Mac.");
  // Both texts are versions.
  const kept = doc.versions.map((v) => v.replace(/^\S+ /, "")).sort();
  assert.deepEqual(kept, [
    "From Mac: One, on the Mac.",
    "From iPhone: One, on the iPhone.",
  ]);
});

test("what was sent here comes back with what another device wrote: that waits for a pause", async () => {
  const { mac, iPhone } = await start([file("a", "One.")]);
  assert.equal(await iPhone.sync(), "done");
  await iPhone.change("a", { markdown: "One, on the iPhone." });
  await iPhone.round();
  await mac.put([...mac.writing.docs, file("b", "Two.")]);
  await mac.sync();
  const { taking } = iPhone.here;
  const { quiet } = taking;
  taking.quiet = async () => false;
  assert.equal(await iPhone.sync(), "busy");
  assert.equal(iPhone.doc("b"), undefined);
  taking.quiet = quiet;
  assert.equal(await iPhone.sync(), "done");
  assert.equal(iPhone.doc("b").markdown, "Two.");
});

test("what can't be read here is noted, stops nothing, and is asked for again by the next version of the app only", async () => {
  const { w, mac, iPhone } = await start([
    file("a", "One."),
    file("b", "Two."),
  ]);
  assert.equal(await iPhone.sync(), "done");
  await mac.change("a", { markdown: "One, on the Mac." });
  await mac.change("b", { markdown: "Two, on the Mac." });
  assert.equal(await mac.sync(), "done");
  const { connection: by } = await mac.d.connection();
  const id = await mac.d.serverId(by.key, {
    kind: "file",
    file: { id: "a" },
  });
  let isSpoiled = true;
  iPhone.d.net = async (asked, send) => {
    const answer = await send();
    if (!isSpoiled || !asked.startsWith("GET") || !asked.includes(id))
      return answer;
    const bytes = new Uint8Array(await answer.arrayBuffer());
    bytes[bytes.length - 1] ^= 1;
    return new Response(bytes, { headers: answer.headers });
  };
  const askedFor = () =>
    iPhone.d.asked.splice(0).filter((x) => x.includes(id)).length;
  askedFor();
  assert.equal(await iPhone.sync(), "done");
  assert.equal(askedFor(), 1);
  assert.equal(iPhone.doc("a").markdown, "One.");
  assert.equal(iPhone.doc("b").markdown, "Two, on the Mac.");
  assert.deepEqual([...(await iPhone.notes()).unread], [[id, "1"]]);
  await iPhone.open();
  assert.equal(await iPhone.sync(), "done");
  assert.equal(askedFor(), 0);

  // The next one can't either: once is enough. Nor does it ask for ever while
  // the writer types each time.
  iPhone.version = "2";
  await iPhone.open();
  const { net } = iPhone.d;
  iPhone.d.net = async (asked, send) => {
    const answer = await net(asked, send);
    if (asked.startsWith("GET") && asked.includes(id))
      await iPhone.change("b", { markdown: `Two, ${Math.random()}.` });
    return answer;
  };
  isSpoiled = false;
  assert.equal(await iPhone.sync(), "busy");
  assert.equal(askedFor(), 3);
  assert.equal(iPhone.doc("a").markdown, "One.");
  iPhone.d.net = net;
  isSpoiled = true;
  for (let i = 0; i < 2; i++) assert.equal(await iPhone.sync(), "done");
  assert.equal(askedFor(), 1);
  assert.deepEqual([...(await iPhone.notes()).unread], [[id, "2"]]);

  iPhone.version = "3";
  await iPhone.open();
  isSpoiled = false;
  assert.equal(await iPhone.sync(), "done");
  assert.equal(iPhone.doc("a").markdown, "One, on the Mac.");
  assert.equal((await iPhone.notes()).unread, undefined);
  assert.equal(await mac.sync(), "done");
  assert.deepEqual(seen(iPhone), seen(mac));
});

test("what couldn't be read once and is changed here comes in when it is refused", async () => {
  const { mac, iPhone } = await start([file("a", "One."), file("b", "Two.")]);
  assert.equal(await iPhone.sync(), "done");
  for (const id of ["a", "b"])
    await mac.change(id, { markdown: `${id}, on the Mac.` });
  assert.equal(await mac.sync(), "done");
  let isSpoiled = true;
  iPhone.d.net = async (asked, send) => {
    const answer = await send();
    if (!isSpoiled || !/^GET .*items/.test(asked)) return answer;
    isSpoiled = false;
    const bytes = new Uint8Array(await answer.arrayBuffer());
    bytes[bytes.length - 1] ^= 1;
    return new Response(bytes, { headers: answer.headers });
  };
  assert.equal(await iPhone.sync(), "done");
  assert.equal((await iPhone.notes()).unread.size, 1);
  for (const id of ["a", "b"])
    await iPhone.change(id, { markdown: `${id}, on the iPhone.` });
  for (const x of [iPhone, mac]) assert.equal(await x.sync(), "done");
  assert.deepEqual(seen(iPhone), seen(mac));
});

test("a file that is gone here without having been deleted is fetched again; if the server has none, it is asked for once", async () => {
  const { w, mac, iPhone } = await start([
    file("a", "One."),
    file("b", "Two."),
    file("c", "Three."),
  ]);
  assert.equal(await iPhone.sync(), "done");
  const { connection: by } = await mac.d.connection();
  const id = await mac.d.serverId(by.key, { kind: "file", file: { id: "b" } });
  await w.db.prepare("DELETE FROM item WHERE id = ?1").bind(id).run();
  await iPhone.put([iPhone.doc("c")]);
  iPhone.d.asked.length = 0;
  for (let i = 0; i < 3; i++) assert.equal(await iPhone.sync(), "done");
  assert.equal(iPhone.doc("a").markdown, "One.");
  assert.equal(iPhone.d.asked.filter((x) => x.includes(id)).length, 1);
});

test("what another device deleted goes to Trash with all it holds, and nothing of it is sent", async () => {
  const chapter = file("a", "One.", { revisions: [named("v1", "First.")] });
  const { mac, iPhone, w } = await start([chapter, file("b", "Two.")]);
  assert.equal(await iPhone.sync(), "done");
  // Something only this device has.
  iPhone.session.set((q) => ({
    ...q,
    docs: q.docs.map((doc) =>
      doc.id === "a" ? { ...doc, pinned: "a note" } : doc,
    ),
  }));
  assert.equal(await iPhone.session.save(), true);
  const { doc } = { doc: clone(iPhone.doc("a")) };
  await mac.remove("a");
  assert.equal(await mac.sync(), "done");
  let shown;
  iPhone.shown.show = (tell, before, after, deletedOn) => {
    tell();
    shown = deletedOn;
  };
  w.now += 60_000;
  assert.equal(await iPhone.sync(), "done");
  assert.deepEqual([...shown], [["a", "Mac, Safari"]]);
  assert.equal(iPhone.doc("a"), undefined);
  assert.equal(iPhone.trash.length, 1);
  const [entry] = iPhone.trash;
  assert.deepEqual(clone(entry.doc), doc);
  assert.equal(entry.version, 1);
  // Its days count from when it went here.
  assert.equal(entry.deletedAt, w.now);
  // Also opened again, there is nothing more to do.
  const { writes } = iPhone;
  await iPhone.open();
  iPhone.d.asked.length = 0;
  assert.equal(await iPhone.sync(), "done");
  assert.equal(iPhone.writes, writes);
  assert.deepEqual(
    iPhone.d.asked.filter((asked) => !asked.startsWith("GET")),
    [],
  );
  assert.equal(await mac.sync(), "done");
  assert.deepEqual(seen(iPhone), seen(mac));
  assert.equal(seen(mac).files.length, 1);

  // Brought back here, it is back there too, once.
  w.now += 60_000;
  assert.equal(await iPhone.restore("a"), true);
  for (const x of [iPhone, mac, iPhone]) assert.equal(await x.sync(), "done");
  assert.deepEqual(seen(iPhone), seen(mac));
  assert.equal(mac.doc("a").markdown, "One.");
  assert.equal(mac.doc("a").revisions.length, 1);
});

test("the last file may be deleted elsewhere: an empty one is there then", async () => {
  const { mac, iPhone } = await start([file("a", "One.")]);
  assert.equal(await iPhone.sync(), "done");
  await mac.put([mac.doc("a"), file("empty", "", { title: "Untitled" })]);
  await mac.remove("a");
  assert.equal(await mac.sync(), "done");
  iPhone.session.set((q) => ({
    ...q,
    docs: q.docs.filter((doc) => doc.id === "a"),
    activeId: "a",
  }));
  assert.equal(await iPhone.session.save(), true);
  assert.equal(await iPhone.sync(), "done");
  assert.deepEqual(
    iPhone.writing.docs.map(({ markdown }) => markdown),
    [""],
  );
  assert.equal(iPhone.writing.activeId, iPhone.writing.docs[0].id);
  assert.deepEqual(inTrash(iPhone), ["One."]);
});

test("closed at any moment while a deletion comes in: the file is in the writing or in Trash, and at the end once in Trash", async () => {
  const { mac, iPhone } = await start([file("b", "Two.")]);
  assert.equal(await iPhone.sync(), "done");
  const places = new Set();
  let isOver = false;
  for (let n = 1; !isOver; n++) {
    assert.ok(n < 60, "every moment was tried");
    const id = `x${n}`;
    await mac.put([mac.doc("b"), file(id, `Text ${n}.`)]);
    for (const x of [mac, iPhone]) assert.equal(await x.sync(), "done");
    assert.equal(iPhone.doc(id).markdown, `Text ${n}.`);
    await mac.remove(id);
    await mac.change("b", { markdown: `Two, ${n}.` });
    assert.equal(await mac.sync(), "done");
    iPhone.trash = [];
    iPhone.moments = 0;
    iPhone.closeAt = n;
    const end = await iPhone.sync();
    isOver = end === "done";
    assert.ok(isOver || end === "closed", end);
    if (!isOver) places.add(iPhone.at);
    await iPhone.open();
    const where = `closed at moment ${n}, ${[...places].at(-1)}`;
    assert.ok(iPhone.doc(id) || inTrash(iPhone).length, where);
    for (const x of [iPhone, mac, iPhone])
      assert.equal(await x.sync(), "done", where);
    assert.deepEqual(inTrash(iPhone), [`Text ${n}.`], where);
    assert.equal(iPhone.doc(id), undefined, where);
    assert.deepEqual(seen(iPhone), seen(mac), where);
    assert.equal(mac.doc("b").markdown, `Two, ${n}.`, where);
  }
  assert.deepEqual([...places].sort(), [
    "after Trash",
    "after the notes",
    "after the writing",
    "before Trash",
    "before the notes",
    "before the writing",
  ]);
});

test("without a copy in Trash nothing goes, and none stays there of what didn't go", async () => {
  const { w, mac, iPhone } = await start([
    file("a", "One."),
    file("b", "Two."),
    file("c", "Three."),
  ]);
  assert.equal(await iPhone.sync(), "done");
  await mac.remove("a", "b");
  assert.equal(await mac.sync(), "done");
  const before = JSON.stringify(iPhone.writing);
  let times = 0;
  // The second one fails.
  iPhone.refusesTrash = () => (++times === 2 ? new Error("Not now.") : null);
  assert.equal(await iPhone.sync(), "busy");
  assert.equal(JSON.stringify(iPhone.writing), before);
  assert.deepEqual(iPhone.trash, []);
  times = 0;
  iPhone.refusesTrash = () => (++times === 2 ? full() : null);
  assert.equal(await iPhone.sync(), "no-room");
  assert.equal(JSON.stringify(iPhone.writing), before);
  assert.deepEqual(iPhone.trash, []);
  iPhone.refusesTrash = () => null;
  // What is written here goes meanwhile.
  await iPhone.change("c", { markdown: "Three, on the iPhone." });
  assert.equal(await iPhone.sync(), "no-room");
  assert.equal(await mac.sync(), "done");
  assert.equal(mac.doc("c").markdown, "Three, on the iPhone.");
  w.now += 16 * 60_000;
  // Nor if the writing finds no room.
  iPhone.mem.fail = () => true;
  const { transact } = iPhone.mem;
  iPhone.mem.transact = async (mode, body) => {
    if (mode === "readwrite") throw full();
    return transact(mode, body);
  };
  assert.match(await iPhone.sync(), /^(no-room|behind)$/);
  iPhone.mem.transact = transact;
  iPhone.mem.fail = null;
  assert.ok(iPhone.doc("a") && iPhone.doc("b"));
  assert.deepEqual(iPhone.trash, []);
  w.now += 16 * 60_000;
  assert.equal(await iPhone.sync(), "done");
  assert.deepEqual(inTrash(iPhone).sort(), ["One.", "Two."]);
  assert.deepEqual(seen(iPhone), seen(mac));
});

test("the page went on without a deleted file and couldn't save that: nothing is done until it is saved, and its copy stays in Trash", async () => {
  const { w, mac, iPhone } = await start([
    file("a", "One."),
    file("b", "Two."),
  ]);
  assert.equal(await iPhone.sync(), "done");
  await mac.remove("a");
  assert.equal(await mac.sync(), "done");
  iPhone.shown.show = (tell) => {
    tell();
    iPhone.shown.show = (tell) => tell();
    queueMicrotask(() =>
      iPhone.session.set((q) => ({
        ...q,
        docs: q.docs.map((x) =>
          x.id === "b" ? { ...x, markdown: "Two, typed." } : x,
        ),
      })),
    );
  };
  iPhone.mem.fail = () => true;
  assert.equal(await iPhone.sync(), "behind");
  iPhone.mem.fail = null;
  assert.equal(iPhone.doc("a"), undefined);
  assert.ok(iPhone.session.stored().docs.some(({ id }) => id === "a"));
  const notes = await iPhone.notes();
  for (let i = 0; i < 2; i++) {
    w.now += 60_000;
    assert.equal(await iPhone.sync(), "busy");
    assert.deepEqual(inTrash(iPhone), ["One."]);
    assert.deepEqual(await iPhone.notes(), notes);
  }

  assert.equal(await iPhone.session.save(), true);
  await iPhone.open();
  assert.equal(iPhone.doc("a"), undefined);
  for (const x of [iPhone, mac, iPhone]) assert.equal(await x.sync(), "done");
  assert.deepEqual(inTrash(iPhone), ["One."]);
  assert.deepEqual(seen(iPhone), seen(mac));
  assert.equal(mac.doc("b").markdown, "Two, typed.");
});

/** Both wrote in one file, and the Mac's text is on the iPhone's page, not
 *  saved, with a sentence typed since. */
async function togetherOnThePage() {
  const both = await start([file("a", "One.\n\nTwo.")]);
  const { mac, iPhone } = both;
  assert.equal(await iPhone.sync(), "done");
  await iPhone.change("a", { markdown: "One, here.\n\nTwo." });
  await mac.change("a", { markdown: "One.\n\nTwo, there." });
  assert.equal(await mac.sync(), "done");
  iPhone.shown.show = (tell) => {
    tell();
    iPhone.shown.show = (tell) => tell();
    queueMicrotask(() =>
      iPhone.session.set((q) => ({
        ...q,
        docs: q.docs.map((x) =>
          x.id === "a" ? { ...x, markdown: `${x.markdown}\n\nTyped.` } : x,
        ),
      })),
    );
  };
  iPhone.mem.fail = () => true;
  assert.equal(await iPhone.sync(), "behind");
  iPhone.mem.fail = null;
  assert.ok(iPhone.doc("a").markdown.endsWith("\n\nTyped."));
  return both;
}
test("a text that was put together is saved later, with what was typed on it, and the page is closed: nothing is in it twice", async () => {
  const { mac, iPhone } = await togetherOnThePage();
  assert.equal(await iPhone.session.save(), true);
  const { markdown } = iPhone.doc("a");
  await iPhone.open();
  for (const x of [iPhone, mac, iPhone]) assert.equal(await x.sync(), "done");
  assert.equal(iPhone.doc("a").markdown, markdown);
  assert.deepEqual(seen(iPhone), seen(mac));
});

test("another tab goes on while one has what came in unsaved: it comes in there, and the first tab can't save it any more", async () => {
  const { mac, iPhone } = await togetherOnThePage();
  const first = iPhone.session;
  await iPhone.open();
  assert.equal(await iPhone.sync(), "done");
  const { markdown } = iPhone.doc("a");
  const isSaved = await first.save();
  assert.equal(isSaved, false);
  assert.match(first.saveFailure(), /in another tab or window/);
  // What was typed there is still on its page.
  assert.ok(first.get().docs.some((x) => x.markdown.endsWith("Typed.")));
  for (const x of [iPhone, mac, iPhone]) assert.equal(await x.sync(), "done");
  assert.equal(iPhone.doc("a").markdown, markdown);
  assert.ok(!markdown.includes("Typed."));
  assert.deepEqual(seen(iPhone), seen(mac));
});

test("the writing with a batch is stored, and then its notes find no room: sending goes on from it, and nothing is in it twice", async () => {
  const { mac, iPhone, w } = await start([file("a", "One.\n\nTwo.")]);
  assert.equal(await iPhone.sync(), "done");
  await iPhone.change("a", { markdown: "One, here.\n\nTwo." });
  await mac.change("a", { markdown: "One.\n\nTwo, there." });
  assert.equal(await mac.sync(), "done");
  const { here } = iPhone;
  const { write } = here.taking;
  const { newId } = here;
  here.taking.write = async (...change) => {
    here.taking.write = write;
    const how = await write(...change);
    assert.equal(how, "stored");
    iPhone.d.syncDb().refused = true;
    // Room again for the notes of what is sent: they take less.
    here.newId = () => {
      iPhone.d.syncDb().refused = false;
      here.newId = newId;
      return newId();
    };
    return how;
  };
  const end = await iPhone.sync();
  const { markdown } = iPhone.doc("a");
  const kept = iPhone.doc("a").revisions?.length;
  assert.equal((await iPhone.notes()).progress.expecting, undefined);
  iPhone.d.syncDb().refused = false;
  w.now += 16 * 60_000;
  for (const x of [iPhone, mac, iPhone, mac])
    assert.equal(await x.sync(), "done", end);
  assert.equal(iPhone.doc("a").markdown, markdown);
  assert.equal(iPhone.doc("a").revisions?.length, kept);
  assert.deepEqual(seen(iPhone), seen(mac));
});

test("a file deleted elsewhere and written in here stays, and goes back there", async () => {
  const { mac, iPhone } = await start([file("a", "One."), file("b", "Two.")]);
  assert.equal(await iPhone.sync(), "done");
  await mac.remove("a");
  assert.equal(await mac.sync(), "done");
  // Written just as its copy went to Trash.
  iPhone.refusesTrash = () => {
    iPhone.refusesTrash = () => null;
    const { doc } = { doc: iPhone.doc("a") };
    const updated = new Date(Date.parse(doc.updated) + 1000).toISOString();
    iPhone.session.set((q) => ({
      ...q,
      docs: q.docs.map((one) =>
        one === doc ? { ...one, updated, markdown: "One, and more." } : one,
      ),
    }));
    return null;
  };
  assert.equal(await iPhone.sync(), "busy");
  assert.deepEqual(iPhone.trash, []);
  assert.equal(await iPhone.session.save(), true);
  for (const x of [iPhone, mac, iPhone]) assert.equal(await x.sync(), "done");
  assert.equal(iPhone.doc("a").markdown, "One, and more.");
  assert.deepEqual(iPhone.trash, []);
  assert.deepEqual(seen(iPhone), seen(mac));
});

test("files deleted here, told to the server and brought back here ask nothing, however many", async () => {
  const ids = Array.from({ length: 12 }, (_, i) => `d${i}`);
  const { w, mac, iPhone } = await start([
    file("a", "One."),
    ...ids.map((id) => file(id, `Text of ${id}.`)),
  ]);
  assert.equal(await iPhone.sync(), "done");
  await iPhone.remove(...ids);
  assert.equal(await iPhone.sync(), "done");
  w.now += 60_000;
  for (const id of ids) assert.equal(await iPhone.restore(id), true);
  assert.equal(await iPhone.sync(), "done");
  // Gone and back meanwhile: the other device never lost them.
  assert.equal(await mac.sync(), "done");
  assert.equal(seen(mac).files.length, 13);
  assert.deepEqual(mac.trash, []);
  assert.deepEqual(seen(iPhone), seen(mac));
});

test("more than 10 files deleted elsewhere: none goes, and nothing comes in or is sent before some are back", async () => {
  const ids = Array.from({ length: 12 }, (_, i) => `d${i}`);
  const { w, mac, iPhone } = await start([
    file("a", "One."),
    ...ids.map((id) => file(id, `Text of ${id}.`)),
  ]);
  assert.equal(await iPhone.sync(), "done");
  await mac.change("a", { markdown: "One, on the Mac." });
  // They are on two pages of the list, and the first has few.
  await mac.remove(...ids.slice(0, 3));
  assert.equal(await mac.sync(), "done");
  await mac.remove(...ids.slice(3, 11));
  assert.equal(await mac.sync(), "done");
  const send = iPhone.d.net;
  iPhone.d.net = async (asked, send) => {
    const answer = await send();
    if (!asked.includes("changes?after=") || asked.includes("90071992"))
      return answer;
    const page = await answer.json();
    const changes = page.changes.slice(0, 5);
    const more = page.more || page.changes.length > 5;
    const next = more ? changes.at(-1).seq : page.next;
    return Response.json({ ...page, changes, more, next }, answer);
  };
  await iPhone.change("a", { title: "Named on the iPhone" });
  const before = JSON.stringify(iPhone.writing);
  const wasAsked = iPhone.d.asked.length;
  for (let i = 0; i < 2; i++) {
    assert.equal(await iPhone.sync(), "many-deleted");
    const asked = iPhone.d.asked.slice(wasAsked);
    assert.ok(asked.length);
    assert.deepEqual(
      asked.filter((one) => !one.startsWith("GET ")),
      [],
    );
    assert.equal(JSON.stringify(iPhone.writing), before);
    assert.deepEqual(iPhone.trash, []);
  }
  await iPhone.open();
  assert.equal(await iPhone.sync(), "many-deleted");
  // One is back: 10 may go.
  w.now += 60_000;
  assert.equal(await mac.restore("d0"), true);
  assert.equal(await mac.sync(), "done");
  assert.equal(await iPhone.sync(), "done");
  assert.equal(iPhone.trash.length, 10);
  assert.equal(mac.doc("a").title, "Title of a");
  assert.equal(await mac.sync(), "done");
  assert.equal(mac.doc("a").title, "Named on the iPhone");
  assert.deepEqual(seen(iPhone), seen(mac));
  iPhone.d.net = send;
  // A device that has none of them has nothing to ask.
  assert.equal(iPhone.doc("a").markdown, "One, on the Mac.");
});

test("files deleted before this device read back what it had sent stay deleted, however many versions they have", async () => {
  const ids = Array.from({ length: 12 }, (_, i) => `d${i}`);
  const { mac, iPhone } = await start([
    file("a", "One."),
    ...ids.map((id) =>
      file(id, `Text of ${id}.`, {
        revisions: [named("v1", `Earlier, in ${id}.`)],
      }),
    ),
  ]);
  await mac.remove(...ids);
  for (const x of [mac, iPhone, mac]) assert.equal(await x.sync(), "done");
  assert.equal(seen(mac).files.length, 1);
  assert.equal(mac.trash.length, 12);
  assert.deepEqual(seen(iPhone), seen(mac));
});

/** A Mac that deleted 12 files, with a folder and a named version, and an
 *  iPhone that is asked about them. It takes in 5 at once. */
async function asked() {
  const ids = Array.from({ length: 12 }, (_, i) => `d${i}`);
  const revisions = [named("v1", "Earlier.")];
  const { w, mac, iPhone } = await start(
    [
      file("a", "One."),
      ...ids.map((id) =>
        file(id, `Text of ${id}.`, {
          folder: "Notes",
          ...(id === "d7" && { revisions }),
        }),
      ),
    ],
    ["Notes"],
  );
  assert.equal(await iPhone.sync(), "done");
  assert.equal(await mac.sync(), "done");
  const all = seen(iPhone);
  await mac.remove(...ids);
  assert.equal(await mac.sync(), "done");
  quota = undefined;
  const { set } = await iPhone.notes();
  const question = await iPhone.round();
  assert.equal(question.is, "many-deleted");
  const answer = (is, { upTo, restored } = question) =>
    iPhone.d.answerDeletions(set, { upTo, restored, is });
  return { w, mac, iPhone, ids, all, question, answer };
}

test("many deleted elsewhere: the question names the files and the device, and an answer that comes too late isn't taken", async () => {
  try {
    const { iPhone, ids, question, answer } = await asked();
    const files = question.files.map(({ file }) => file);
    assert.deepEqual(files.sort(), [...ids].sort());
    for (const { device } of question.files)
      assert.equal(device, "Mac, Safari");
    const { set } = await iPhone.notes();
    await iPhone.d.putOff(set, { question, device: "d" });
    const { standing } = await told(iPhone, question);
    assert.equal(standing.later, true);
    assert.equal(standing.files.length, 12);
    assert.equal(await answer("delete"), true);
    // The same files, deleted once more one day, are a new question.
    const { account } = (await iPhone.d.readStore()).session;
    assert.equal((await iPhone.d.openNews(set, account)).later, undefined);
    assert.deepEqual((await told(iPhone, question)).standing, { is: "on" });
    assert.equal(await iPhone.sync(), "done");
    assert.equal(iPhone.trash.length, 12);
    assert.equal(await answer("back"), false);
    assert.equal((await iPhone.notes()).progress.answered, undefined);
  } finally {
    quota = 1e12;
  }
});

for (const is of ["back", "delete"])
  test(`many deleted elsewhere, answered with "${is}": all of them alike, also if the page is closed in between`, async () => {
    try {
      let isOver = false;
      for (let n = 1; !isOver; n += 5) {
        assert.ok(n < 250, "every moment was tried");
        const { mac, iPhone, all, answer } = await asked();
        assert.equal(await answer(is), true);
        iPhone.moments = 0;
        iPhone.closeAt = n;
        const end = await iPhone.sync();
        isOver = end === "done";
        assert.ok(isOver || end === "closed", end);
        const where = `closed at moment ${n}, ${iPhone.at}`;
        await iPhone.open();
        for (const x of [iPhone, mac, iPhone])
          assert.equal(await x.sync(), "done", where);
        assert.deepEqual(seen(iPhone), seen(mac), where);
        if (is === "back") {
          // With their folder and their versions.
          assert.deepEqual(seen(iPhone), all, where);
          assert.deepEqual(iPhone.trash, [], where);
        } else {
          assert.equal(seen(iPhone).files.length, 1, where);
          assert.equal(iPhone.trash.length, 12, where);
        }
        const { progress } = await iPhone.notes();
        assert.equal(progress.answered, undefined, where);
      }
    } finally {
      quota = 1e12;
    }
  });

test("an answer goes only for what was asked: what is deleted later counts anew, and a new question is about all that is still to come", async () => {
  try {
    const { w, mac, iPhone, ids, answer } = await asked();
    const more = Array.from({ length: 11 }, (_, i) => `e${i}`);
    // Few are deleted later: they go, and the others come back.
    await mac.restore("d0");
    assert.equal(await mac.sync(), "done");
    await mac.remove("d0");
    assert.equal(await mac.sync(), "done");
    assert.equal(await answer("back"), true);
    assert.equal(await iPhone.sync(), "done");
    assert.deepEqual(
      iPhone.trash.map(({ doc }) => doc.id),
      ["d0"],
    );
    assert.equal(seen(iPhone).files.length, 12);

    // Many are.
    w.now += 60_000;
    await iPhone.put(
      [...iPhone.writing.docs, ...more.map((id) => file(id, `Text of ${id}.`))],
      ["Notes"],
    );
    for (const x of [iPhone, mac, iPhone]) assert.equal(await x.sync(), "done");
    await mac.remove(...ids.slice(1));
    assert.equal(await mac.sync(), "done");
    const first = await iPhone.round();
    assert.equal(first.files.length, 11);
    assert.equal(await answer("back", first), true);
    await mac.remove(...more);
    assert.equal(await mac.sync(), "done");
    const second = await iPhone.round();
    assert.equal(second.is, "many-deleted");
    assert.equal(second.files.length, 22);
    assert.ok(second.upTo > first.upTo);
    assert.equal(await answer("delete", second), true);
    // As in a tab that still shows the first question.
    assert.equal(await answer("back", first), false);
    assert.equal(await iPhone.sync(), "done");
    assert.equal(iPhone.trash.length, 23);
    assert.deepEqual(seen(iPhone), seen(mac));
  } finally {
    quota = 1e12;
  }
});

test("many files deleted while they are being fetched: none goes without the question", async () => {
  const ids = Array.from({ length: 12 }, (_, i) => `d${i}`);
  const { mac, iPhone } = await start([
    file("a", "One."),
    ...ids.map((id) => file(id, `Text of ${id}.`)),
  ]);
  assert.equal(await iPhone.sync(), "done");
  for (const id of ids) await mac.change(id, { markdown: `Newer, ${id}.` });
  assert.equal(await mac.sync(), "done");
  // The list still says that they are there.
  let isListed = false;
  iPhone.d.net = async (asked, send) => {
    const answer = await send();
    if (isListed || !asked.includes("changes?after=")) return answer;
    isListed = true;
    await mac.remove(...ids);
    assert.equal(await mac.sync(), "done");
    return answer;
  };
  assert.equal(await iPhone.sync(), "many-deleted");
  assert.ok(isListed);
  assert.deepEqual(iPhone.trash, []);
});

test("files this device sent without an answer count, once they are deleted elsewhere", async () => {
  const ids = Array.from({ length: 12 }, (_, i) => `d${i}`);
  const { mac, iPhone } = await start([file("a", "One.")]);
  assert.equal(await iPhone.sync(), "done");
  await iPhone.put([
    iPhone.doc("a"),
    ...ids.map((id) => file(id, `Text of ${id}.`)),
  ]);
  // All arrive, and only the first is answered.
  let puts = 0;
  iPhone.d.net = async (asked, send) => {
    const answer = await send();
    return asked.startsWith("PUT") && puts++
      ? new Response("", { status: 503 })
      : answer;
  };
  assert.equal((await iPhone.round()).is, "not-available");
  const { progress } = await iPhone.notes();
  assert.equal(ids.filter((id) => progress.files.has(id)).length, 1);
  iPhone.d.net = (_asked, send) => send();
  assert.equal(await mac.sync(), "done");
  assert.ok(ids.every((id) => mac.doc(id)));
  await mac.remove(...ids);
  assert.equal(await mac.sync(), "done");
  assert.equal(await iPhone.sync(), "many-deleted");
  assert.deepEqual(iPhone.trash, []);
});

test("files that are back by the time the rest of the list is read don't count", async () => {
  const ids = Array.from({ length: 12 }, (_, i) => `d${i}`);
  const { w, mac, iPhone } = await start([
    file("a", "One."),
    ...ids.map((id) => file(id, `Text of ${id}.`)),
  ]);
  assert.equal(await iPhone.sync(), "done");
  await mac.remove(...ids);
  assert.equal(await mac.sync(), "done");
  w.now += 60_000;
  let isBack = false;
  iPhone.d.net = async (asked, send) => {
    const answer = await send();
    if (isBack || !asked.includes("changes?after=")) return answer;
    isBack = true;
    for (const id of ids.slice(0, 3)) await mac.restore(id);
    assert.equal(await mac.sync(), "done");
    const page = await answer.json();
    return Response.json({ ...page, more: true }, answer);
  };
  assert.equal(await iPhone.sync(), "done");
  assert.ok(isBack);
  assert.equal(iPhone.trash.length, 9);
  assert.deepEqual(seen(iPhone), seen(mac));
});

for (const how of ["many, wanted back", "few, changed here"])
  test(`files that come back (${how}) after their folder was deleted with them lie in it again, in their order`, async () => {
    let isOver = false;
    for (let n = 1; !isOver; n++) {
      assert.ok(n < 40, "every moment was tried");
      const all = Array.from({ length: 12 }, (_, i) => `d${i}`);
      const ids = how.startsWith("many") ? all : all.slice(0, 3);
      const { mac, iPhone } = await start(
        [
          file("a", "One."),
          ...ids.map((id) => file(id, `Text of ${id}.`, { folder: "Notes" })),
        ],
        ["Notes"],
      );
      const order = { Notes: [...ids].reverse() };
      mac.session.set((w) => ({ ...w, order }));
      assert.equal(await mac.session.save(), true);
      for (const x of [mac, iPhone, mac]) assert.equal(await x.sync(), "done");
      await mac.remove(...ids);
      await mac.put(mac.writing.docs, []);
      assert.equal(await mac.sync(), "done");
      if (ids === all) {
        const { upTo, restored } = await iPhone.round();
        const { set } = await iPhone.notes();
        const back = { upTo, restored, is: "back" };
        assert.ok(await iPhone.d.answerDeletions(set, back));
      } else
        for (const id of ids)
          await iPhone.change(id, { markdown: `Changed, ${id}.` });
      // The list goes last: before that, the Mac takes in the files, and is
      // closed at some moment.
      let puts = 0;
      let isLate = false;
      iPhone.d.net = async (asked, send) => {
        if (asked.startsWith("PUT") && puts++ === ids.length) {
          isLate = true;
          mac.moments = 0;
          mac.closeAt = n;
          isOver = (await mac.sync()) === "done";
          await mac.open();
          assert.equal(await mac.sync(), "done");
          assert.equal(mac.writing.docs.length, ids.length + 1);
        }
        return send();
      };
      assert.equal(await iPhone.sync(), "done");
      assert.ok(isLate);
      iPhone.d.net = (_asked, send) => send();
      for (const x of [mac, iPhone, mac]) assert.equal(await x.sync(), "done");
      for (const x of [mac, iPhone]) {
        const files = seen(x).files.filter(({ id }) => id !== "a");
        assert.equal(
          files.filter((f) => f.folder === "Notes").length,
          ids.length,
        );
        assert.deepEqual(x.writing.order.Notes, order.Notes);
      }
      assert.deepEqual(seen(iPhone), seen(mac));
    }
  });

test("files deleted elsewhere that were never in common, as from a backup, are no reason to ask: they stay, and are sent again", async () => {
  const all = Array.from({ length: 12 }, (_, i) =>
    file(`d${i}`, `Text of d${i}.`),
  );
  const { mac, iPhone } = await start([file("a", "One.")]);
  assert.equal(await iPhone.sync(), "done");
  await mac.put([mac.doc("a"), ...all]);
  assert.equal(await mac.sync(), "done");
  await mac.remove(...all.map(({ id }) => id));
  assert.equal(await mac.sync(), "done");
  await iPhone.put([iPhone.doc("a"), ...clone(all)]);
  for (const x of [iPhone, mac]) assert.equal(await x.sync(), "done");
  assert.deepEqual(iPhone.trash, []);
  assert.equal(seen(iPhone).files.length, 13);
  assert.deepEqual(seen(iPhone), seen(mac));
});

test("names of versions cleared elsewhere are no deleted files, however many", async () => {
  const revisions = Array.from({ length: 12 }, (_, i) =>
    named(`v${i}`, `Earlier, ${i}.`, `Draft ${i}`),
  );
  const { mac, iPhone } = await start([file("a", "One.", { revisions })]);
  assert.equal(await iPhone.sync(), "done");
  assert.equal(seen(iPhone).files[0].versions.length, 12);
  await mac.change("a", {
    revisions: mac.doc("a").revisions.map((v) => ({ ...v, name: undefined })),
  });
  // They are gone before the server hears of it.
  mac.d.net = (asked, send) =>
    asked.startsWith("PUT") ? new Response("", { status: 503 }) : send();
  assert.equal(await mac.sync(), "not-available");
  mac.d.net = (_asked, send) => send();
  await mac.change("a", { revisions: [] });
  assert.equal(await mac.sync(), "done");
  assert.equal(await iPhone.sync(), "done");
  assert.deepEqual(seen(iPhone).files[0].versions, []);
  assert.deepEqual(seen(iPhone), seen(mac));
});

test("a deleted file that was changed on the other device comes back with what was written here; not while Trash can't be read", async () => {
  const { w, mac, iPhone } = await start([
    file("a", "One."),
    file("b", "Two."),
  ]);
  assert.equal(await iPhone.sync(), "done");
  await iPhone.change("a", { markdown: "One, on the iPhone, never sent." });
  const doc = iPhone.doc("a");
  const { trash } = iPhone.here;
  iPhone.trash = [{ id: "t1", deletedAt: w.now, doc }];
  await iPhone.put([iPhone.doc("b")]);
  await mac.change("a", { markdown: "One, on the Mac." });
  assert.equal(await mac.sync(), "done");
  iPhone.here.trash = () => Promise.reject(new Error("Not now."));
  assert.equal(await iPhone.sync(), "busy");
  assert.equal(iPhone.doc("a"), undefined);
  iPhone.here.trash = trash;
  // Its deletion is noted by the first round that can read Trash.
  await iPhone.sync();
  assert.equal(await mac.sync(), "done");
  assert.equal(await iPhone.sync(), "done");
  assert.deepEqual(seen(iPhone), seen(mac));
  const texts = seen(iPhone).files.find((x) => x.id === "a").versions;
  assert.ok(
    texts.some((v) => v.endsWith("never sent.")),
    String(texts),
  );
});

test("a file that was sent without an answer and deleted since doesn't come back", async () => {
  const { mac, iPhone, w } = await start([file("a", "One.")]);
  assert.equal(await iPhone.sync(), "done");
  await iPhone.put([iPhone.doc("a"), file("new", "New.")]);
  iPhone.d.net = async (asked, send) => {
    const answer = await send();
    if (asked.startsWith("PUT")) throw new TypeError("Failed to fetch");
    return answer;
  };
  assert.equal(await iPhone.sync(), "not-available");
  iPhone.trash = [{ id: "t1", deletedAt: w.now, doc: iPhone.doc("new") }];
  await iPhone.put([iPhone.doc("a")]);
  // Nor if the server can't say the first time.
  let isFirst = true;
  iPhone.d.net = (asked, send) => {
    if (!isFirst || !/^GET .*items/.test(asked)) return send();
    isFirst = false;
    return new Response("", { status: 500 });
  };
  assert.equal(await iPhone.sync(), "not-available");
  assert.equal(iPhone.doc("new"), undefined);
  iPhone.d.net = (_asked, send) => send();
  assert.equal(await iPhone.sync(), "done");
  assert.equal(iPhone.doc("new"), undefined);
});

test("a file sent without an answer, written in further and deleted, comes back with its last words if another device changed it", async () => {
  const { w, mac, iPhone } = await start([file("a", "One.")]);
  assert.equal(await iPhone.sync(), "done");
  await iPhone.put([iPhone.doc("a"), file("new", "New.")]);
  iPhone.d.net = async (asked, send) => {
    const answer = await send();
    if (asked.startsWith("PUT")) throw new TypeError("Failed to fetch");
    return answer;
  };
  assert.equal(await iPhone.sync(), "not-available");
  iPhone.d.net = (_asked, send) => send();
  while ((await mac.sync()) !== "done" || !mac.doc("new"));
  await mac.change("new", { markdown: "New, on the Mac." });
  assert.equal(await mac.sync(), "done");
  await iPhone.change("new", { markdown: "New, and the last words." });
  iPhone.trash = [{ id: "t1", deletedAt: w.now, doc: iPhone.doc("new") }];
  await iPhone.put([iPhone.doc("a")]);
  for (const x of [iPhone, mac, iPhone]) assert.equal(await x.sync(), "done");
  assert.deepEqual(seen(iPhone), seen(mac));
  const { markdown, versions } = seen(mac).files.find((x) => x.id === "new");
  const texts = [markdown, ...versions].join();
  assert.match(texts, /the last words/);
  assert.match(texts, /on the Mac/);
});

for (const [what, change] of [
  ["a paragraph", (d) => d.markdown.replace("One.", "One, on the Mac.")],
  ["only the title", (d) => d.markdown],
  ["nothing, but saved it anew", (d) => d.markdown],
])
  test(`a file sent without an answer that only went missing comes back whole, though Trash has an older entry of it, if another device changed ${what}`, async () => {
    const { w, mac, iPhone } = await start([file("a", "A.")]);
    assert.equal(await iPhone.sync(), "done");
    const updated = () => new Date(w.now).toISOString();
    const old = file("new", "One.\n\nTwo.", { updated: updated() });
    const entry = { id: "t1", deletedAt: w.now, doc: old };
    w.now += 60 * 60_000;
    const markdown = `${old.markdown}\n\nThree, written later.`;
    const sent = { ...old, markdown, updated: updated() };
    await iPhone.put([iPhone.doc("a"), sent]);
    iPhone.d.net = async (asked, send) => {
      const answer = await send();
      if (asked.startsWith("PUT")) throw new TypeError("Failed to fetch");
      return answer;
    };
    assert.equal(await iPhone.sync(), "not-available");
    iPhone.d.net = (_asked, send) => send();
    while ((await mac.sync()) !== "done" || !mac.doc("new"));
    if (what.startsWith("nothing")) {
      await mac.change("new", { markdown: `${markdown}\n\nFour.` });
      assert.equal(await mac.sync(), "done");
    }
    await mac.change("new", {
      markdown: change(sent),
      ...(what === "only the title" && { title: "Other" }),
    });
    assert.equal(await mac.sync(), "done");
    iPhone.trash = [entry];
    await iPhone.put([iPhone.doc("a")]);
    for (const x of [iPhone, mac, iPhone, mac])
      assert.equal(await x.sync(), "done");
    for (const x of [iPhone, mac]) {
      assert.equal(x.doc("new")?.markdown, change(sent));
      assert.deepEqual(seen(x).files.find((f) => f.id === "new").versions, []);
    }
  });

test("a file brought back, sent and never received, and deleted again: the other device hears of it", async () => {
  const { w, mac, iPhone } = await start([
    file("a", "One."),
    file("b", "Two."),
  ]);
  assert.equal(await iPhone.sync(), "done");
  const [a, b] = ["a", "b"].map(iPhone.doc);
  const lost = (asked, send) =>
    asked.startsWith("PUT") || asked.startsWith("POST")
      ? new Response("", { status: 503 })
      : send();
  iPhone.trash = [{ id: "t1", deletedAt: w.now, doc: a }];
  await iPhone.put([b]);
  iPhone.d.net = lost;
  await iPhone.sync();
  iPhone.trash = [];
  const more = {
    ...a,
    markdown: "One, and more.",
    updated: new Date(w.now).toISOString(),
  };
  await iPhone.put([more, b]);
  await iPhone.sync();
  iPhone.trash = [{ id: "t2", deletedAt: w.now, doc: more }];
  await iPhone.put([b]);
  iPhone.d.net = (_asked, send) => send();
  for (const x of [iPhone, mac]) assert.equal(await x.sync(), "done");
  for (const x of [iPhone, mac]) assert.equal(x.doc("a"), undefined);
});

for (const when of ["while Trash can't be read", "during the round"])
  test(`a file sent without an answer and deleted ${when} doesn't come back either`, async () => {
    const { w, iPhone } = await start([file("a", "One.")]);
    assert.equal(await iPhone.sync(), "done");
    await iPhone.put([iPhone.doc("a"), file("new", "New.")]);
    iPhone.d.net = async (asked, send) => {
      const answer = await send();
      if (asked.startsWith("PUT")) throw new TypeError("Failed to fetch");
      return answer;
    };
    assert.equal(await iPhone.sync(), "not-available");
    const remove = async () => {
      iPhone.trash = [{ id: "t1", deletedAt: w.now, doc: iPhone.doc("new") }];
      await iPhone.put([iPhone.doc("a")]);
    };
    const { trash } = iPhone.here;
    iPhone.d.net = (_asked, send) => send();
    if (when === "during the round") {
      iPhone.d.net = async (_asked, send) => {
        iPhone.d.net = (_asked, send) => send();
        const answer = await send();
        await remove();
        return answer;
      };
    } else {
      await remove();
      iPhone.here.trash = async () => {
        iPhone.here.trash = trash;
        throw new Error("Not now.");
      };
    }
    assert.match(await iPhone.sync(), /^(busy|done)$/);
    assert.equal(iPhone.doc("new"), undefined);
    assert.equal(await iPhone.sync(), "done");
    assert.equal(iPhone.doc("new"), undefined);
  });

test("a file deleted while something is taken in is told to the server in the same round", async () => {
  const { w, mac, iPhone } = await start([
    file("a", "One."),
    file("b", "Two."),
  ]);
  assert.equal(await iPhone.sync(), "done");
  iPhone.d.net = async (_asked, send) => {
    iPhone.d.net = (_asked, send) => send();
    iPhone.trash = [{ id: "t1", deletedAt: w.now, doc: iPhone.doc("b") }];
    await iPhone.put([iPhone.doc("a")]);
    return send();
  };
  assert.equal((await iPhone.round()).is, "done");
  assert.equal(await mac.sync(), "done");
  assert.equal(mac.doc("b"), undefined);
  assert.deepEqual(inTrash(mac), ["Two."]);
});

test("what was refused with a number the server hasn't got is asked for once", async () => {
  const { iPhone } = await start([file("a", "One.")]);
  assert.equal(await iPhone.sync(), "done");
  iPhone.memory.taken.refused.set(JSON.stringify(["a"]), 5);
  iPhone.d.asked.length = 0;
  assert.equal(await iPhone.sync(), "done");
  assert.ok(iPhone.d.asked.length < 5, iPhone.d.asked.join());
});

test("typed in a file that just came, while it is being saved: it is saved, and so is what comes later", async () => {
  const { mac, iPhone } = await start([file("a", "One.")]);
  assert.equal(await iPhone.sync(), "done");
  await mac.put([mac.doc("a"), file("n", "New.")], ["Later"]);
  assert.equal(await mac.sync(), "done");
  iPhone.shown.show = (tell) => {
    tell();
    queueMicrotask(() =>
      iPhone.session.set((w) => ({
        ...w,
        docs: w.docs.map((x) =>
          x.id === "n" ? { ...x, markdown: "New, typed." } : x,
        ),
      })),
    );
  };
  assert.equal(await iPhone.sync(), "done");
  iPhone.shown.show = (tell) => tell();
  assert.equal(await iPhone.session.save(), true);
  await iPhone.change("n", { markdown: "New, typed, and on." });
  for (const x of [iPhone, mac]) assert.equal(await x.sync(), "done");
  assert.equal(mac.doc("n").markdown, "New, typed, and on.");
  assert.deepEqual(seen(iPhone), seen(mac));
});

test("a name cleared here isn't put back by what comes in", async () => {
  const { mac, iPhone } = await start([file("a", "One.")]);
  assert.equal(await iPhone.sync(), "done");
  // The list tells of what was sent from here only in the next round.
  await iPhone.change("a", { revisions: [named("v1", "First.")] });
  assert.equal(await iPhone.sync(), "done");
  const without = iPhone
    .doc("a")
    .revisions.map((v) => ({ ...v, name: undefined }));
  await iPhone.change("a", { revisions: without });
  // The Mac sends it once more as it was, as if it had lost its notes.
  const { d } = mac;
  const { connection: by } = await d.connection();
  const id = await d.serverId(by.key, {
    kind: "version",
    file: "a",
    revision: { id: "v1" },
  });
  const got = await d.fetchItem(by, id, 0);
  const on = { base: got.version, restored: 0, key: got.key };
  const said = await d.saveUnit(by, await d.openUnit(by.key, id, got), on);
  assert.equal(said.is, "ok");
  for (const x of [iPhone, mac]) assert.equal(await x.sync(), "done");
  assert.deepEqual(seen(iPhone), seen(mac));
  assert.deepEqual(seen(iPhone).files[0].versions, []);
});

for (const when of ["between two rounds", "in the middle of a round"])
  test(`an old backup is restored ${when}: it replaces no newer text on the other device, also once sync is on again`, async () => {
    const { mac, iPhone } = await start([file("a", "Old."), file("b", "Two.")]);
    assert.equal(await iPhone.sync(), "done");
    const backup = clone(iPhone.writing);
    await mac.change("a", { markdown: "A month of work." });
    for (const x of [mac, iPhone]) assert.equal(await x.sync(), "done");
    const restore = async () => {
      await iPhone.d.forgetSync();
      // As restored: later than anything the server has.
      await iPhone.put(backup.docs.map((doc) => ({ ...doc })));
    };
    if (when === "between two rounds") await restore();
    else {
      await iPhone.change("b", { markdown: "Two, on the iPhone." });
      iPhone.d.net = async (asked, send) => {
        iPhone.d.net = (_asked, send) => send();
        const answer = await send();
        await restore();
        return answer;
      };
      assert.match(await iPhone.sync(), /^(changed|off)$/);
    }
    const asked = iPhone.d.asked.length;
    assert.equal(await iPhone.sync(), "off");
    const { set, account } = (await iPhone.d.readStore()).session;
    await iPhone.d.switchSending(set, account, true);
    assert.equal(await iPhone.sync(), "join");
    assert.deepEqual(
      iPhone.d.asked.slice(asked).filter((one) => !one.startsWith("GET ")),
      [],
    );
    assert.equal(await mac.sync(), "done");
    assert.equal(mac.doc("a").markdown, "A month of work.");
    assert.equal(iPhone.doc("a").markdown, "Old.");
  });

test("a device with writing of its own that never synced takes nothing in and sends nothing", async () => {
  const { mac, iPhone } = await start([file("a", "One.")]);
  await iPhone.put([file("mine", "My own.")]);
  assert.equal(await iPhone.sync(), "join");
  assert.equal(seen(iPhone).files.length, 1);
  assert.equal(await mac.sync(), "done");
  assert.equal(seen(mac).files.length, 1);
});

test("the versions that prove a batch, and those whose name another device cleared, are spared before the writing changes", async () => {
  const { mac, iPhone } = await start([
    file("a", "One.", { revisions: [named("v1", "First.")] }),
  ]);
  assert.equal(await iPhone.sync(), "done");
  const version = iPhone.doc("a").revisions.find((v) => v.name).id;
  await mac.change("a", {
    revisions: mac.doc("a").revisions.map((v) => ({ ...v, name: undefined })),
  });
  // They are gone before the server hears of it.
  mac.d.net = (asked, send) =>
    asked.startsWith("PUT") ? new Response("", { status: 503 }) : send();
  assert.equal(await mac.sync(), "not-available");
  mac.d.net = (_asked, send) => send();
  await mac.change("a", { revisions: [] });
  assert.equal(await mac.sync(), "done");
  iPhone.spared.length = 0;
  let sparedThen;
  const { write } = iPhone.here.taking;
  iPhone.here.taking.write = (...change) => {
    sparedThen = [...iPhone.spared];
    return write(...change);
  };
  assert.equal(await iPhone.sync(), "done");
  assert.ok(sparedThen.includes(version), String(sparedThen));
  assert.deepEqual(seen(iPhone), seen(mac));
  assert.deepEqual(seen(iPhone).files[0].versions, []);
});

test("a version whose name was cleared here is spared before anything that comes in changes the writing", async () => {
  const { mac, iPhone } = await start([
    file("a", "One.", { revisions: [named("v1", "First.")] }),
  ]);
  assert.equal(await iPhone.sync(), "done");
  await mac.change("a", { markdown: "One, on the Mac." });
  assert.equal(await mac.sync(), "done");
  const revisions = iPhone.doc("a").revisions;
  await iPhone.change("a", {
    updated: iPhone.doc("a").updated,
    revisions: revisions.map((v) => ({ ...v, name: undefined })),
  });
  iPhone.spared.length = 0;
  let sparedThen;
  const { write } = iPhone.here.taking;
  iPhone.here.taking.write = (...change) => {
    sparedThen ??= [...iPhone.spared];
    return write(...change);
  };
  assert.equal(await iPhone.sync(), "done");
  assert.ok(sparedThen.includes("v1"), String(sparedThen));
});

/** The server is put back to `rows` as its operator does it, and the writer
 *  signs in again on each of `all`. */
async function serverPutBack(w, rows, all) {
  w.env.ACCOUNTS_CLOSED = "1";
  await putBack(w, rows);
  await restore(w.env, {
    answers: { delete: new Set(), keep: new Set() },
    isClosed: async () => true,
    now: () => w.now,
    pause: async (ms) => (w.now += ms),
    say: () => {},
    yes: true,
  });
  delete w.env.ACCOUNTS_CLOSED;
  for (const { d } of all) {
    assert.equal((await d.checkKeys()).is, "signed-out");
    w.now += 5 * 60_000;
    await d.askForCode(ADA, w.now);
    await d.enterCode(codeIn((await w.sent()).at(-1).text), w.now);
    assert.equal((await d.checkKeys()).keys, "ready");
  }
}
/** The server says `n` from now on, and nothing else of it changes. */
async function restoredIs(w, n) {
  // It looks at it once a minute.
  w.now += 2 * 60_000;
  await w.db.prepare(`UPDATE site SET restored = ${n}`).run();
  const bytes = Buffer.from(`{"site":"live","restored":${n}}`);
  w.files.set("site", { ...w.files.get("site"), bytes });
}
/** The writer of `x` agrees to join. */
async function agree(x, copy = "copy") {
  const { set } = (await x.d.readStore()).session;
  assert.equal(await x.d.answerJoin(set, copy), true);
}
/** Sync is switched off on `x`, and on again. */
async function offAndOn(x) {
  const { set, account } = (await x.d.readStore()).session;
  for (const on of [false, true]) await x.d.switchSending(set, account, on);
}
/** Two devices as `make` gives them, the iPhone agreed to join, and its page
 *  was closed at the moment `at` and opened again. */
async function closedAt(at, make = apart) {
  for (let n = 1; n < 90; n++) {
    const both = await make();
    const { iPhone } = both;
    await agree(iPhone);
    iPhone.moments = 0;
    iPhone.closeAt = n;
    assert.equal(await iPhone.sync(), "closed");
    const was = iPhone.at;
    await iPhone.open();
    if (was === at) return both;
  }
}
/** What the writer of `x` is told, after a round that ended as `end`. */
async function told(x, end = null) {
  const { set, account, device } = (await x.d.readStore()).session;
  const kept = await x.d.openNews(set, account);
  return x.rules.newsOf(kept, device, end, x.writing.docs);
}
/** Each copy on `x`: its id, whether it counts, and its text of a file. */
const copiesOf = (x, file) =>
  [...x.copies].map(([id, [{ docs }, state]]) => [
    ...[id.split(" ")[0], state],
    docs.find((doc) => doc.id === file)?.markdown,
  ]);
const sentBy = (x, from) =>
  x.d.asked.slice(from).filter((one) => !one.startsWith("GET "));
/** A Mac that has sent, and an iPhone with writing of its own. */
async function apart() {
  const both = await start(
    [
      file("same", "The same."),
      file("a", "Night on the Mac.", {
        folder: "Novel",
        revisions: [named("m1", "Mac's draft.")],
      }),
      file("mac", "Only on the Mac.", { title: "Plan" }),
      file("gone", "Deleted on the Mac."),
    ],
    ["Novel", "Empty"],
  );
  const { mac, iPhone, w } = both;
  await mac.remove("gone");
  assert.equal(await mac.sync(), "done");
  w.now += 60_000;
  await iPhone.put(
    [
      file("same", "The same."),
      file("a", "Night on the iPhone.", {
        updated: new Date(w.now).toISOString(),
        revisions: [named("i1", "iPhone's draft.")],
      }),
      file("mine", "Only on the iPhone. See [the plan](Plan.md).", {
        title: "Mine",
      }),
      file("plan", "Another plan.", { title: "Plan", folder: "" }),
      file("gone", "Deleted on the Mac."),
      file("blank", "", { title: "Untitled" }),
    ],
    ["Novel", "Ideas"],
  );
  return both;
}

test("writing on both sides: the writer is asked, and then all of both is on both, with a copy from before", async () => {
  const { mac, iPhone } = await apart();
  const before = clone(iPhone.writing);
  const from = iPhone.d.asked.length;
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await iPhone.round(), {
      ...{ is: "join", here: 5, there: 3, same: 2 },
    });
  assert.deepEqual(sentBy(iPhone, from), []);
  assert.deepEqual(clone(iPhone.writing), before);
  assert.equal(iPhone.copies.size, 0);
  assert.equal((await iPhone.notes()).about.started, false);

  await agree(iPhone);
  assert.equal(await iPhone.sync(), "done");
  assert.deepEqual([...iPhone.copies], [["copy", [before, "counts"]]]);
  assert.equal((await iPhone.notes()).about.joins, undefined);
  for (const x of [mac, iPhone, mac]) assert.equal(await x.sync(), "done");
  assert.deepEqual(seen(iPhone), seen(mac));
  const { files, folders } = seen(mac);
  assert.deepEqual(folders, ["Empty", "Ideas", "Novel"]);
  assert.deepEqual(
    files.map(({ id }) => id),
    ["a", "gone", "mac", "mine", "plan", "same"],
  );
  const by = Object.fromEntries(files.map((one) => [one.id, one]));
  assert.equal(by.a.markdown, "Night on the iPhone.");
  const all = by.a.versions.join();
  for (const text of ["Night on the Mac.", "Mac's draft.", "iPhone's draft."])
    assert.ok(all.includes(text), text);
  assert.deepEqual(by.same.versions, []);
  // The writer is told, also after a reload, until they have read it.
  await iPhone.open();
  const { standing, joined } = await told(iPhone);
  assert.deepEqual(standing, { is: "on" });
  assert.equal(joined.came, 1);
  const names = (files) => files.map(({ id }) => id);
  assert.deepEqual(names(joined.differed), ["a"]);
  const gaveWay = iPhone.doc("plan").title !== "Plan";
  assert.deepEqual(
    joined.renamed,
    gaveWay ? [{ id: "plan", title: "Plan 2", folder: "", was: "Plan" }] : [],
  );
  assert.deepEqual(names(joined.back), ["gone"]);
  assert.equal((await told(mac)).joined, undefined);
  assert.equal(await iPhone.d.closeJoined((await iPhone.notes()).set), true);
  // Of two files with one name, one gave way, and the link went with it.
  assert.deepEqual([by.mac.title, by.plan.title].sort(), ["Plan", "Plan 2"]);
  assert.ok(
    decodeURI(by.mine.markdown).includes(`(${by.plan.title}.md)`),
    by.mine.markdown,
  );
  // It is over: a change that comes in later makes no copy.
  await mac.change("same", { markdown: "No more the same." });
  for (const x of [mac, iPhone]) assert.equal(await x.sync(), "done");
  assert.deepEqual([...iPhone.copies], [["copy", [before, "counts"]]]);
  assert.equal((await told(iPhone)).joined, undefined);
});

test("closed at any moment while two devices' writing is joined: nothing is lost or doubled, and the copy is from before", async () => {
  const places = new Set();
  let isOver = false;
  let all;
  let news;
  for (let n = 1; !isOver; n++) {
    assert.ok(n < 90, "every moment was tried");
    const { mac, iPhone } = await apart();
    const before = clone(iPhone.writing);
    await agree(iPhone);
    iPhone.moments = 0;
    iPhone.closeAt = n;
    const end = await iPhone.sync();
    isOver = end === "done";
    assert.ok(isOver || end === "closed", end);
    if (!isOver) places.add(iPhone.at);
    await iPhone.open();
    const where = `closed at moment ${n}, ${[...places].at(-1)}`;
    // A week later. What is written in it is in the copy, unless something had
    // come in before.
    const isBefore = !iPhone.doc("mac");
    const { markdown } = iPhone.doc("mine");
    await iPhone.change("mine", { markdown: `${markdown}\n\nThat week.` });
    const last = isBefore ? clone(iPhone.writing) : before;
    for (const x of [iPhone, mac, iPhone, mac])
      assert.equal(await x.sync(), "done", where);
    assert.deepEqual(seen(iPhone), seen(mac), where);
    assert.deepEqual([...iPhone.copies], [["copy", [last, "counts"]]], where);
    const joined = (await told(iPhone)).joined;
    assert.equal(joined?.came, 1, where);
    assert.deepEqual(joined, (news ??= joined), where);
    // Always the same end, but for the ids of versions.
    const files = seen(mac).files.map((one) => ({
      ...one,
      versions: one.versions.map((v) => v.slice(v.indexOf(" "))).sort(),
    }));
    all ??= files;
    assert.deepEqual(files, all, where);
  }
  for (const what of ["the copy", "the notes", "the writing"])
    for (const when of ["before", "after"])
      assert.ok(places.has(`${when} ${what}`), `${when} ${what}`);
});

for (const where of ["the copy", "the notes", "the writing", "what comes in"])
  test(`no room for ${where} while joining: nothing changes and nothing is sent; with room again it goes on`, async () => {
    const { w, mac, iPhone } = await apart();
    const before = clone(iPhone.writing);
    await agree(iPhone);
    const from = iPhone.d.asked.length;
    if (where === "the copy") iPhone.refusesCopy = () => full();
    if (where === "the notes") iPhone.d.syncDb().refused = true;
    if (where === "the writing")
      iPhone.mem.limit =
        10 + [...iPhone.mem.map.values()].reduce((n, v) => n + size(v), 0);
    if (where === "what comes in") quota = 1;
    assert.deepEqual(await iPhone.round(), { is: "no-room", toJoin: true });
    assert.deepEqual(clone(iPhone.writing), before);
    assert.equal(iPhone.copies.size, 0);
    assert.deepEqual(sentBy(iPhone, from), []);
    iPhone.refusesCopy = () => null;
    iPhone.d.syncDb().refused = false;
    iPhone.mem.limit = Infinity;
    quota = 1e12;
    w.now += 60_000;
    for (const x of [iPhone, mac, iPhone]) assert.equal(await x.sync(), "done");
    assert.deepEqual([...iPhone.copies], [["copy", [before, "counts"]]]);
    assert.deepEqual(seen(iPhone), seen(mac));
    assert.equal(seen(mac).files.length, 6);
  });

test("typed in while joining: it waits, or the page goes on and its copy stays as it was before", async () => {
  const { w, mac, iPhone } = await apart();
  await agree(iPhone);
  iPhone.shown.ready = () => false;
  const from = iPhone.d.asked.length;
  assert.equal(await iPhone.sync(), "busy");
  assert.equal(iPhone.copies.size, 0);
  assert.deepEqual(sentBy(iPhone, from), []);
  iPhone.shown.ready = () => true;
  await iPhone.change("mine", { markdown: "Typed before." });
  const before = clone(iPhone.writing);
  // The save fails, and somebody types on what came in.
  iPhone.shown.show = (tell) => {
    tell();
    iPhone.shown.show = (tell) => tell();
    queueMicrotask(() =>
      iPhone.session.set((q) => ({
        ...q,
        docs: q.docs.map((x) =>
          x.id === "mine" ? { ...x, markdown: "Typed after." } : x,
        ),
      })),
    );
  };
  iPhone.mem.fail = () => true;
  assert.equal(await iPhone.sync(), "behind");
  assert.deepEqual(sentBy(iPhone, from), []);
  iPhone.mem.fail = null;
  w.now += 60_000;
  assert.match(await iPhone.sync(), /^(busy|behind)$/);
  assert.deepEqual(iPhone.copies.get("copy")[0], before);
  assert.equal(await iPhone.session.save(), true);
  for (const x of [iPhone, mac, iPhone]) assert.equal(await x.sync(), "done");
  assert.deepEqual([...iPhone.copies], [["copy", [before, "counts"]]]);
  assert.deepEqual(seen(iPhone), seen(mac));
  assert.equal(mac.doc("mine").markdown, "Typed after.");
});

test("who has to be asked, and for how long an answer holds", async () => {
  const { mac, iPhone } = await start([file("a", "One.")]);
  const { set, account } = (await iPhone.d.readStore()).session;
  // The same files on both: asked, but no copy, as nothing changes here.
  await iPhone.put(clone(mac.writing.docs));
  assert.deepEqual(await iPhone.round(), {
    ...{ is: "join", here: 1, there: 1, same: 1 },
  });
  await agree(iPhone);
  // Switched off before it began: asked again.
  await offAndOn(iPhone);
  assert.equal(await iPhone.sync(), "join");
  await agree(iPhone);
  assert.equal(await iPhone.sync(), "done");
  assert.equal(iPhone.copies.size, 0);
  assert.equal((await iPhone.notes()).about.joins, undefined);
  // Once it is joined, off and on asks nothing any more.
  await offAndOn(iPhone);
  assert.equal(await iPhone.sync(), "done");
  // Too late, and nothing to answer.
  assert.equal(await iPhone.d.answerJoin(set, "late"), false);
  assert.equal((await iPhone.notes()).about.joins, undefined);
  await iPhone.d.forgetSync();
  assert.equal(await iPhone.d.answerJoin(set, "off"), false);

  // The Mac is still sending: how many it has nobody knows.
  const again = await start([file("a", "One.")]);
  await again.w.db.prepare("DELETE FROM item").run();
  again.mac.d.net = (_asked, send) => send();
  await again.mac.d.forgetSync();
  await again.mac.d.switchSending(set, account, true);
  let left = 1;
  again.mac.d.net = async (asked, send) => {
    if (asked.startsWith("PUT") && left-- <= 0)
      throw new TypeError("Failed to fetch");
    return send();
  };
  await again.mac.sync();
  await again.iPhone.put([file("mine", "Mine.")]);
  assert.deepEqual(await again.iPhone.round(), { is: "join", here: 1 });
});

test("what joining changed is told only once all has come in, and also if nothing here had to change", async () => {
  const ids = Array.from({ length: 12 }, (_, i) => `f${i}`);
  const all = ids.map((id) => file(id, `Text of ${id}.`));
  try {
    const { iPhone, w } = await start([...all, file("here", "On both.")]);
    await iPhone.put([file("here", "On both.")]);
    await agree(iPhone);
    // Five at once, and then the writer is in the middle of something.
    quota = undefined;
    const { quiet } = iPhone.here.taking;
    let times = 0;
    iPhone.here.taking.quiet = async () => ++times < 3 && quiet();
    const end = await iPhone.round();
    assert.equal(end.is, "busy");
    const came = iPhone.writing.docs.length - 1;
    assert.ok(came > 0 && came < 12, String(came));
    assert.deepEqual(await told(iPhone, null), {
      standing: { is: "joining" },
    });
    iPhone.here.taking.quiet = quiet;
    w.now += 60_000;
    assert.equal(await iPhone.sync(), "done");
    const { joined } = await told(iPhone);
    assert.deepEqual(joined, {
      ...{ came: 12, renamed: [], differed: [], back: [] },
    });
  } finally {
    quota = 1e12;
  }

  const { mac, iPhone } = await start([file("a", "One."), file("b", "Two.")]);
  const docs = clone(mac.writing.docs);
  await mac.remove("b");
  assert.equal(await mac.sync(), "done");
  await iPhone.put(docs);
  await agree(iPhone);
  assert.equal(await iPhone.sync(), "done");
  assert.equal(iPhone.writes, 0);
  assert.equal(iPhone.copies.size, 0);
  const { joined } = await told(iPhone);
  assert.deepEqual(joined, {
    ...{ came: 0, renamed: [], differed: [] },
    back: [{ id: "b", title: "Title of b", folder: "" }],
  });
});

for (const at of ["after the copy", "before the writing"])
  test(`closed ${at}, and the yes is withdrawn: asked again, and the copy is from the second yes`, async () => {
    for (const how of ["off and on", "signed in again"]) {
      const { mac, iPhone } = await closedAt(at);
      const { started } = (await iPhone.notes()).about;
      assert.equal(started, at === "before the writing");
      assert.deepEqual(copiesOf(iPhone, "same"), [
        ["copy", "pending", "The same."],
      ]);
      const from = iPhone.d.asked.length;
      if (how === "off and on") await offAndOn(iPhone);
      else
        await iPhone.d.change((kept) => ({
          ...kept,
          session: {
            ...kept.session,
            device: String(++sends).padStart(32, "0"),
          },
        }));
      await iPhone.change("mine", { markdown: "That week." });
      for (let i = 0; i < 2; i++) {
        assert.equal((await iPhone.round()).is, "join", how);
        assert.equal(iPhone.copies.size, 0);
      }
      assert.deepEqual(sentBy(iPhone, from), []);
      assert.equal(iPhone.doc("mac"), undefined);
      await agree(iPhone, "second");
      for (const x of [iPhone, mac, iPhone, mac])
        assert.equal(await x.sync(), "done", how);
      assert.deepEqual(copiesOf(iPhone, "mine"), [
        ["copy", "counts", "That week."],
      ]);
      assert.deepEqual(seen(iPhone), seen(mac));
    }
  });

/** What comes to the iPhone are new files only. */
async function onlyNew() {
  const both = await start([file("m1", "One."), file("m2", "Two.")]);
  await both.iPhone.put([file("mine", "Mine.")]);
  return both;
}
test("only new files come, and the page is closed once they are saved: it is joined, and the copy counts", async () => {
  for (const isOff of [false, true]) {
    const { mac, iPhone } = await closedAt("after the writing", onlyNew);
    if (isOff) await offAndOn(iPhone);
    await iPhone.change("mine", { markdown: "Later." });
    for (const x of [iPhone, mac, iPhone])
      assert.equal(await x.sync(), "done", isOff);
    assert.deepEqual(copiesOf(iPhone, "mine"), [["copy", "counts", "Mine."]]);
    assert.equal(iPhone.copies.get("copy")[0].docs.length, 1);
    assert.equal((await iPhone.notes()).about.joins, undefined);
    assert.deepEqual(seen(iPhone), seen(mac));
  }
});

test("only new files would come, and the page is closed before they are saved: one copy, with what was written since", async () => {
  const { mac, iPhone } = await closedAt("before the writing", onlyNew);
  await iPhone.change("mine", { markdown: "Later." });
  for (const x of [iPhone, mac, iPhone]) assert.equal(await x.sync(), "done");
  assert.deepEqual(copiesOf(iPhone, "mine"), [["copy", "counts", "Later."]]);
  assert.deepEqual(seen(iPhone), seen(mac));
});

test("what came in is deleted again at once, and the page is closed: it is joined all the same, and the copy is from before", async () => {
  for (const isOff of [false, true]) {
    const { mac, iPhone } = await closedAt("after the writing", onlyNew);
    await iPhone.remove("m1", "m2");
    await iPhone.change("mine", { markdown: "Later." });
    if (isOff) await offAndOn(iPhone);
    for (const x of [iPhone, mac, iPhone, mac])
      assert.equal(await x.sync(), "done");
    assert.deepEqual(copiesOf(iPhone, "mine"), [["copy", "counts", "Mine."]]);
    assert.deepEqual(
      seen(mac).files.map(({ id }) => id),
      ["mine"],
    );
    assert.deepEqual(seen(iPhone), seen(mac));
  }
});

test("a file deleted here before, which the batch would have brought, and brought back from Trash: nothing came in, and there is a copy", async () => {
  const { w, mac, iPhone } = await apart();
  await iPhone.remove("a");
  await agree(iPhone);
  iPhone.mem.limit = 0;
  assert.equal(await iPhone.sync(), "no-room");
  iPhone.mem.limit = Infinity;
  assert.equal(await iPhone.restore("a"), true);
  await iPhone.change("a", { markdown: "Written on." });
  w.now += 60_000;
  for (const x of [iPhone, mac, iPhone, mac])
    assert.equal(await x.sync(), "done");
  assert.deepEqual(copiesOf(iPhone, "a"), [["copy", "counts", "Written on."]]);
  assert.deepEqual(seen(iPhone), seen(mac));
});

/** What came in is on the iPhone's page, somebody typed on it, and it isn't
 *  stored, as the save failed. */
async function onThePage(make) {
  const both = await make();
  const { w, iPhone } = both;
  await agree(iPhone);
  const before = clone(iPhone.writing);
  iPhone.shown.show = (tell) => {
    tell();
    iPhone.shown.show = (tell) => tell();
    const typed = (d) =>
      d.id === "mine" ? { ...d, markdown: "Typed on." } : d;
    queueMicrotask(() =>
      iPhone.session.set((q) => ({ ...q, docs: q.docs.map(typed) })),
    );
  };
  iPhone.mem.fail = () => true;
  assert.equal(await iPhone.sync(), "behind");
  iPhone.mem.fail = null;
  w.now += 60_000;
  return { ...both, before };
}
for (const [what, make] of [
  ["changed and new files", () => apart()],
  ["only new files", () => onlyNew()],
])
  for (const when of ["while it waits", "after a round", "off and on"])
    test(`${what} are on the page, and are saved later (${when}): the copy is from before they came`, async () => {
      const { mac, iPhone, before } = await onThePage(make);
      const copied = (state) =>
        assert.deepEqual([...iPhone.copies], [["copy", [before, state]]]);
      copied("pending");
      const { taking } = iPhone.here;
      const { quiet } = taking;
      if (when === "off and on") await offAndOn(iPhone);
      if (when === "while it waits")
        taking.quiet = async () => {
          taking.quiet = quiet;
          await iPhone.session.save();
          return quiet();
        };
      else {
        const from = iPhone.d.asked.length;
        assert.equal(await iPhone.sync(), "busy");
        assert.equal(iPhone.d.asked.length, from);
        copied("pending");
        assert.equal(await iPhone.session.save(), true);
      }
      for (const x of [iPhone, mac, iPhone, mac])
        assert.equal(await x.sync(), "done");
      copied("counts");
      assert.deepEqual(seen(iPhone), seen(mac));
      assert.equal(mac.doc("mine").markdown, "Typed on.");
    });

/** Another tab has what came in on its page, and it isn't stored. This one was
 *  opened before. */
async function inAnotherTab(make = apart) {
  const both = await onThePage(make);
  const theirs = both.iPhone.session;
  await both.iPhone.open();
  assert.deepEqual(clone(both.iPhone.writing), both.before);
  return { ...both, theirs };
}
test("another tab stores what had come in there as this one joins: it stops, and the copy is from before", async () => {
  for (const make of [apart, onlyNew]) {
    const { mac, iPhone, before, theirs } = await inAnotherTab(make);
    const { taking } = iPhone.here;
    const { quiet } = taking;
    // Just before it is asked whether that is stored.
    taking.quiet = async () => {
      taking.quiet = quiet;
      assert.equal(await theirs.save(), true);
      return quiet();
    };
    assert.equal(await iPhone.sync(), "behind");
    assert.deepEqual([...iPhone.copies], [["copy", [before, "pending"]]]);
    await iPhone.open();
    for (const x of [iPhone, mac, iPhone, mac])
      assert.equal(await x.sync(), "done");
    assert.deepEqual([...iPhone.copies], [["copy", [before, "counts"]]]);
    assert.deepEqual(seen(iPhone), seen(mac));
  }
});

test("another tab stores what was typed just before it is asked for a batch: the round stops, and nothing typed is lost", async () => {
  const { mac, iPhone } = await start([file("a", "One."), file("b", "Two.")]);
  assert.equal(await iPhone.sync(), "done");
  const theirs = iPhone.session;
  await iPhone.open();
  await mac.change("b", { markdown: "Two, there." });
  assert.equal(await mac.sync(), "done");
  const { taking } = iPhone.here;
  const { hasBatch } = taking;
  taking.hasBatch = async (...batch) => {
    taking.hasBatch = hasBatch;
    theirs.set((q) => ({
      ...q,
      docs: q.docs.map((x) =>
        x.id === "a" ? { ...x, markdown: "Typed." } : x,
      ),
    }));
    assert.equal(await theirs.save(), true);
    return hasBatch(...batch);
  };
  const from = iPhone.d.asked.length;
  assert.equal(await iPhone.sync(), "behind");
  assert.equal(iPhone.d.asked.length, from);
  assert.equal(await iPhone.session.adopt(iPhone.newer), "adopted");
  for (const x of [iPhone, mac]) assert.equal(await x.sync(), "done");
  assert.equal(mac.doc("a").markdown, "Typed.");
  assert.deepEqual(seen(iPhone), seen(mac));
});

for (const [what, prepare, end] of [
  ["joins", () => {}, "done"],
  ["asks again, as the yes was withdrawn", offAndOn, "join"],
  [
    "finds the writer typing",
    async ({ here: { taking } }) => {
      const { write } = taking;
      taking.write = async () => {
        taking.write = write;
        return "busy";
      };
    },
    "busy",
  ],
])
  test(`what came is unsaved in another tab, and this one ${what}: the other can't store it any more, and the copy is from before`, async () => {
    const { mac, iPhone, before, theirs } = await inAnotherTab();
    await prepare(iPhone);
    assert.equal(await iPhone.sync(), end);
    if (end !== "done") assert.equal(iPhone.copies.size, 0);
    assert.equal(await theirs.save(), false);
    assert.ok(theirs.get().docs.some((x) => x.markdown === "Typed on."));
    if (end === "join") await agree(iPhone);
    for (const x of [iPhone, mac, iPhone, mac])
      assert.equal(await x.sync(), "done");
    assert.deepEqual([...iPhone.copies], [["copy", [before, "counts"]]]);
    assert.ok(!iPhone.writing.docs.some((x) => x.markdown === "Typed on."));
    assert.deepEqual(seen(iPhone), seen(mac));
  });

test("one file both have, and no new one: its versions tell that it came", async () => {
  const both = async () => {
    const all = await start([file("mine", "On the Mac.")]);
    await all.iPhone.put([file("mine", "On the iPhone.")]);
    return all;
  };
  const { mac, iPhone } = await closedAt("after the writing", both);
  await iPhone.change("mine", { markdown: "Later." });
  for (const x of [iPhone, mac, iPhone]) assert.equal(await x.sync(), "done");
  assert.deepEqual(copiesOf(iPhone, "mine"), [
    ["copy", "counts", "On the iPhone."],
  ]);
});

test("closed again and again before anything is stored: one copy, the newest", async () => {
  const { mac, iPhone } = await start([file("t", "On the Mac.")]);
  await iPhone.put([file("t", "Deleted."), file("mine", "First.")]);
  await iPhone.remove("t");
  await agree(iPhone);
  const { write } = iPhone.here.taking;
  for (let i = 0; i < 4; i++) {
    const closed = new Promise((done) => {
      iPhone.here.taking.write = () => (done("closed"), never);
    });
    assert.equal(await Promise.race([iPhone.sync(), closed]), "closed");
    iPhone.here.taking.write = write;
    await iPhone.open();
    await iPhone.change("mine", { markdown: `Later ${i}.` });
  }
  for (const x of [iPhone, mac, iPhone]) assert.equal(await x.sync(), "done");
  assert.deepEqual(copiesOf(iPhone, "mine"), [["copy", "counts", "Later 3."]]);
});

test("a round where nobody can tell whether a batch is stored takes nothing in and sends nothing", async () => {
  for (const format of [1, 2]) {
    const { mac, iPhone } = await start([file("a", "One.")]);
    assert.equal(await iPhone.sync(), "done");
    await mac.change("a", { markdown: "Two." });
    assert.equal(await mac.sync(), "done");
    await iPhone.change("a", { title: "Mine" });
    const kept = iPhone.mem.map.get(BATCH_KEY);
    iPhone.mem.map.set(BATCH_KEY, { format });
    const from = iPhone.d.asked.length;
    assert.equal(await iPhone.sync(), format === 1 ? "damaged" : "newer");
    assert.equal(iPhone.d.asked.length, from);
    assert.equal(iPhone.doc("a").markdown, "One.");
    iPhone.mem.map.set(BATCH_KEY, kept);
    for (const x of [iPhone, mac]) assert.equal(await x.sync(), "done");
    assert.deepEqual(seen(iPhone), seen(mac));
  }
});

test("while it is being joined there is nothing to answer; a yes that is over isn't one for a server that was put back", async () => {
  const { w, iPhone } = await closedAt("before the writing");
  const { set } = (await iPhone.d.readStore()).session;
  assert.equal(await iPhone.d.answerJoin(set, "late"), false);
  await offAndOn(iPhone);
  const { restored } = (await iPhone.notes()).progress;
  await restoredIs(w, restored + 1);
  try {
    // Also when it looks again.
    for (let i = 0; i < 2; i++) assert.equal(await iPhone.sync(), "join");
    // By no lower number can it go on.
    await restoredIs(w, restored);
    assert.equal(await iPhone.sync(), "restored");
  } finally {
    await restoredIs(w, restored);
  }
});

test("another tab saves as the first is about to join: the copy has what that one wrote", async () => {
  const { w, mac, iPhone } = await apart();
  await agree(iPhone);
  const other = tab(iPhone.mem);
  const loaded = await other.load();
  const { taking } = iPhone.here;
  const { write } = taking;
  taking.write = async (...change) => {
    taking.write = write;
    const updated = new Date(w.now).toISOString();
    await other.save({
      ...loaded,
      docs: loaded.docs.map((d) =>
        d.id === "mine" ? { ...d, markdown: "In the other tab.", updated } : d,
      ),
    });
    return write(...change);
  };
  assert.equal(await iPhone.sync(), "behind");
  await iPhone.open();
  for (const x of [iPhone, mac, iPhone, mac])
    assert.equal(await x.sync(), "done");
  assert.deepEqual(copiesOf(iPhone, "mine"), [
    ["copy", "counts", "In the other tab."],
  ]);
  assert.deepEqual(seen(iPhone), seen(mac));
});

test("without a copy nothing is joined, and the end says why", async () => {
  const { mac, iPhone } = await apart();
  const before = clone(iPhone.writing);
  await agree(iPhone);
  const from = iPhone.d.asked.length;
  iPhone.refusesCopy = () => new Error("It failed.");
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await iPhone.round(), { is: "no-copy" });
  iPhone.refusesCopy = () => null;
  assert.deepEqual(clone(iPhone.writing), before);
  assert.deepEqual(sentBy(iPhone, from), []);
  for (const x of [iPhone, mac, iPhone]) assert.equal(await x.sync(), "done");
  assert.deepEqual([...iPhone.copies], [["copy", [before, "counts"]]]);
});

test("the question comes without numbers if the folder list can't be read; an account with nothing but deletions needs none", async () => {
  const { iPhone } = await apart();
  iPhone.d.net = async (asked, send) => {
    const answer = await send();
    if (!/^GET .*items/.test(asked)) return answer;
    const bytes = new Uint8Array(await answer.arrayBuffer());
    bytes[bytes.length - 1] ^= 1;
    return new Response(bytes, answer);
  };
  assert.deepEqual(await iPhone.round(), { is: "join", here: 5 });

  const none = await start([file("x", "X."), file("y", "Y.")]);
  await none.mac.remove("x", "y");
  assert.equal(await none.mac.sync(), "done");
  await none.iPhone.put([file("mine", "Mine.")]);
  for (const x of [none.iPhone, none.mac]) assert.equal(await x.sync(), "done");
  assert.equal((await none.iPhone.notes()).about.joins, undefined);
  assert.deepEqual(seen(none.iPhone), seen(none.mac));
  assert.equal(none.mac.doc("mine").markdown, "Mine.");
});

test("the account was emptied, and new files are there before their list: asked", async () => {
  const { mac, iPhone } = await start([file("x", "X."), file("y", "Y.")]);
  await mac.remove("x", "y");
  assert.equal(await mac.sync(), "done");
  await mac.put([file("n1", "New one."), file("n2", "New two.")]);
  let left = 2;
  mac.d.net = async (asked, send) => {
    if (asked.startsWith("PUT") && left-- <= 0) throw new TypeError("Failed");
    return send();
  };
  assert.equal(await mac.sync(), "not-available");
  await iPhone.put([file("mine", "Mine.")]);
  assert.equal((await iPhone.round()).is, "join");
  assert.equal(iPhone.doc("n1"), undefined);
});

test("the yes is over where nobody has to agree any more: no later change makes a copy", async () => {
  const { w, mac, iPhone } = await apart();
  await agree(iPhone);
  // The account was emptied meanwhile.
  await w.db.prepare("DELETE FROM item").run();
  assert.equal(await iPhone.sync(), "done");
  assert.equal((await iPhone.notes()).about.joins, undefined);
  assert.equal(iPhone.copies.size, 0);
  assert.equal(mac.copies.size, 0);
});

test("nobody has to agree once there is no writing here any more: no copy of nothing, and none is left", async () => {
  const { mac, iPhone } = await closedAt("after the copy", onlyNew);
  await iPhone.remove("mine");
  for (const x of [iPhone, mac]) assert.equal(await x.sync(), "done");
  assert.equal(iPhone.copies.size, 0);
  assert.equal((await iPhone.notes()).about.joins, undefined);
  assert.deepEqual(seen(iPhone), seen(mac));
});

test("what came in had no room a minute ago: who agrees to join doesn't wait for that", async () => {
  const { mac, iPhone } = await apart();
  iPhone.memory.taken.until = shared.w.now + 10 * 60_000;
  await agree(iPhone);
  for (const x of [iPhone, mac, iPhone]) assert.equal(await x.sync(), "done");
  assert.deepEqual(seen(iPhone), seen(mac));
});

/** Writing, closing the page, lost requests, saves that fail: at random, and the
 *  same for the same `seed`. */
async function atRandom(seed, isApart = false, isPutBack = false) {
  let n = seed * 7919;
  const r = () => (n = (n * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const pick = (all) => all[Math.floor(r() * all.length)];
  const { w, mac, iPhone } = await start(
    [file("a", "Aaa."), file("b", "Bbb.", { folder: "F" }), file("c", "Ccc.")],
    ["F"],
  );
  const both = [mac, iPhone];
  const log = [];
  /** What was written, and in which file. */
  const written = new Map();
  if (isApart) {
    // The iPhone has writing of its own, and joins.
    written.set("own1", "a").set("own2", "own").set("own3", "same name");
    const updated = new Date(w.now + (seed % 2 ? 1000 : -1000)).toISOString();
    await iPhone.put(
      [
        file("a", "own1", { updated }),
        file("own", "own2", { folder: "G", revisions: [named("o", "own2")] }),
        file("same name", "own3", { title: mac.doc("b").title, folder: "F" }),
      ],
      ["F", "G"],
    );
    assert.equal(await iPhone.sync(), "join");
    await agree(iPhone);
  } else assert.equal(await iPhone.sync(), "done");
  let count = 0;
  async function act(x) {
    const { docs } = seen(x).files.length ? x.writing : { docs: [] };
    const doc = pick(docs.filter((d) => !x.rules.isUntouched(d)));
    if (!doc) return;
    w.now += Math.floor(r() * 90_000);
    const updated = new Date(w.now).toISOString();
    const set = (change) => (
      x.session.set(change),
      x.session.save().catch(() => false)
    );
    const change = (to) =>
      set((q) => ({
        ...q,
        docs: q.docs.map((d) => (d.id === doc.id ? { ...d, ...to(d) } : d)),
      }));
    const kind = r();
    const text = `t${++count}t`;
    log.push(`${x.here.device} ${kind.toFixed(2)} ${doc.id} ${text}`);
    if (kind < 0.55) {
      written.set(text, doc.id);
      const front = r() < 0.3;
      return change(({ markdown }) => ({
        updated,
        markdown: front ? `${text}\n\n${markdown}` : `${markdown}\n\n${text}`,
      }));
    }
    if (kind < 0.65) return change(() => ({ title: `Name ${count}` }));
    if (kind < 0.75) {
      const folder = pick(["", "F", "G"]);
      return set((q) => ({
        ...q,
        folders: [...new Set([...q.folders, folder])].filter(Boolean),
        docs: q.docs.map((d) => (d.id === doc.id ? { ...d, folder } : d)),
      }));
    }
    if (kind < 0.8) {
      if (r() < 0.4 && x.trash.length) {
        const { id } = pick(x.trash).doc;
        if (!x.doc(id)) return x.restore(id).catch(() => false);
      }
      return x.remove(doc.id).catch(() => false);
    }
    if (kind < 0.87) {
      written.set(text, text);
      const made = { ...makeDoc(`New ${count}`, "", text), id: text, updated };
      return set((q) => ({ ...q, docs: [...q.docs, made] }));
    }
    const version = named(`v${count}`, doc.markdown);
    return change(({ revisions = [] }) => ({
      revisions: [...revisions, { ...version, at: updated, captured: updated }],
    }));
  }
  const why = () => `seed ${seed}\n${log.join("\n")}`;
  // The yes of the sign-in from before the server was put back is over, if it had
  // changed nothing yet: the writer says it again.
  const joinAgain = async (x, end) => {
    if (end !== "join") return;
    assert.ok(isPutBack && isApart && x === iPhone, why());
    await agree(x);
  };
  let rows;
  for (let i = 0; i < 12; i++) {
    if (isPutBack && i === 2) rows = await savedRows(w);
    if (isPutBack && (i === 6 || i === 9)) {
      log.push("The server is put back.");
      await serverPutBack(w, rows, both);
    }
    const x = pick(both);
    for (let times = Math.floor(r() * 3); times > 0; times--) await act(x);
    if (r() < 0.35) {
      x.moments = 0;
      x.closeAt = 1 + Math.floor(r() * 9);
    }
    const often = r() < 0.4 ? 0.15 : 0;
    x.d.net = async (_asked, send) => {
      // A page that is closed ends its requests, and its round with them.
      const { session } = x;
      const isClosed = () => x.at || x.session !== session;
      if (r() < often) await Promise.race([act(x), x.closed]);
      if (isClosed()) return never;
      if (r() < often / 3) throw new TypeError("Failed to fetch");
      const answer = await send();
      if (isClosed()) return never;
      if (r() < often / 3) throw new TypeError("Failed to fetch");
      return answer;
    };
    if (r() < 0.25) {
      let left = Math.floor(r() * 4);
      x.mem.fail = () => left-- === 0;
    }
    if (r() < 0.4)
      x.shown.show = (tell) => (tell(), queueMicrotask(() => void act(x)));
    const end = await x.sync();
    log.push(`${x.here.device}: ${end} ${x.at}`);
    assert.notEqual(end, "it never ends", why());
    x.closeAt = Infinity;
    x.mem.fail = null;
    x.shown.show = (tell) => tell();
    x.d.net = (_asked, send) => send();
    if (end === "closed") {
      await new Promise((done) => setTimeout(done, 2));
      const before = JSON.stringify(x.writing);
      await x.open();
      const now = JSON.stringify(both.map((one) => [one.writing, one.trash]));
      // Typed and never saved, it went with the page.
      for (const text of written.keys())
        if (before.includes(text) && !now.includes(text)) written.delete(text);
    } else assert.equal(await x.session.save(), true, why());
    await joinAgain(x, end);
    w.now += 60_000;
  }
  w.now += 16 * 60_000;
  for (let i = 0; i < 4; i++)
    for (const x of both) {
      const end = await x.sync();
      await joinAgain(x, end);
      if (i > 1) assert.equal(end, "done", why());
      w.now += 60_000;
    }
  assert.deepEqual(seen(iPhone), seen(mac), why());
  // Of what was only on the Mac nothing is in it.
  const copies = [...iPhone.copies.values()];
  if (!isPutBack) assert.equal(copies.length, isApart ? 1 : 0, why());
  for (const [, state] of copies) assert.equal(state, "counts", why());
  const isOfMac = copies[0]?.[0].docs.some(({ id }) => id === "c");
  assert.ok(isPutBack || !isOfMac, why());
  const trashed = JSON.stringify(both.map((one) => one.trash));
  for (const [text, id] of written) {
    const there = seen(mac).files.find((x) => x.id === id);
    if (!there) {
      assert.ok(trashed.includes(text), `${text} isn't in Trash. ${why()}`);
      continue;
    }
    const { markdown, versions } = there;
    const times = markdown.split(text).length - 1;
    assert.ok(times < 2, `${text} is there twice. ${why()}`);
    const isThere =
      times || versions.some((v) => v.includes(text)) || trashed.includes(text);
    assert.ok(isThere, `${text} is lost. ${why()}`);
  }
}
test("at random: both end with the same writing, and nothing that was saved is lost or doubled", async () => {
  // More with RUNS, others with SEED.
  const { RUNS = 40, SEED = 1 } = process.env;
  for (let i = 0; i < Number(RUNS); i++) await atRandom(Number(SEED) + i);
});
test("at random, with writing on both devices before: the same", async () => {
  const { RUNS = 40, SEED = 1 } = process.env;
  for (let i = 0; i < Number(RUNS); i++) await atRandom(Number(SEED) + i, true);
});
test("at random, with a server that is put back twice: the same", async () => {
  const { RUNS = 40, SEED = 1 } = process.env;
  for (let i = 0; i < Number(RUNS); i++) {
    const seed = Number(SEED) + i;
    await atRandom(seed, seed % 2 > 0, true);
  }
});

// ---- The server was put back ----

/** Two devices that had all in common, the rows of the server then, and what
 *  was written since. The iPhone hasn't told all of it. */
async function since() {
  const both = await start(
    [
      file("a", "One.", { revisions: [named("v", "Draft.")] }),
      file("b", "Two.", { folder: "Novel" }),
      file("c", "Three."),
      file("told", "Deleted, and told."),
      file("untold", "Deleted, and not told."),
      file("old", "As it was."),
    ],
    ["Novel"],
  );
  const { w, mac, iPhone } = both;
  for (const x of [iPhone, mac]) assert.equal(await x.sync(), "done");
  const rows = await savedRows(w);
  await mac.change("a", { markdown: "One, written anew." });
  await mac.change("b", { title: "Second" });
  await mac.remove("told");
  await mac.session.set((q) => ({
    ...q,
    docs: [...q.docs, file("new", "Only since then.")],
  }));
  assert.equal(await mac.session.save(), true);
  for (const x of [mac, iPhone, mac]) assert.equal(await x.sync(), "done");
  await iPhone.change("c", { markdown: "Three, on the way." });
  await iPhone.change("untold", { markdown: "Changed, and then deleted." });
  await iPhone.remove("untold");
  return { ...both, rows };
}
const isAfter = (x, where, title = "Second") => {
  const files = Object.fromEntries(seen(x).files.map((one) => [one.id, one]));
  // Nobody can tell whether what was deleted since is wanted: it comes back.
  const names = ["a", "b", "c", "new", "old", "told", "untold"];
  assert.deepEqual(Object.keys(files), names, where);
  assert.equal(files.told.markdown, "Deleted, and told.", where);
  const { markdown, versions } = files.untold;
  const all = [markdown, ...versions].join();
  assert.ok(all.includes("Changed, and then deleted."), where);
  assert.equal(files.a.markdown, "One, written anew.", where);
  assert.equal(files.b.title, title, where);
  assert.equal(files.c.markdown, "Three, on the way.", where);
  assert.equal(files.new.markdown, "Only since then.", where);
};

test("the server was put back: nobody is asked, nothing written since is lost, and what was deleted since comes back, with a copy from before", async () => {
  const { w, mac, iPhone, rows } = await since();
  const before = clone(iPhone.writing);
  await serverPutBack(w, rows, [mac, iPhone]);
  for (const x of [iPhone, mac, iPhone, mac])
    assert.equal(await x.sync(), "done");
  for (const x of [mac, iPhone]) isAfter(x);
  assert.deepEqual(seen(iPhone), seen(mac));
  for (const [copy, state] of iPhone.copies.values())
    assert.deepEqual([copy, state], [before, "counts"]);
  assert.ok(iPhone.copies.size < 2 && mac.copies.size < 2);
  for (const x of [mac, iPhone])
    assert.equal((await x.notes()).about.joins, undefined);
  const { standing, joined } = await told(iPhone);
  assert.deepEqual(standing, { is: "on" });
  assert.equal(joined.came, 2);
  // It goes on as always.
  await mac.change("old", { markdown: "And on it goes." });
  for (const x of [mac, iPhone]) assert.equal(await x.sync(), "done");
  assert.equal(iPhone.doc("old").markdown, "And on it goes.");
});

test("closed at any moment after the server was put back: always the same end", async () => {
  let isOver = false;
  const places = new Set();
  for (let n = 1; !isOver; n++) {
    assert.ok(n < 120, "every moment was tried");
    const { w, mac, iPhone, rows } = await since();
    await serverPutBack(w, rows, [mac, iPhone]);
    // Something only the Mac has comes in.
    await mac.change("a", { markdown: "One, written anew." });
    assert.equal(await mac.sync(), "done");
    iPhone.moments = 0;
    iPhone.closeAt = n;
    const end = await iPhone.sync();
    isOver = end === "done";
    assert.ok(isOver || end === "closed", end);
    if (!isOver) places.add(iPhone.at);
    await iPhone.open();
    const where = `closed at moment ${n}, ${[...places].at(-1)}`;
    for (const x of [iPhone, mac, iPhone, mac])
      assert.equal(await x.sync(), "done", where);
    for (const x of [mac, iPhone]) isAfter(x, where);
    assert.deepEqual(seen(iPhone), seen(mac), where);
    assert.ok(iPhone.copies.size < 2, where);
    for (const [, state] of iPhone.copies.values())
      assert.equal(state, "counts", where);
  }
  assert.ok(places.has("before the notes") && places.has("after the notes"));
});

test("put back again before all was joined: one copy, and nobody is asked, also after signing in again", async () => {
  const { w, mac, iPhone, rows } = await since();
  await serverPutBack(w, rows, [mac, iPhone]);
  assert.equal(await mac.sync(), "done");
  const before = clone(iPhone.writing);
  iPhone.refusesCopy = () => full();
  assert.deepEqual(await iPhone.round(), { is: "again" });
  assert.deepEqual(await iPhone.round(), { is: "no-room", toJoin: true });
  const { joins } = (await iPhone.notes()).about;
  assert.equal(joins.again, true);
  assert.deepEqual((await told(iPhone)).standing, { is: "joining" });
  await serverPutBack(w, rows, [mac, iPhone]);
  assert.equal(await iPhone.sync(), "no-room");
  assert.equal((await iPhone.notes()).about.joins.copy, joins.copy);
  iPhone.refusesCopy = () => null;
  w.now += 60_000;
  for (const x of [iPhone, mac, iPhone, mac])
    assert.equal(await x.sync(), "done");
  for (const x of [mac, iPhone]) isAfter(x);
  for (const [id, copy] of iPhone.copies)
    assert.deepEqual([id, copy], [joins.copy, [before, "counts"]]);
});

test("put back, and Trash can't be read, or there is no room: nothing is changed or sent", async () => {
  const { w, mac, iPhone, rows } = await since();
  await serverPutBack(w, rows, [mac, iPhone]);
  const before = clone(iPhone.writing);
  const there = await w.rows("item");
  const { trash } = iPhone.here;
  iPhone.here.trash = () => Promise.reject(new Error("Not now."));
  const { restored } = (await iPhone.notes()).progress;
  assert.equal(await iPhone.sync(), "busy");
  const notes = structuredClone(iPhone.d.syncDb().stored);
  assert.equal((await iPhone.notes()).progress.restored, restored);
  iPhone.here.trash = trash;
  iPhone.d.syncDb().refused = true;
  assert.equal(await iPhone.sync(), "no-room");
  iPhone.d.syncDb().refused = false;
  assert.deepEqual(iPhone.d.syncDb().stored, notes);
  assert.deepEqual(clone(iPhone.writing), before);
  assert.deepEqual(await w.rows("item"), there);
  for (const x of [iPhone, mac, iPhone, mac])
    assert.equal(await x.sync(), "done");
  for (const x of [mac, iPhone]) isAfter(x);
});

test("put back: what the tab knows of the server from before doesn't hold, also if another tab heard of it", async () => {
  const { w, mac, iPhone, rows } = await since();
  const { memory } = iPhone;
  assert.equal(await iPhone.sync(), "done");
  const stale = () => {
    memory.taken.none.add("none");
    memory.taken.refused.set("refused", 9);
    memory.left.add(JSON.stringify(["left"]), "refused");
  };
  const isGone = () =>
    assert.deepEqual(
      [memory.taken.none.size, memory.taken.refused.size],
      [0, 0],
    ) ?? assert.equal(memory.left.all().size, 0);
  stale();
  assert.ok(memory.taken.ids.size);
  await serverPutBack(w, rows, [mac, iPhone]);
  assert.equal(await iPhone.sync(), "done");
  isGone();
  assert.ok(memory.taken.ids.size);
  stale();
  await serverPutBack(w, rows, [mac, iPhone]);
  // Both heard of it; the other goes on first.
  assert.deepEqual(await iPhone.round(), { is: "again" });
  iPhone.memory = iPhone.rules.begin();
  assert.equal(await iPhone.sync(), "done");
  iPhone.memory = memory;
  const copies = iPhone.copies.size;
  const from = iPhone.d.asked.length;
  assert.equal(await iPhone.sync(), "done");
  isGone();
  assert.ok(!iPhone.d.asked.slice(from).some((a) => a.endsWith("after=0")));
  assert.equal(iPhone.copies.size, copies);
  assert.equal(memory.putBack, undefined);
});

test("put back, and a file is changed and deleted before all is joined: it comes back with its last words", async () => {
  const text = "As it was, and a week of new writing.";
  for (const why of ["no room for the copy", "no connection", "in between"]) {
    const { w, mac, iPhone, rows } = await since();
    const deleteIt = async () => {
      await iPhone.change("old", { markdown: text });
      await iPhone.remove("old");
    };
    // Never in common with anything: it stays in Trash, and nobody is told.
    await iPhone.session.set((q) => ({
      ...q,
      docs: [...q.docs, file("own", "Only here.")],
    }));
    await iPhone.remove("own");
    await serverPutBack(w, rows, [mac, iPhone]);
    assert.deepEqual(await iPhone.round(), { is: "again" });
    if (why === "no room for the copy") {
      iPhone.refusesCopy = () => full();
      assert.equal(await iPhone.sync(), "no-room");
      await deleteIt();
    } else if (why === "no connection") {
      iPhone.d.net = () => Promise.reject(new TypeError("Failed to fetch"));
      assert.equal(await iPhone.sync(), "no-answer");
      await deleteIt();
    } else {
      // The round has begun, and nothing has come yet.
      let isDone = false;
      iPhone.d.net = async (_asked, send) => {
        if (!isDone) {
          isDone = true;
          await deleteIt();
        }
        return send();
      };
    }
    if (why !== "in between") iPhone.d.net = (_asked, send) => send();
    iPhone.refusesCopy = () => null;
    w.now += 60_000;
    for (const x of [iPhone, mac, iPhone, mac])
      assert.equal(await x.sync(), "done", why);
    for (const x of [mac, iPhone]) isAfter(x, why);
    assert.deepEqual(seen(iPhone), seen(mac), why);
    const { markdown, versions } = seen(mac).files.find((d) => d.id === "old");
    assert.ok([markdown, ...versions].join().includes(text), why);
    assert.ok(
      iPhone.trash.some(({ doc }) => doc.id === "own"),
      why,
    );
    assert.ok(!mac.trash.some(({ doc }) => doc.id === "own"), why);
  }
});

test("the question about many deletions says for which state of the server it is", async () => {
  const { w, mac, iPhone, ids, question, answer } = await asked();
  const rows = await savedRows(w);
  await serverPutBack(w, rows, [mac, iPhone]);
  for (const x of [iPhone, mac, iPhone, mac])
    assert.equal(await x.sync(), "done");
  await mac.remove(...ids);
  assert.equal(await mac.sync(), "done");
  const next = await iPhone.round();
  assert.equal(next.is, "many-deleted");
  assert.ok(next.restored > question.restored);
  const late = { upTo: next.upTo, restored: question.restored };
  assert.equal(await answer("delete", late), false);
  assert.equal(await answer("delete", next), true);
});

test("put back while the writer types: it waits, and nothing is noted yet", async () => {
  const { w, mac, iPhone, rows } = await since();
  await serverPutBack(w, rows, [mac, iPhone]);
  assert.deepEqual(await iPhone.round(), { is: "again" });
  const notes = structuredClone(iPhone.d.syncDb().stored);
  const { taking } = iPhone.here;
  const { quiet } = taking;
  taking.quiet = async () => false;
  assert.deepEqual(await iPhone.round(), { is: "busy" });
  assert.deepEqual(iPhone.d.syncDb().stored, notes);
  taking.quiet = quiet;
  for (const x of [iPhone, mac, iPhone, mac])
    assert.equal(await x.sync(), "done");
  for (const x of [mac, iPhone]) isAfter(x);
});

test("put back just after joining changed the writing: the copy from before stays, and there is one more", async () => {
  const { w, mac, iPhone } = await apart();
  const before = clone(iPhone.writing);
  const { restored } = (await mac.notes()).progress;
  await agree(iPhone);
  const { taking } = iPhone.here;
  const { write } = taking;
  taking.write = async (...change) => {
    taking.write = write;
    const end = await write(...change);
    await restoredIs(w, restored + 1);
    return end;
  };
  try {
    for (const x of [iPhone, mac, iPhone, mac])
      assert.equal(await x.sync(), "done");
    assert.deepEqual(iPhone.copies.get("copy"), [before, "counts"]);
    assert.equal(iPhone.copies.size, 2);
    for (const [, state] of iPhone.copies.values())
      assert.equal(state, "counts");
    assert.deepEqual(seen(iPhone), seen(mac));
  } finally {
    await restoredIs(w, restored);
  }
});

test("put back, and all that was saved since is missing in the bucket: the devices still have it", async () => {
  const { w, mac, iPhone, rows } = await since();
  const saves = new Set(Object.fromEntries(rows).item.map((row) => row.save));
  const newer = (await w.rows("item")).filter((row) => !saves.has(row.save));
  assert.ok(newer.length > 3);
  for (const { id, save } of newer)
    for (const name of [...w.files.keys()])
      if (name.includes(id) && name.includes(save)) w.files.delete(name);
  await serverPutBack(w, rows, [mac, iPhone]);
  for (const x of [iPhone, mac, iPhone, mac])
    assert.equal(await x.sync(), "done");
  // Of two titles the server's stands, also an older one.
  for (const x of [mac, iPhone]) isAfter(x, undefined, "Title of b");
  assert.deepEqual(seen(iPhone), seen(mac));
});

test("put back, and there is no writing on the device: it takes in all without a copy", async () => {
  const { w, mac, iPhone, rows } = await since();
  for (const { id } of iPhone.writing.docs) await iPhone.remove(id);
  await iPhone.session.set((q) => ({ ...q, docs: [], folders: [] }));
  assert.equal(await iPhone.session.save(), true);
  await serverPutBack(w, rows, [mac, iPhone]);
  assert.equal(await iPhone.sync(), "done");
  assert.equal(iPhone.copies.size, 0);
  assert.equal((await iPhone.notes()).about.joins, undefined);
  for (const x of [mac, iPhone]) assert.equal(await x.sync(), "done");
  for (const x of [mac, iPhone]) isAfter(x);
});
