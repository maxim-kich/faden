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

test("a few sendings may come soon, then one each 30 seconds, and none before the server said", () => {
  const when = whenToSend();
  assert.equal(when.saved(5), 5);
  const send = (now) => {
    when.began(now);
    when.ended({ is: "done" }, now, true, true);
  };
  for (let i = 0; i < 5; i++) {
    assert.equal(when.saved(5), 5, i);
    send(5);
  }
  assert.equal(when.saved(20), 5 + 30 * SECOND);
  // Rounds that only ask count for nothing, nor does another tab's turn.
  when.began(20);
  when.ended({ is: "done" }, 20, true, false);
  when.ended({ is: "elsewhere" }, 20, true, true);
  assert.equal(when.saved(20), 5 + 30 * SECOND);
  // As Faden is left it may be more, and is made up for later.
  for (let i = 0; i < 9; i++) {
    assert.equal(when.leaving(30), 30);
    send(30);
  }
  assert.equal(when.saved(30), 30 + 30 * SECOND);
  assert.equal(when.saved(10 * MINUTE), 10 * MINUTE);
  const until = when.ended({ is: "wait", seconds: 3600 }, 30);
  assert.equal(until, 30 + 60 * MINUTE);
  for (const next of [
    when.saved(30),
    when.leaving(30),
    when.back(30, true),
    when.back(30, false),
    when.changed(30, false),
  ])
    assert.equal(next, until);
  // Switched off and on by the writer: once more.
  assert.equal(when.changed(30, true), 30);
});

test("it asks often while Faden is used, and less and less when nobody does anything", () => {
  const when = whenToSend();
  const every = (now) => (when.ended({ is: "done" }, now, true) - now) / SECOND;
  assert.equal(when.used(0), null);
  assert.equal(every(0), 10);
  assert.equal(every(2 * MINUTE), 10);
  assert.equal(every(3 * MINUTE), 30);
  when.began(10 * MINUTE);
  assert.equal(every(10 * MINUTE), 60);
  // A key: it was asked a while ago, so now.
  assert.equal(when.used(10 * MINUTE + 5), 10 * MINUTE + 10 * SECOND);
  assert.equal(when.used(10 * MINUTE + 6), null);
  assert.equal(every(11 * MINUTE), 10);
  // Not where a round has to wait for something else.
  when.ended({ is: "full", used: 1, limit: 1 }, 11 * MINUTE, true);
  assert.equal(when.used(30 * MINUTE), null);
  when.ended({ is: "off" }, 30 * MINUTE, true);
  assert.equal(when.used(60 * MINUTE), null);
});

test("online again, or in front again: no more waiting for a server that was away", () => {
  const when = whenToSend();
  when.began(0);
  for (let i = 0; i < 4; i++) when.ended({ is: "no-answer" }, 0);
  assert.equal(when.saved(10), 15 * MINUTE);
  assert.equal(when.leaving(10), 15 * MINUTE);
  assert.equal(when.back(10, false), 3 * SECOND);
  assert.equal(when.back(10, true), 10);
  assert.equal(when.back(MINUTE, false), MINUTE);
});

test("a clock that was put back holds up nothing", () => {
  const day = 24 * 60 * MINUTE;
  let when = whenToSend();
  when.began(day);
  when.used(day);
  for (let i = 0; i < 9; i++)
    assert.equal(
      when.ended({ is: "done" }, day, true, true),
      day + 10 * SECOND,
    );
  assert.equal(when.saved(1000), 1000 + 30 * SECOND);
  assert.equal(
    when.ended({ is: "done" }, 1000 + 3 * MINUTE, true),
    1000 + 3.5 * MINUTE,
  );
  for (const next of ["saved", "leaving", "back", "changed"]) {
    when = whenToSend();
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
    assert.equal(when.leaving(MINUTE), null, is);
    assert.equal(when.back(MINUTE, true), null, is);
    assert.equal(when.changed(10, true), 10, is);
    assert.equal(when.saved(MINUTE), MINUTE, is);
  }
});

test("each other end has a time after which it goes on", () => {
  const next = (end) => whenToSend().ended(end, 0);
  assert.equal(next({ is: "again" }), 0);
  assert.equal(next({ is: "full", used: 1, limit: 1 }), 10 * MINUTE);
  for (const is of ["elsewhere", "changed"])
    assert.equal(next({ is }), MINUTE, is);
  // Over in a moment, or not.
  for (const is of ["behind", "busy"]) {
    const when = whenToSend();
    const after = () => when.ended({ is }, 0) / SECOND;
    assert.deepEqual([after(), after(), after()], [10, 60, 60], is);
    when.ended({ is: "done" }, 0);
    assert.equal(after(), 10, is);
  }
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

const takes = {
  quiet: async () => true,
  isUnsaved: () => false,
  hasBatch: async () => false,
  write: async () => "busy",
  nameOf: () => ({ name: "" }),
  isKept: () => true,
  blank: () => null,
  version: "1",
};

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

/** Most rounds aren't told of, so the driver says here whether one goes on. */
globalThis.isRound = false;
const says = [
  ["true", "isBack = false;"],
  ["false", "if (over) return;"],
].map(([is, after]) => ({
  path: "platform/sync/driver.ts",
  from: `    running = ${is};\n    ${after}`,
  to: `    running = globalThis.isRound = ${is};\n    ${after}`,
}));

/** One device for all of these: each takes a second and much memory. */
let shared;
async function make() {
  const w = await site();
  const d = await device(w, says);
  await w.invite(ADA);
  await d.askForCode(ADA, w.now);
  await d.enterCode(codeIn((await w.sent()).at(-1).text), w.now);
  assert.equal((await (await d.newRecoveryKey()).save()).keys, "ready");
  const { connection: by } = await d.connection();
  by.end();
  return { w, d, by, driver: await d.rounds() };
}
const { request: ownLock } = navigator.locks;
/** Stops the last one that was opened: a test that fails may not have. */
let stopLast = () => {};
/** Faden is open, with a clock that `pass` moves. */
async function open(
  docs,
  { on = true, notes = new Map(), keep = false, seen = true, ...more } = {},
) {
  const { w, d, by, driver } = await (shared ??= make());
  stopLast();
  navigator.locks.request = ownLock;
  await d.openAbout(by.set);
  if (!keep) d.syncDb().stored = notes;
  if (on) await d.switchSending(by.set, by.account, true);
  if (!keep) await w.db.prepare("DELETE FROM item").run();
  const none = "used = 0, rows_until = 0, bytes_until = 0";
  await w.db.prepare(`UPDATE account SET ${none}`).run();
  d.net = (_asked, go) => go();
  d.asked.length = 0;
  document.visibilityState = seen ? "visible" : "hidden";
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
    /** An answer is held back, and the round isn't waited for. */
    isHeld: false,
    writing: { version: 1, docs, folders: [], settings: {}, sources: [] },
    write(id, markdown) {
      const updated = new Date(w.now).toISOString();
      const docs = s.writing.docs.map((x) =>
        x.id === id ? { ...x, markdown, updated } : x,
      );
      s.writing = { ...s.writing, docs };
      saved.forEach((tell) => tell());
    },
    /** Lets what is under way end, however long it takes: then there is the
     *  next timer, or nothing at all. */
    async settle() {
      const from = performance.now();
      for (let quiet = 0; quiet < 10;) {
        await new Promise((done) => setTimeout(done, 2));
        const isSending = driver.sending()?.is.is === "sending";
        const isOn = globalThis.isRound || d.waiting.size > 0;
        const isBusy = isSending || (isOn && !s.isHeld);
        quiet = isBusy ? 0 : quiet + 1;
        assert.ok(performance.now() - from < MINUTE, "a round never ends");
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
  const stop = driver.keepSending(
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
  s.stop = stopLast = () => {
    stopLast = () => {};
    stop();
    // One that is stopped doesn't say that it ended.
    globalThis.isRound = false;
    d.waiting.clear();
  };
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
  await s.pass(SECOND);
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

const count = (all, what) => all.filter((one) => one === what).length;
/** What was asked of the server since the last time. */
const asked = (s) => s.d.asked.splice(0).map((one) => one.split(" ")[0]);

test("who writes on without a pause sends about every 30 seconds", async () => {
  const s = await open([file("a", "It was night.")]);
  await s.pass(10 * MINUTE);
  asked(s);
  for (let i = 0; i < 300; i++) {
    s.write("a", `It was day ${i}.`);
    await s.pass(2 * SECOND);
  }
  const { length } = asked(s);
  assert.ok(length >= 18 && length <= 20, `${length} in ten minutes`);
  // With a pause after each sentence it is no more, but for the first few.
  await s.pass(10 * MINUTE);
  asked(s);
  for (let i = 0; i < 150; i++) {
    s.write("a", `It was night ${i}.`);
    await s.pass(4 * SECOND);
  }
  const more = asked(s).length;
  assert.ok(more >= 18 && more <= 26, `${more} in ten minutes`);
  s.stop();
});

/** Sends as often as it may soon after each other. Gives when it began. */
async function sendSoon(s) {
  const from = s.w.now + 3 * SECOND;
  for (let i = 0; i < 5; i++) {
    s.write("a", `Soon ${i}.`);
    await s.pass(3 * SECOND);
  }
  assert.equal(count(asked(s), "PUT"), 5);
  return from;
}

test("what has to wait for its time goes then, and not only with the next asking", async () => {
  const s = await open([file("a", "It was night.")], { taking: takes });
  await s.pass(10 * MINUTE);
  for (const late of [1, 4, 7]) {
    asked(s);
    window.dispatchEvent(new Event("keydown"));
    await s.pass(late * SECOND);
    asked(s);
    const from = await sendSoon(s);
    s.write("a", `And then, ${late}.`);
    await s.pass(from + 30 * SECOND - s.w.now - 1);
    assert.equal(count(asked(s), "PUT"), 0);
    await s.pass(2);
    assert.equal(count(asked(s), "PUT"), 1, `${late} seconds`);
    await s.pass(10 * MINUTE);
  }
  s.stop();
});

test("asking often sends nothing before its time, and doesn't put it off", async () => {
  const s = await open([file("a", "It was night.")], { taking: takes });
  await s.pass(MINUTE);
  asked(s);
  for (let i = 0; i < 300; i++) {
    s.write("a", `It was day ${i}.`);
    await s.pass(2 * SECOND);
  }
  const all = asked(s);
  const puts = count(all, "PUT");
  assert.ok(puts >= 18 && puts <= 20, `${puts} sendings in ten minutes`);
  // With a pause after each sentence: the first few soon, then the same.
  await s.pass(10 * MINUTE);
  asked(s);
  for (let i = 0; i < 150; i++) {
    s.write("a", `It was night ${i}.`);
    await s.pass(4 * SECOND);
  }
  const more = count(asked(s), "PUT");
  assert.ok(more >= 18 && more <= 26, `${more} sendings in ten minutes`);
  await s.pass(30 * SECOND);
  assert.ok(count(asked(s), "PUT") <= 1);
  const { progress } = await s.d.openNotes(s.by.set);
  assert.equal(progress.files.get("a").markdown, "It was night 149.");
  s.stop();
});

test("as Faden goes to the background, what isn't sent goes at once, also what is only just being saved", async () => {
  const s = await open([file("a", "It was night.")]);
  await s.pass(MINUTE);
  asked(s);
  s.write("a", "It was day.");
  s.see(false);
  await s.settle();
  assert.deepEqual(asked(s), ["PUT"]);
  // The page's own last save ends a moment later.
  s.write("a", "It was day, and then.");
  await s.settle();
  assert.deepEqual(asked(s), ["PUT"]);
  // Nothing more by itself, and nothing is asked for.
  await s.pass(60 * MINUTE);
  assert.deepEqual(asked(s), []);
  // Somebody else saves in this tab, out of sight: that goes, too.
  s.write("a", "It was evening.");
  await s.pass(3 * SECOND);
  assert.deepEqual(asked(s), ["PUT"]);
  s.see(true);
  await s.pass(0);
  assert.deepEqual(asked(s), []);
  // Closed without being hidden first.
  s.write("a", "It was morning.");
  window.dispatchEvent(new Event("pagehide"));
  await s.settle();
  assert.deepEqual(asked(s), ["PUT"]);
  s.stop();
});

test("left during a round: what was written since goes right after it", async () => {
  const s = await open([file("a", "It was night.")]);
  await s.pass(MINUTE);
  // Also if it is not its time yet.
  asked(s);
  await sendSoon(s);
  await s.pass(20 * SECOND);
  let go;
  s.d.net = (_asked, ask) => new Promise((done) => (go = () => done(ask())));
  s.write("a", "It was day.");
  const passing = s.pass(3 * SECOND);
  while (!go) await new Promise((done) => setTimeout(done, 2));
  asked(s);
  s.write("a", "It was day, and then.");
  s.see(false);
  s.d.net = (_asked, ask) => ask();
  go();
  await passing;
  assert.equal(s.is(), "done");
  assert.deepEqual(asked(s), ["PUT"]);
  s.stop();
});

test("a server that is away, or said to wait, isn't asked each time that Faden is left", async () => {
  const s = await open([file("a", "It was night.")]);
  s.d.net = unanswered;
  s.write("a", "It was day.");
  s.see(false);
  await s.settle();
  const { length } = asked(s);
  assert.ok(length);
  for (let i = 0; i < 5; i++) {
    s.write("a", `It was day ${i}.`);
    await s.settle();
  }
  assert.deepEqual(asked(s), []);
  // Out of sight it is tried again once or so, and not for hours.
  await s.pass(5 * 60 * MINUTE);
  assert.ok(asked(s).length <= 4);
  s.d.net = (_asked, go) => go();
  s.see(true);
  await s.pass(0);
  assert.equal(s.is(), "done");
  s.stop();
});

test("opened out of sight it sends nothing until it is seen", async () => {
  const s = await open([file("a", "It was night.")], { seen: false });
  s.write("a", "It was day.");
  window.dispatchEvent(new Event("pagehide"));
  await s.pass(60 * MINUTE);
  assert.deepEqual(asked(s), []);
  s.see(true);
  await s.pass(0);
  assert.equal(s.is(), "done");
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

test("where other devices' changes are taken in, it asks for them while it is seen, less and less when nobody does anything", async () => {
  const s = await open([file("a", "It was night.")], { taking: takes });
  assert.equal(s.is(), "done");
  const told = [];
  const stop = s.driver.onSending(() => told.push(s.is()));
  // What comes in is saved like what is written here: looking whether any of it
  // has to go doesn't hold up the writer's next words.
  for (let i = 0; i < 9; i++) {
    s.save();
    s.writing = { ...s.writing };
    await s.pass(4 * SECOND);
  }
  s.write("a", "It was day.");
  asked(s);
  await s.pass(3 * SECOND);
  assert.ok(asked(s).includes("PUT"));
  await s.pass(MINUTE);
  asked(s);
  window.dispatchEvent(new Event("keydown"));
  await s.pass(MINUTE);
  assert.deepEqual(asked(s), Array(6).fill("GET"));
  await s.pass(3 * MINUTE);
  asked(s);
  await s.pass(3 * MINUTE);
  assert.equal(asked(s).length, 6);
  await s.pass(10 * MINUTE);
  asked(s);
  told.length = 0;
  await s.pass(5 * MINUTE);
  assert.equal(asked(s).length, 5);
  // Each time, as the writer is told when that was.
  assert.deepEqual(told, Array(5).fill("done"));
  // A key: at once, and often again.
  await s.pass(30 * SECOND);
  asked(s);
  window.dispatchEvent(new Event("keydown"));
  await s.pass(0);
  assert.equal(asked(s).length, 1);
  await s.pass(MINUTE);
  assert.equal(asked(s).length, 6);
  // A real problem is told, and that it is over.
  told.length = 0;
  s.d.net = unanswered;
  await s.pass(MINUTE);
  assert.deepEqual(told, ["no-answer"]);
  s.d.net = (_asked, go) => go();
  await s.pass(MINUTE);
  assert.deepEqual(told.slice(0, 2), ["no-answer", "done"]);
  // Out of sight nothing, and in front again at once.
  s.see(false);
  asked(s);
  await s.pass(5 * MINUTE);
  assert.equal(asked(s).length, 0);
  s.see(true);
  await s.pass(0);
  assert.equal(asked(s).length, 1);
  // The window comes to the front, without having been out of sight.
  await s.pass(5 * SECOND);
  asked(s);
  window.dispatchEvent(new Event("focus"));
  window.dispatchEvent(new Event("focus"));
  await s.pass(SECOND);
  assert.equal(asked(s).length, 1);
  stop();
  s.stop();
});

test("where nothing is new, asking reads no notes, stores nothing and tells nobody more than once a minute", async () => {
  // What was sent from here comes back on the list, and waits for no pause.
  let pauses = 0;
  const s = await open([file("a", "It was night.")], {
    taking: { ...takes, quiet: async () => (pauses++, true) },
  });
  await s.pass(MINUTE);
  const { bound } = IDBKeyRange;
  let read = 0;
  IDBKeyRange.bound = (...range) => (read++, bound.apply(IDBKeyRange, range));
  const notes = () => JSON.stringify([...s.d.syncDb().stored]);
  const before = notes();
  const told = [];
  const stop = s.driver.onSending(() => told.push(s.is()));
  asked(s);
  try {
    await s.pass(2 * MINUTE);
    assert.equal(asked(s).length, 12);
    assert.deepEqual([read, notes() === before], [0, true]);
    assert.deepEqual(told, ["done", "done"]);
    // What is written in between is sent without a word, if that is quick.
    told.length = 0;
    s.write("a", "It was day.");
    await s.pass(5 * SECOND);
    assert.deepEqual(told, ["done"]);
    assert.ok(asked(s).includes("PUT"));
    await s.pass(MINUTE);
    assert.equal(pauses, 0);
    // Another tab stored notes: they are read again.
    await s.pass(MINUTE);
    const from = await s.d.openNotes(s.by.set);
    await s.d.saveNotes(from, from);
    read = 0;
    await s.pass(30 * SECOND);
    assert.ok(read);
    // The list has something: that is looked at, and noted.
    await s.pass(MINUTE);
    const were = notes();
    await s.w.db.prepare("UPDATE account SET seq = seq + 1").run();
    await s.w.db
      .prepare(
        "UPDATE item SET seq = (SELECT seq FROM account) WHERE seq = (SELECT max(seq) FROM item)",
      )
      .run();
    await s.pass(30 * SECOND);
    assert.notEqual(notes(), were);
    assert.equal(s.is(), "done");
  } finally {
    IDBKeyRange.bound = bound;
  }
  stop();
  s.stop();
});

test("the server was put back, or the writer answers, between two asks: a round finds out", async () => {
  const s = await open([file("a", "It was night.")], { taking: takes });
  await s.pass(MINUTE);
  s.d.net = async (_asked, go) => {
    const said = await go();
    return new Response(JSON.stringify({ error: "restored", restored: 1 }), {
      status: 409,
      headers: said.headers,
    });
  };
  await s.pass(10 * SECOND);
  assert.notEqual(s.is(), "done");
  assert.notEqual(s.is(), "no-answer");
  s.d.net = (_asked, go) => go();
  await s.d.switchSending(s.by.set, s.by.account, false);
  await s.pass(0);
  assert.equal(s.is(), "off");
  s.stop();
});

test("cut off as Faden is put away, wherever that is, the next opening sends the rest and finds no other device", async () => {
  // What had gone out by then: it never left, or it arrived unnoticed.
  const never = new Promise(() => {});
  const cuts = { before: async () => {}, after: (go) => go() };
  for (const [name, cut] of Object.entries(cuts)) {
    let s = await open([file("a", "It was night.")], { taking: takes });
    await s.pass(MINUTE);
    for (let i = 0; i < 3; i++) {
      let isCut = false;
      s.d.net = async (asked, go) => {
        if (!asked.startsWith("PUT")) return go();
        await cut(go);
        isCut = true;
        return never;
      };
      s.write("a", `It was day ${i}.`);
      s.see(false);
      while (!isCut) await new Promise((done) => setTimeout(done, 2));
      const { writing } = s;
      s.stop();
      s = await open(writing.docs, { keep: true, on: false, taking: takes });
      await s.pass(MINUTE);
      assert.equal(s.is(), "done", name);
      assert.deepEqual(s.writing.docs, writing.docs);
      assert.equal(await s.files(), 2, "the file and the list");
    }
    const [{ version }] = (await s.w.rows("item")).sort(
      (a, b) => b.version - a.version,
    );
    assert.ok(version >= 4, `${name}: version ${version}`);
    s.stop();
  }
});

for (const [what, fails] of Object.entries({ PUT: "a sending", "": "all" }))
  test(`put away, and ${fails} fails by that: sent at once in front again`, async () => {
    const s = await open([file("a", "It was night.")], { taking: takes });
    await s.pass(MINUTE);
    const told = [];
    const stop = s.driver.onSending(() => told.push(s.is()));
    let fail;
    s.d.net = (asked, go) =>
      asked.startsWith(what) && !fail
        ? new Promise((_, reject) => (fail = reject))
        : go();
    s.write("a", "It was day.");
    s.see(false);
    while (!fail) await new Promise((done) => setTimeout(done, 2));
    s.see(true);
    asked(s);
    fail(new TypeError("Failed to fetch"));
    await s.pass(0);
    assert.equal(s.is(), "done");
    assert.ok(asked(s).includes("PUT"));
    assert.ok(!told.includes("no-answer") && !told.includes("not-available"));
    stop();
    s.stop();
  });

test("online or in front again during a round that then fails: no long wait after it", async () => {
  const comes = {
    online: () => window.dispatchEvent(new Event("online")),
    front: () => window.dispatchEvent(new Event("focus")),
  };
  for (const [name, come] of Object.entries(comes)) {
    const s = await open([file("a", "It was night.")], { taking: takes });
    await s.pass(MINUTE);
    // Away for so long that the next wait is 15 minutes.
    s.d.net = unanswered;
    await s.pass(9 * MINUTE);
    let fail;
    s.d.net = () => {
      s.isHeld = true;
      return new Promise((_, reject) => (fail = reject));
    };
    s.write("a", "It was day.");
    for (let i = 0; i < 20 * 60 && !fail; i++) await s.pass(SECOND);
    assert.ok(fail);
    come();
    // Once at once, and if that fails too, as ever.
    s.d.net = unanswered;
    s.isHeld = false;
    fail(new TypeError("Failed to fetch"));
    asked(s);
    await s.pass(MINUTE);
    const { length } = asked(s);
    assert.ok(length >= 1 && length <= 3, `${name}: ${length}`);
    come();
    s.d.net = (_asked, go) => go();
    await s.pass(3 * SECOND);
    assert.equal(s.is(), "done", name);
    s.stop();
  }
});

test("online or in front again, what was just written goes without waiting for its time", async () => {
  const s = await open([file("a", "It was night.")], { taking: takes });
  await s.pass(10 * MINUTE);
  await s.pass(5 * SECOND);
  for (const name of ["online", "focus"]) {
    asked(s);
    await sendSoon(s);
    await s.pass(4 * SECOND);
    asked(s);
    s.write("a", `As ${name} comes.`);
    window.dispatchEvent(new Event(name));
    await s.pass(0);
    assert.equal(count(asked(s), "PUT"), 1, name);
    await s.pass(10 * MINUTE);
  }
  s.stop();
});

test("though nothing is new, everything is looked through every 5 minutes", async () => {
  let looks = 0;
  const s = await open([file("a", "It was night.")], {
    taking: takes,
    trash: async () => (looks++, []),
  });
  await s.pass(10 * MINUTE);
  looks = 0;
  await s.pass(4 * 5 * MINUTE + 30 * SECOND);
  // A look reads Trash more than once.
  const each = looks / 4;
  assert.ok(each >= 1 && each <= 4, `${looks} times in 20 minutes`);
  looks = 0;
  await s.pass(5 * MINUTE);
  assert.ok(looks);
  s.stop();
});

/** Another device has sent a file, and here is nothing yet. */
async function withNews(taking) {
  const before = await open([file("a", "It was night.")]);
  before.stop();
  await before.d.forgetSync();
  await before.d.switchSending(before.by.set, before.by.account, true);
  return open([], {
    on: false,
    keep: true,
    taking: { ...nothingTaken, ...takes, ...taking },
  });
}

test("out of sight what comes in waits for no pause, but never goes over what isn't saved", async () => {
  let asks = 0;
  let isUnsaved = true;
  const s = await withNews({
    quiet: async () => (asks++, false),
    isUnsaved: () => isUnsaved,
  });
  assert.equal(s.is(), "busy");
  asks = 0;
  s.see(false);
  await s.settle();
  assert.ok(asks, "unsaved");
  s.see(true);
  await s.pass(MINUTE);
  asks = 0;
  isUnsaved = false;
  s.see(false);
  await s.settle();
  assert.equal(asks, 0);
  s.stop();
});

test("somebody writes on, and what came in has to wait: nobody is told that all is there", async () => {
  const s = await withNews({ quiet: async () => false });
  assert.equal(s.is(), "busy");
  const told = [];
  const stop = s.driver.onSending(() => told.push(s.is()));
  for (let i = 0; i < 14; i++) {
    s.writing = { ...s.writing };
    s.save();
    await s.pass(2 * SECOND);
  }
  assert.ok(asked(s).length);
  assert.ok(told.length && !told.includes("done"), told.join());
  stop();
  s.stop();
});

test("another tab is at it: this one goes on as soon as that one has ended", async () => {
  const s = await open([file("a", "It was night.")], { taking: takes });
  await s.pass(MINUTE);
  const { request } = navigator.locks;
  let free;
  navigator.locks.request = async (_name, how, run) => {
    if (how.ifAvailable) return run(free === undefined ? null : {});
    await new Promise((done) => (free ??= done));
    return run({});
  };
  const told = [];
  const stop = s.driver.onSending(() => told.push(s.is()));
  try {
    asked(s);
    s.write("a", "It was day.");
    await s.pass(5 * SECOND);
    assert.deepEqual(told, ["elsewhere"]);
    assert.ok(!asked(s).includes("PUT"));
    free();
    await s.pass(0);
    assert.ok(asked(s).includes("PUT"));
    assert.equal(s.is(), "done");
    // Never its turn: told after a minute, and it doesn't hammer at it.
    told.length = 0;
    navigator.locks.request = async (_name, how, run) =>
      run(how.ifAvailable ? null : {});
    let tries = 0;
    const { locks } = navigator;
    const ask = locks.request;
    locks.request = (...all) => (tries++, ask(...all));
    s.write("a", "It was evening.");
    await s.pass(50 * SECOND);
    assert.deepEqual(told, ["elsewhere"]);
    assert.ok(tries < 50, `${tries} in 50 seconds`);
    await s.pass(20 * SECOND);
    assert.deepEqual(told.slice(0, 2), ["elsewhere", "elsewhere"]);
  } finally {
    navigator.locks.request = request;
  }
  stop();
  s.stop();
});

test("out of sight it doesn't wait for another tab, and in front again it does", async () => {
  const s = await open([file("a", "It was night.")], { taking: takes });
  await s.pass(MINUTE);
  const { request } = navigator.locks;
  let waiting = 0;
  navigator.locks.request = async (_name, { ifAvailable, signal }, run) => {
    if (ifAvailable) return run(null);
    waiting++;
    return new Promise((_, reject) =>
      signal.addEventListener("abort", () => {
        waiting--;
        reject(signal.reason);
      }),
    );
  };
  try {
    s.write("a", "It was day.");
    await s.pass(5 * SECOND);
    assert.equal(waiting, 1);
    s.see(false);
    await s.settle();
    await s.pass(5 * MINUTE);
    assert.equal(waiting, 0);
    s.see(true);
    await s.pass(3 * SECOND);
    assert.equal(waiting, 1);
    s.stop();
    assert.equal(waiting, 0);
  } finally {
    navigator.locks.request = request;
  }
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
  let has = "old-storage";
  const taking = { ...nothingTaken, hasBatch: async () => has };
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
  has = false;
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
