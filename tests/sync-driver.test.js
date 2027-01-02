// When Faden sends (src/core/sync/when.ts), and what keeps it going while it is
// open (src/platform/sync/driver.ts), against the server's own code.
// tests/browser/sync-driver.spec.ts has the app and real tabs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADA, codeIn } from "./account-site.js";
import { device, unanswered } from "./account-app.js";
import { loadTs } from "./load-ts.js";
import { site } from "./locked-files-site.js";
import { file, named } from "./sync-devices.js";

const { whenToSend } = await loadTs("core/sync/when.ts");
const { fingerprint } = await loadTs("sync/units.ts");
const SECOND = 1000;
const MINUTE = 60_000;

test("a round that got no further waits longer each time, and an answer begins anew", () => {
  const when = whenToSend();
  const miss = () => when.ended({ is: "no-answer" }, 0) / MINUTE;
  assert.deepEqual([miss(), miss(), miss(), miss(), miss()], [1, 2, 5, 15, 15]);
  assert.equal(when.ended({ is: "done" }, 0), null);
  assert.equal(miss(), 1);
});

test("a save sends once a minute at most, and never before the server said", () => {
  const when = whenToSend();
  assert.equal(when.saved(5), 5);
  when.began(5);
  when.ended({ is: "done" }, 10);
  assert.equal(when.saved(20), 5 + MINUTE);
  assert.equal(when.saved(2 * MINUTE), 2 * MINUTE);
  const until = when.ended({ is: "wait", seconds: 3600 }, 0);
  assert.equal(until, 60 * MINUTE);
  for (const next of [
    when.saved(20),
    when.back(20, true),
    when.back(20, false),
    when.changed(20, false),
  ])
    assert.equal(next, until);
  // Switched off and on by the writer: once more.
  assert.equal(when.changed(20, true), 20);
});

test("online again, or in front again: no more waiting for a server that was away", () => {
  const when = whenToSend();
  when.began(0);
  for (let i = 0; i < 4; i++) when.ended({ is: "no-answer" }, 0);
  assert.equal(when.saved(10), 15 * MINUTE);
  assert.equal(when.back(10, false), MINUTE);
  assert.equal(when.back(10, true), 10);
});

test("a clock that was put back holds up nothing", () => {
  const when = whenToSend();
  const day = 24 * 60 * MINUTE;
  when.began(day);
  assert.equal(when.ended({ is: "done" }, day), null);
  assert.equal(when.saved(1000), 1000 + MINUTE);
  for (const next of ["saved", "back", "changed"]) {
    const when = whenToSend();
    when.began(day);
    when.ended({ is: "wait", seconds: 600 }, day);
    assert.equal(when[next](1000, false), 1000 + 10 * MINUTE, next);
    // And goes on as usual.
    assert.equal(when.saved(1000 + MINUTE), 1000 + 10 * MINUTE, next);
  }
});

test("what only the writer can change stops it, whatever is saved", () => {
  for (const is of [
    "off",
    "nobody",
    "signed-out",
    "needed",
    "no-crypto",
  ].concat(["newer", "damaged", "not-empty", "another-device", "restored"])) {
    const when = whenToSend();
    when.began(0);
    assert.equal(when.ended({ is }, 0), null, is);
    assert.equal(when.saved(MINUTE), null, is);
    assert.equal(when.back(MINUTE, true), null, is);
    assert.equal(when.changed(10, true), 10, is);
    assert.equal(when.saved(MINUTE), MINUTE, is);
  }
});

test("each other end has a time after which it goes on", () => {
  const next = (end) => whenToSend().ended(end, 0);
  assert.equal(next({ is: "again" }), 0);
  assert.equal(next({ is: "full", used: 1, limit: 1 }), 10 * MINUTE);
  for (const is of ["elsewhere", "behind", "busy", "changed"])
    assert.equal(next({ is }), MINUTE, is);
  for (const is of ["no-room", "not-kept", "no-copy", "many-deleted"])
    assert.equal(next({ is }), 15 * MINUTE, is);
  for (const is of ["not-available", "other-keys", "unconfirmed"])
    assert.equal(next({ is }), MINUTE, is);
  // Only what came in has no room: what is written goes on being sent.
  const when = whenToSend();
  assert.equal(when.ended({ is: "no-room", toTake: true }, 0), 15 * MINUTE);
  assert.equal(when.saved(MINUTE), MINUTE);
});

// ---- The driver ----

let quota = 1e12;
globalThis.navigator.userAgent ??= "";
Object.defineProperty(globalThis.navigator, "locks", {
  configurable: true,
  value: { request: async (_name, _how, run) => run({}) },
});
Object.defineProperty(globalThis.navigator, "storage", {
  configurable: true,
  value: { estimate: async () => ({ quota, usage: 0 }) },
});
globalThis.document = new EventTarget();
document.visibilityState = "visible";
globalThis.window = new EventTarget();

/** One device for all of these: each takes a second and much memory. */
let shared;
async function make() {
  const w = await site();
  const d = await device(w);
  await w.invite(ADA);
  await d.askForCode(ADA, w.now);
  await d.enterCode(codeIn((await w.sent()).at(-1).text), w.now);
  assert.equal((await (await d.newRecoveryKey()).save()).keys, "ready");
  const { connection: by } = await d.connection();
  by.end();
  return { w, d, by, driver: await d.rounds() };
}
/** Faden is open, with a clock that `pass` moves. */
async function open(
  docs,
  { on = true, notes = new Map(), keep = false, ...more } = {},
) {
  const { w, d, by, driver } = await (shared ??= make());
  await d.openAbout(by.set);
  if (!keep) d.syncDb().stored = notes;
  if (on) await d.switchSending(by.set, by.account, true);
  if (!keep) await w.db.prepare("DELETE FROM item").run();
  const none = "used = 0, rows_until = 0, bytes_until = 0";
  await w.db.prepare(`UPDATE account SET ${none}`).run();
  d.net = (_asked, go) => go();
  d.asked.length = 0;
  document.visibilityState = "visible";
  const timers = new Set();
  const saved = new Set();
  let ids = 0;
  const s = {
    w,
    d,
    by,
    driver,
    trash: [],
    spared: null,
    writing: { version: 1, docs, folders: [], settings: {}, sources: [] },
    write(id, markdown) {
      const updated = new Date(w.now).toISOString();
      const docs = s.writing.docs.map((x) =>
        x.id === id ? { ...x, markdown, updated } : x,
      );
      s.writing = { ...s.writing, docs };
      saved.forEach((tell) => tell());
    },
    /** Lets what is under way end: the next timer, or nothing at all. */
    async settle() {
      for (let quiet = 0; quiet < 10;) {
        await new Promise((done) => setTimeout(done, 2));
        quiet = driver.sending()?.is.is === "sending" ? 0 : quiet + 1;
      }
    },
    async pass(ms) {
      const end = w.now + ms;
      for (;;) {
        await s.settle();
        const next = [...timers].sort((a, b) => a.at - b.at)[0];
        if (!next || next.at > end) break;
        w.now = Math.max(w.now, next.at);
        timers.delete(next);
        next.run();
      }
      w.now = end;
    },
    /** A second passes while something is under way. False: nobody waits for
     *  it. */
    beat() {
      const next = [...timers].find(({ at }) => at === w.now + SECOND);
      if (!timers.delete(next)) return false;
      next.run();
      return true;
    },
    see(visible) {
      document.visibilityState = visible ? "visible" : "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
    },
    save: () => saved.forEach((tell) => tell()),
    is: () => driver.sending()?.is.is,
    files: async () => {
      const rows = await w.rows("item");
      return rows.length;
    },
  };
  s.stop = driver.keepSending(
    {
      isBehind: async () => false,
      stored: () => s.writing,
      trash: async () => s.trash,
      newId: () => `send-${++ids}`,
      now: () => w.now,
      onSaved(tell) {
        saved.add(tell);
        return () => saved.delete(tell);
      },
      days: () => 30,
      spare: (ids) => (s.spared = ids),
      onRead: (look) => ((s.look = look), () => (s.look = null)),
      ...more,
    },
    {
      set(run, ms) {
        const timer = { run, at: w.now + ms };
        timers.add(timer);
        return timer;
      },
      clear: (timer) => timers.delete(timer),
    },
  );
  await s.pass(0);
  return s;
}

test("it sends as Faden opens, after a pause in saving, and nothing without need", async () => {
  const s = await open([file("a", "It was night."), file("b", "It rained.")]);
  assert.equal(s.is(), "done");
  assert.equal(await s.files(), 3, "two files and the list");
  s.d.asked.length = 0;
  s.see(false);
  s.see(true);
  window.dispatchEvent(new Event("online"));
  await s.pass(60 * MINUTE);
  assert.deepEqual(s.d.asked, []);
  // Typing: the saves come one after the other.
  for (let i = 0; i < 5; i++) {
    s.write("a", `It was day ${i}.`);
    await s.pass(2 * SECOND);
  }
  assert.equal(s.d.asked.length, 0);
  await s.pass(10 * SECOND);
  assert.equal(s.d.asked.length, 1);
  assert.equal(s.driver.sending().is.is, "done");
  s.stop();
  s.write("a", "After the end.");
  await s.pass(60 * MINUTE);
  assert.equal(s.d.asked.length, 1);
});

test("a full account: what is new is tried again, also if something else went meanwhile", async () => {
  const s = await open([file("a", "It was night.")]);
  await s.w.db.prepare("UPDATE account SET used = 100000000").run();
  const docs = [...s.writing.docs, file("n", "New.")];
  s.writing = { ...s.writing, docs };
  s.write("a", "It was dark.");
  await s.pass(2 * MINUTE);
  assert.equal(s.is(), "full");
  // An old file still goes, and that isn't all.
  s.write("a", "It was day.");
  await s.pass(2 * MINUTE);
  assert.equal(s.is(), "full");
  await s.w.db.prepare("UPDATE account SET used = 1000").run();
  await s.pass(15 * MINUTE);
  assert.equal(s.is(), "done");
  assert.equal(await s.files(), 3, "two files and the list");
  s.stop();
});

test("hidden, it starts nothing; seen again, it sends", async () => {
  const s = await open([file("a", "It was night.")]);
  s.d.asked.length = 0;
  s.write("a", "It was day.");
  s.see(false);
  await s.pass(60 * MINUTE);
  assert.deepEqual(s.d.asked, []);
  s.see(true);
  await s.pass(0);
  assert.equal(s.d.asked.length, 1);
  s.stop();
});

test("switched off it asks nothing, and switched on it sends at once", async () => {
  const s = await open([file("a", "It was night.")], { on: false });
  assert.equal(s.is(), "off");
  s.write("a", "It was day.");
  await s.pass(60 * MINUTE);
  assert.deepEqual(s.d.asked, []);
  await s.d.switchSending(s.by.set, s.by.account, true);
  await s.pass(0);
  assert.equal(s.is(), "done");
  await s.d.switchSending(s.by.set, s.by.account, false);
  await s.pass(0);
  s.d.asked.length = 0;
  s.write("a", "Not to be sent.");
  await s.pass(60 * MINUTE);
  assert.deepEqual(s.d.asked, []);
  s.stop();
});

test("switched on in the middle of a round that found it off", async () => {
  const s = await open([file("a", "It was night.")]);
  // Off, and on again before the round that is under way has ended.
  s.d.net = async (_asked, go) => {
    s.d.net = (_asked, go) => go();
    await s.d.switchSending(s.by.set, s.by.account, false);
    const answer = await go();
    await s.d.switchSending(s.by.set, s.by.account, true);
    return answer;
  };
  s.write("a", "It was day.");
  await s.pass(3 * MINUTE);
  assert.equal(s.is(), "done");
  assert.equal(s.d.net.length, 2);
  s.stop();
});

test("a server that is away is asked less and less, and at once when online again", async () => {
  const s = await open([file("a", "It was night.")]);
  s.d.net = unanswered;
  s.d.asked.length = 0;
  s.write("a", "It was day.");
  await s.pass(60 * MINUTE);
  assert.equal(s.is(), "no-answer");
  const asked = s.d.asked.length;
  assert.ok(asked >= 4 && asked <= 10, `${asked} requests in an hour`);
  s.d.net = (_asked, go) => go();
  window.dispatchEvent(new Event("online"));
  await s.pass(0);
  assert.equal(s.is(), "done");
  s.stop();
});

test("the notes of earlier keys go after a round, once: what is in Trash counts as here", async () => {
  const { d, by } = await (shared ??= make());
  const docs = [file("a", "It was night.")];
  const old = "52".repeat(16);
  const s = await open(docs, { on: false });
  await d.switchSending(old, by.account, true);
  const from = await d.openNotes(old);
  const gone = file("x", "In Trash.");
  const sent = { ...common(gone), print: fingerprint(gone.markdown) };
  const progress = {
    ...from.progress,
    sent: new Map([["x", [{ ...sent, markdown: gone.markdown }]]]),
    cleared: new Map([['["x","v9"]', new Date(s.w.now).toISOString()]]),
  };
  await d.saveNotes(from, { progress, keys: new Map() });
  s.trash = [{ version: 1, id: "t", deletedAt: s.w.now, doc: gone }];
  await d.switchSending(by.set, by.account, true);
  await s.pass(0);
  assert.equal(s.is(), "done");
  await s.settle();
  assert.equal(await d.openNotes(old), "nothing");
  s.stop();
  // What they said to spare is in the new ones, and known as Faden opens.
  const { stored } = d.syncDb();
  const again = await open(docs, { on: false, notes: stored });
  assert.deepEqual(again.spared, ["v9"]);
  again.stop();
});

test("versions the server has with a name stay whole, also where another tab sent them", async () => {
  const s = await open([
    file("a", "It was night.", { revisions: [named("v1", "Night.")] }),
  ]);
  assert.deepEqual(s.spared, ["v1"]);
  // Another tab is sending, and stores its notes.
  const { request } = navigator.locks;
  navigator.locks.request = async (_name, _how, run) => run(null);
  const from = await s.d.openNotes(s.by.set);
  const versions = new Map(from.progress.versions)
    .set('["a","v2"]', { rev: 1, print: "x", named: true })
    .set('["a","v3"]', { rev: 1, print: "x", named: false });
  const sentVersions = new Map([['["a","v.4"]', ["x"]]]);
  await s.d.saveNotes(from, {
    progress: { ...from.progress, versions, sentVersions },
    keys: from.keys,
  });
  s.write("a", "It was day.");
  await s.pass(2 * MINUTE);
  navigator.locks.request = request;
  await s.settle();
  assert.deepEqual([...s.spared].sort(), ["v.4", "v1", "v2"]);
  s.stop();
});
const common = ({ title, updated }) => ({
  ...{ rev: 0, title, updated, editedOn: "", comments: [], sends: ["x"] },
});

test("where other devices' changes are taken in, it asks for them every minute while it is seen, and tells each time that it did", async () => {
  const taking = {
    quiet: async () => true,
    hasBatch: async () => false,
    write: async () => "busy",
    nameOf: () => ({ name: "" }),
    isKept: () => true,
    blank: () => null,
    version: "1",
  };
  const s = await open([file("a", "It was night.")], { taking });
  assert.equal(s.is(), "done");
  const told = [];
  const stop = s.driver.onSending(() => told.push(s.is()));
  // The first time the list tells of what went from here.
  await s.pass(MINUTE + SECOND);
  const { length } = s.d.asked;
  await s.pass(5 * MINUTE + SECOND);
  assert.equal(s.d.asked.length - length, 5);
  // Each time, as the writer is told when that was.
  const done = told.splice(0);
  assert.ok(done.length >= 5 && done.every((is) => is === "done"));
  // A real problem is told, and that it is over.
  s.d.net = unanswered;
  await s.pass(MINUTE);
  assert.deepEqual(told, ["no-answer"]);
  s.d.net = (_asked, go) => go();
  await s.pass(MINUTE);
  assert.deepEqual(told, ["no-answer", "done"]);
  s.d.asked.length = 0;
  await s.pass(5 * MINUTE);
  assert.equal(s.d.asked.length, 5);
  s.d.asked.length = length + 5;
  s.see(false);
  await s.pass(5 * MINUTE + SECOND);
  assert.equal(s.d.asked.length - length, 5);
  s.see(true);
  await s.pass(SECOND);
  assert.equal(s.d.asked.length - length, 6);
  stop();
  s.stop();
});

test("can't it be looked up what stays whole, or not soon, all does, and nothing waits longer", async () => {
  const s = await open([file("a", "It was night.")]);
  const known = async () => {
    await s.look();
    return Array.isArray(s.spared);
  };
  assert.equal(await known(), true);
  const db = s.d.syncDb();
  const { closed } = db;
  // Its database never answers.
  db.closed = () => true;
  let isOver = false;
  void s.look().then(() => (isOver = true));
  await s.pass(2 * SECOND);
  assert.equal(isOver, false);
  await s.pass(2 * SECOND);
  assert.equal(isOver, true);
  assert.equal(s.spared, "all");
  db.closed = closed;
  assert.equal(await known(), true);
  // And that it was in time counts later, too.
  await s.pass(10 * SECOND);
  assert.ok(Array.isArray(s.spared));
  s.stop();
  assert.equal(s.look, null);
});

test("before another tab's writing is taken over, it is looked up what stays whole", async () => {
  const s = await open([file("a", "It was night.")]);
  const { by, d } = s;
  const notes = await d.openNotes(by.set);
  const key = JSON.stringify(["a", "cleared"]);
  const cleared = new Map([[key, new Date(s.w.now).toISOString()]]);
  await d.saveNotes(notes, {
    ...notes,
    progress: { ...notes.progress, cleared },
  });
  await s.look();
  assert.ok(s.spared.includes("cleared"));
  s.stop();
});

/** What the screens are told while `s` is open. */
async function telling(s) {
  const at = { news: null, told: 0 };
  const saved = new Set();
  const { answers, stop } = s.driver.keepTelling(
    {
      stored: () => s.writing,
      onSaved: (tell) => (saved.add(tell), () => saved.delete(tell)),
      now: () => s.w.now,
      newCopyId: () => "copy",
    },
    (news) => {
      // How the rounds go has a test of its own.
      const { round, left, ...rest } = news ?? {};
      Object.assign(at, { round, left });
      at.news = news && rest;
      at.told++;
    },
  );
  await s.pass(0);
  return Object.assign(at, {
    answers,
    stop,
    save: () => saved.forEach((tell) => tell()),
  });
}
const nothingTaken = {
  quiet: async () => true,
  isUnsaved: () => false,
  hasBatch: async () => false,
  copies: { newId: () => "copy", drop: async () => {}, count: async () => {} },
};

test("the question before joining is told, put off, told again after a reload, and answered", async () => {
  // Another device has sent one file, and this one has never synced.
  const s = await open([file("a", "It was night."), file("b", "Mine.")]);
  s.stop();
  await s.d.forgetSync();
  await s.d.switchSending(s.by.set, s.by.account, true);
  const go = () =>
    open([file("a", "It was night."), file("c", "Here.")], {
      on: false,
      keep: true,
      taking: nothingTaken,
    });
  let x = await go();
  let t = await telling(x);
  // It was asked before anybody listened: the next round says so.
  t.answers.tryAgain();
  await x.pass(0);
  const question = { is: "join", here: 2, there: 2, same: 1 };
  assert.deepEqual(t.news, { standing: { ...question, later: false } });
  // The same news are told once.
  const { news, told } = t;
  t.save();
  assert.equal(await t.answers.deletions("delete"), false);
  assert.equal(t.told, told);
  assert.equal(t.news, news);
  assert.equal(await t.answers.later(), true);
  await x.pass(0);
  assert.deepEqual(t.news, { standing: { ...question, later: true } });
  x.stop();
  t.stop();

  // Without an answer of the server it is known from before.
  x = await go();
  x.d.net = unanswered;
  t = await telling(x);
  assert.deepEqual(t.news, { standing: { ...question, later: true } });
  assert.equal(await t.answers.join(), true);
  assert.deepEqual(t.news, { standing: { is: "joining" } });
  assert.equal(await t.answers.join(), false);
  assert.equal(await t.answers.later(), false);
  assert.equal(await t.answers.closeJoined(), false);

  // A restore meanwhile.
  await x.d.forgetSync();
  await x.pass(0);
  assert.deepEqual(t.news, { standing: { is: "off", restored: "new" } });
  assert.equal(await t.answers.leaveOff(), true);
  assert.deepEqual(t.news, { standing: { is: "off", restored: "told" } });
  x.d.net = (_asked, go) => go();
  assert.equal(await t.answers.switchOn(), true);
  await x.pass(0);
  assert.deepEqual(t.news, { standing: { ...question, later: false } });
  assert.equal(await t.answers.switchOff(), true);
  assert.deepEqual(t.news, { standing: { is: "off" } });
  x.stop();
  t.stop();
});

test("what stopped it is told, and a round the writer asks for comes at once", async () => {
  const taking = { ...nothingTaken, hasBatch: async () => "old-storage" };
  const s = await open([file("a", "It was night.")], { taking });
  assert.equal(s.is(), "old-storage");
  const t = await telling(s);
  s.d.asked.length = 0;
  s.write("a", "It was day.");
  await s.pass(60 * MINUTE);
  assert.deepEqual(s.d.asked, []);
  let rounds = 0;
  const forget = s.driver.onSending(() => rounds++);
  t.answers.tryAgain();
  await s.pass(0);
  assert.ok(rounds);
  assert.deepEqual(t.news, { standing: { is: "stopped", why: "old-storage" } });
  // Off and on, that is no longer said, also while the server doesn't answer.
  taking.hasBatch = async () => false;
  s.d.net = unanswered;
  await t.answers.switchOff();
  await t.answers.switchOn();
  await s.pass(0);
  assert.equal(s.is(), "no-answer");
  assert.deepEqual(t.news, { standing: { is: "on" } });
  forget();
  s.stop();
  t.stop();
  rounds = 0;
  t.answers.tryAgain();
  await s.pass(0);
  assert.equal(rounds, 0);
});

test("without room for what comes in, a round the writer asks for tries it at once", async () => {
  const before = await open([file("a", "It was night.")]);
  before.stop();
  await before.d.forgetSync();
  await before.d.switchSending(before.by.set, before.by.account, true);
  let has = false;
  const taking = {
    ...nothingTaken,
    hasBatch: async () => has,
    nameOf: () => ({ name: "" }),
    isKept: () => true,
    blank: () => file("blank", ""),
    version: "1",
    async write(_before, after) {
      s.writing = after;
      has = true;
      return "stored";
    },
  };
  quota = 1;
  let s, t;
  try {
    s = await open([], { on: false, keep: true, taking });
    t = await telling(s);
    t.answers.tryAgain();
    await s.pass(0);
    const stopped = { standing: { is: "stopped", why: "no-room" } };
    assert.deepEqual(t.news, stopped);
    quota = 1e12;
    s.save();
    await s.pass(2 * MINUTE);
    assert.deepEqual(t.news, stopped);
    t.answers.tryAgain();
    await s.pass(0);
    assert.equal(s.writing.docs.length, 1);
    assert.deepEqual(t.news, { standing: { is: "on" } });
  } finally {
    quota = 1e12;
    s?.stop();
    t?.stop();
  }
});

test("what was put off goes once the question is over by itself", async () => {
  const before = await open([file("a", "It was night.")]);
  before.stop();
  await before.d.forgetSync();
  const { set, account } = before.by;
  await before.d.switchSending(set, account, true);
  const more = { on: false, keep: true, taking: nothingTaken };
  const s = await open([file("b", "Mine.")], more);
  const t = await telling(s);
  t.answers.tryAgain();
  await s.pass(0);
  assert.equal(await t.answers.later(), true);
  assert.equal(t.news.standing.later, true);
  // The account is empty by now.
  await s.w.db.prepare("DELETE FROM item").run();
  t.answers.tryAgain();
  await s.pass(0);
  assert.deepEqual(t.news, { standing: { is: "on" } });
  assert.equal((await s.d.openNews(set, account)).later, undefined);
  // Signed out, there is no news, and the store isn't opened for it.
  const signedIn = await s.d.readStore();
  await s.d.change((kept) => ({ ...kept, session: null }));
  await s.pass(0);
  assert.equal(t.news, null);
  await s.d.change(() => signedIn);
  s.stop();
  t.stop();
});

test("sync goes on by itself once the server says that the keys are ready, and not where it was switched off", async () => {
  const before = await open([file("a", "It was night.")]);
  before.stop();
  const { d } = before;
  const { set, account } = before.by;
  await d.forgetNotes(account, new Map());
  const more = { on: false, keep: true, taking: nothingTaken };
  // Not while nobody says so, however the keys look from here.
  let s = await open([file("a", "It was night.")], more);
  s.d.net = unanswered;
  let t = await telling(s);
  await s.pass(MINUTE);
  assert.equal(t.news, null);
  assert.equal(await d.openAbout(set), "nothing");
  // Whoever watches the keys asks again.
  s.d.net = (_asked, go) => go();
  await (await d.watch()).checkNow();
  await s.pass(0);
  assert.equal((await d.openAbout(set)).on, true);
  assert.equal(s.is(), "join");
  assert.equal(t.news.standing.is, "join");
  await t.answers.switchOff();
  s.stop();
  t.stop();

  // Signed out and in again, with new keys.
  const signedIn = await d.readStore();
  await d.change((kept) => ({ ...kept, session: null }));
  await d.forgetSync();
  await d.change(() => signedIn);
  s = await open([file("a", "It was night.")], more);
  t = await telling(s);
  await s.pass(MINUTE);
  assert.deepEqual(t.news, { standing: { is: "off" } });
  assert.equal(await d.openAbout(set), "nothing");
  assert.equal(await t.answers.switchOn(), true);
  await s.pass(0);
  assert.equal(t.news.standing.is, "join");

  // The account goes: no new notes in the moment before its keys do.
  s.d.net = async () => new Response("{}", { status: 401 });
  await d.forgetNotes(account, new Map());
  await s.pass(MINUTE);
  assert.equal(await d.openAbout(set), "nothing");
  s.stop();
  t.stop();
});

test("keys that don't fit, or wait for the server, start no sync", async () => {
  const before = await open([file("a", "It was night.")]);
  before.stop();
  const { d, w } = before;
  const { set, account } = before.by;
  const { checkNow } = await d.watch();
  const more = { on: false, keep: true, taking: nothingTaken };
  const startsNone = async (keys) => {
    await d.forgetNotes(account, new Map());
    const s = await open([file("a", "It was night.")], more);
    const t = await telling(s);
    await s.pass(MINUTE);
    assert.equal((await checkNow()).keys, keys);
    await s.pass(0);
    assert.equal(await d.openAbout(set), "nothing", keys);
    s.stop();
    t.stop();
  };
  const [{ recovery }] = await w.rows("account");
  const store = (recovery) =>
    w.db.prepare("UPDATE account SET recovery = ?").bind(recovery).run();
  // The recovery key of other keys.
  await store(`01000000ff${recovery.slice(10)}`);
  await startsNone("unsure");
  await store(recovery);

  // A newer recovery key that the server hasn't confirmed.
  const { fetchOf } = globalThis;
  const [[name, ask]] = Object.entries(fetchOf);
  fetchOf[name] = (path, init) =>
    init.method === "PUT" && path.endsWith("/keys")
      ? Promise.reject(new TypeError("Failed to fetch"))
      : ask(path, init);
  const made = await d.newRecoveryKey("new");
  assert.equal((await made.save()).keys, "waiting");
  await startsNone("waiting");
  fetchOf[name] = ask;
  assert.equal((await checkNow()).keys, "ready");
});

test("a new sign-in during a round: its end says whose it was", async () => {
  const s = await open([file("a", "It was night.")]);
  const { d, by } = s;
  const { session } = await d.readStore();
  const signIn = (device) =>
    d.change((kept) => ({ ...kept, session: { ...kept.session, device } }));
  const other = [...session.device].reverse().join("");
  const ends = [];
  const stop = s.driver.onSending(() => {
    const { is, by } = s.driver.sending();
    if (is.is !== "sending") ends.push(by);
  });
  d.net = async (_asked, go) => {
    d.net = (_asked, go) => go();
    await signIn(other);
    return go();
  };
  s.write("a", "It was day.");
  await s.pass(3 * MINUTE);
  assert.deepEqual(ends[0], { set: by.set, device: session.device });
  assert.deepEqual(ends.at(-1), { set: by.set, device: other });
  await signIn(session.device);
  stop();
  s.stop();
});

test("how the rounds go is told: how far, when all was there, and why not", async () => {
  const docs = ["a", "b", "c"].map((id) => file(id, `Text ${id}.`));
  const s = await open(docs, { taking: nothingTaken });
  const t = await telling(s);
  await s.pass(MINUTE);
  const { checked } = t.round;
  assert.equal(t.round.is, "done");
  await s.pass(MINUTE);
  assert.equal(t.round.checked, checked + MINUTE);
  assert.equal(t.left, undefined);

  // More files: while the last of them is on its way, how far it is.
  const held = [];
  s.d.net = async (asked, go) => {
    if (asked.startsWith("PUT") && held.push(asked) === 2)
      await new Promise((resolve) => (s.goOn = resolve));
    return go();
  };
  s.writing = {
    ...s.writing,
    docs: [...docs, file("d", "New."), file("e", "New too.")],
  };
  t.answers.tryAgain();
  const passing = s.pass(0);
  const waits = async (is) => {
    for (let i = 0; i < 500 && !is(); i++)
      await new Promise((resolve) => setTimeout(resolve, 2));
    assert.ok(is());
  };
  await waits(() => t.round.is === "sending");
  assert.deepEqual(t.round, { is: "sending", sent: 3, of: 5 });
  await waits(() => s.goOn);
  await waits(() => (s.beat(), t.round.sent === 4));
  s.goOn();
  await passing;
  assert.equal(t.round.is, "done");
  assert.equal(s.beat(), false);

  s.d.net = unanswered;
  await s.pass(MINUTE);
  assert.deepEqual(t.round, { is: "no-answer" });
  // Switched off, nothing is said of it, and then not what was before.
  await t.answers.switchOff();
  assert.equal(t.round, undefined);
  s.stop();
  t.stop();
});
