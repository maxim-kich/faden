// Two devices of one writer that send and take in (src/platform/sync/), each
// with the app's own session, storage and notes, against the server's own code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADA, codeIn } from "./account-site.js";
import { device } from "./account-app.js";
import { loadTs } from "./load-ts.js";
import { site } from "./locked-files-site.js";
import { memory, size, tab } from "./store-memory.js";
import { file, named } from "./sync-devices.js";

const { createSession } = await loadTs("core/session.ts");
const { initialWorkspace } = await loadTs("workspace.ts");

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
    spared: [],
    version: "1",
    writes: 0,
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
    here: {
      isBehind: async () => false,
      stored: () => a.session.stored(),
      trash: async () => a.trash,
      forgetTrace: async () => {},
      spare: (ids) => a.spared.push(...ids),
      device: `${name}, Safari`,
      newId: () => `${name}-${++sends}`,
      now: () => w.now,
      taking: {
        async write(before, after) {
          a.writes++;
          const saved = a.session.exchange(
            before,
            after,
            () => true,
            (tell) => tell(),
          );
          if (!saved) return "busy";
          if (await saved) return "stored";
          await a.session.adopt(async () =>
            a.session.stored() === before ? () => before : null,
          );
          return "no-room";
        },
        nameOf: ({ why, device: from }) =>
          why === "original text" ? "Original" : `From ${from.split(",")[0]}`,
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
        new Promise((done) => (a.onClosed = () => done({ is: "closed" }))),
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
  const none = "used = 0, rows_until = 0, bytes_until = 0";
  await w.db.prepare(`UPDATE account SET ${none}`).run();
  const mac = await app(first, "Mac", shared);
  const iPhone = await app(second, "iPhone", shared);
  await mac.put(docs, folders);
  assert.equal(await mac.sync(), "done");
  return { w, mac, iPhone };
}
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
  iPhone.here.taking.write = async (before, after) => {
    await iPhone.change("b", { markdown: "Two, all the time." });
    return write(before, after);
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
  iPhone.here.newId = () => {
    iPhone.d.syncDb().refused = false;
    return newId();
  };
  assert.equal(await iPhone.sync(), "no-room");
  assert.equal(iPhone.doc("a").markdown, "One.");
  assert.equal(await mac.sync(), "done");
  assert.equal(mac.doc("b").markdown, "Two, on the iPhone.");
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

test("another device's deletion isn't taken in yet, and changes nothing", async () => {
  const { w, mac, iPhone } = await start([
    file("a", "One."),
    file("b", "Two."),
  ]);
  assert.equal(await iPhone.sync(), "done");
  mac.trash = [{ id: "t1", deletedAt: w.now, doc: mac.doc("a") }];
  await mac.put([mac.doc("b")]);
  assert.equal(await mac.sync(), "done");
  assert.equal(await iPhone.sync(), "another-device");
  assert.equal(iPhone.doc("a").markdown, "One.");
  assert.equal((await iPhone.notes()).progress.expecting, undefined);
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

test("a device with writing of its own that never synced takes nothing in and sends nothing", async () => {
  const { mac, iPhone } = await start([file("a", "One.")]);
  await iPhone.put([file("mine", "My own.")]);
  assert.equal(await iPhone.sync(), "not-empty");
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
  assert.equal(await mac.sync(), "done");
  iPhone.spared.length = 0;
  let sparedThen;
  const { write } = iPhone.here.taking;
  iPhone.here.taking.write = (before, after) => {
    sparedThen = [...iPhone.spared];
    return write(before, after);
  };
  assert.equal(await iPhone.sync(), "done");
  assert.ok(sparedThen.includes(version), String(sparedThen));
  assert.deepEqual(seen(iPhone), seen(mac));
  assert.deepEqual(seen(iPhone).files[0].versions, []);
});
