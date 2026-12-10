// Closing the desktop app's window (src/platform/closing.ts), with a fake
// desktop bridge and a real session whose saves, timer and backup the tests
// hold and release.
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

/** The bridge of the test running: the module reads `window.fadenDesktop`
 *  once, as it loads. */
let bridge;
globalThis.window = {
  fadenDesktop: {
    onBeforeClose: (callback) => bridge.onBeforeClose(callback),
    askToClose: (unsaved, files) => bridge.askToClose(unsaved, files),
    confirmClose: () => bridge.confirmClose(),
    stayOpen: () => bridge.stayOpen(),
  },
};
const { watchClose, leavingLoses } = await loadTs("platform/closing.ts");
const { createSession } = await loadTs("core/session.ts");

const held = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
/** Lets every promise that can settle do so. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};

/**
 * A session with "One." saved, watched for closing. `calls` records, in
 * order, what the page asks of the window and each backup; saves, the
 * 10-second timers, the question and the backup wait until released.
 */
async function setUp({ backup = true } = {}) {
  const calls = [];
  const saves = [];
  const timers = [];
  const questions = [];
  const backups = [];
  let close;
  bridge = {
    onBeforeClose(callback) {
      close = callback;
      return () => (close = undefined);
    },
    askToClose(unsaved, files) {
      calls.push(`ask ${unsaved} ${files.length}`);
      const answer = held();
      questions.push(answer);
      return answer.promise;
    },
    confirmClose: async () => calls.push("close"),
    stayOpen: async () => calls.push("stay"),
  };
  const session = createSession({
    track: (_before, after) => after,
    save(w) {
      const save = held();
      saves.push({ text: w.text, ...save });
      return save.promise;
    },
    slow() {
      const timer = held();
      timers.push(timer);
      return timer.promise;
    },
  });
  session.set({ text: "One." });
  const first = session.save();
  await settle();
  saves.shift().resolve();
  await first;
  const stop = watchClose(
    session,
    backup
      ? Promise.resolve({
          now() {
            calls.push(`backup ${session.get().text}`);
            const done = held();
            backups.push(done);
            return done.promise;
          },
        })
      : null,
  );
  /** Types: a new workspace, and its save. */
  const type = (text) => {
    session.set({ text });
    session.save();
  };
  return {
    session,
    calls,
    saves,
    timers,
    questions,
    backups,
    type,
    stop,
    close: () => close(),
  };
}

test("with everything saved, closing backs up, finishes again and closes", async () => {
  const t = await setUp();
  t.close();
  await settle();
  assert.deepEqual(t.calls, ["backup One."]);
  assert.equal(t.timers.length, 1);
  t.backups.shift().resolve();
  await settle();
  // Finishing again, with a timer of its own.
  assert.equal(t.timers.length, 2);
  assert.deepEqual(t.calls, ["backup One.", "close"]);
  assert.equal(leavingLoses(t.session), false);
});

test("without automatic backups, closing finishes twice and closes", async () => {
  const t = await setUp({ backup: false });
  t.close();
  await settle();
  assert.equal(t.timers.length, 2);
  assert.deepEqual(t.calls, ["close"]);
});

test("closing waits for every save, and backs up only once they are done", async () => {
  const t = await setUp();
  t.type("One. Two.");
  t.close();
  await settle();
  assert.deepEqual(t.calls, []);
  t.type("One. Two. Three.");
  t.saves.shift().resolve();
  await settle();
  assert.deepEqual(t.calls, []);
  t.saves.shift().resolve();
  await settle();
  assert.deepEqual(t.calls, ["backup One. Two. Three."]);
});

test("what is typed during the backup is saved before the window closes", async () => {
  const t = await setUp();
  t.close();
  await settle();
  t.type("One. Two.");
  t.backups.shift().resolve();
  await settle();
  // Finishing again has begun and waits for that save.
  assert.equal(t.timers.length, 2);
  assert.deepEqual(t.calls, ["backup One."]);
  t.saves.shift().resolve();
  await settle();
  assert.deepEqual(t.calls, ["backup One.", "close"]);
  assert.equal(leavingLoses(t.session), false);
});

test("a save that is too slow asks; keeping the window open stays open, with no backup", async () => {
  const t = await setUp();
  t.type("One. Two.");
  t.close();
  await settle();
  assert.deepEqual(t.calls, []);
  t.timers[0].resolve("slow");
  await settle();
  assert.deepEqual(t.calls, ["ask true 0"]);
  t.questions.shift().resolve(false);
  await settle();
  assert.deepEqual(t.calls, ["ask true 0", "stay"]);
  // Nothing was agreed to: leaving still warns.
  assert.equal(leavingLoses(t.session), true);
  // The save goes on, and once it is done nothing is lost.
  t.saves.shift().resolve();
  await settle();
  assert.equal(leavingLoses(t.session), false);
  assert.deepEqual(t.calls, ["ask true 0", "stay"]);
});

test("agreeing to close with a slow save backs up and closes without finishing again", async () => {
  const t = await setUp();
  let file = held();
  t.session.trackFileSave(file.promise, "essay.md");
  t.type("One. Two.");
  t.close();
  await settle();
  t.timers[0].resolve("slow");
  await settle();
  assert.deepEqual(t.calls, ["ask true 1"]);
  t.questions.shift().resolve(true);
  await settle();
  assert.deepEqual(t.calls, ["ask true 1", "backup One. Two."]);
  t.backups.shift().resolve();
  await settle();
  assert.equal(t.timers.length, 1);
  assert.deepEqual(t.calls, ["ask true 1", "backup One. Two.", "close"]);
  // What the writer agreed to leave unsaved doesn't make leaving warn.
  assert.equal(t.session.unsaved(), true);
  assert.equal(t.session.fileSaves().size, 1);
  assert.equal(leavingLoses(t.session), false);
  // Something typed since, or a new save to a file on disk, does.
  t.type("One. Two. Three.");
  assert.equal(leavingLoses(t.session), true);
  file.resolve(true);
  await settle();
  t.saves.shift().resolve();
  await settle();
  t.saves.shift().resolve();
  await settle();
  assert.equal(t.session.unsaved(), false);
  assert.equal(leavingLoses(t.session), false);
  file = held();
  t.session.trackFileSave(file.promise);
  assert.equal(leavingLoses(t.session), true);
});

test("a save to a file on disk that fails during the backup keeps the window open", async () => {
  const t = await setUp();
  t.close();
  await settle();
  const file = held();
  t.session.trackFileSave(file.promise, "essay.md");
  // It fails while the backup is still held: the failure counts only if
  // closing counted the failures before the backup, not after.
  file.resolve(false);
  await settle();
  assert.equal(t.session.fileFailures(), 1);
  assert.deepEqual(t.calls, ["backup One."]);
  t.backups.shift().resolve();
  await settle();
  assert.deepEqual(t.calls, ["backup One.", "stay"]);
});

test("a save to a file on disk that fails once the backup is done keeps the window open", async () => {
  const t = await setUp();
  t.close();
  await settle();
  const file = held();
  t.session.trackFileSave(file.promise, "essay.md");
  t.backups.shift().resolve();
  await settle();
  // Finishing again waits for it.
  assert.equal(t.timers.length, 2);
  assert.deepEqual(t.calls, ["backup One."]);
  file.resolve(false);
  await settle();
  assert.deepEqual(t.calls, ["backup One.", "stay"]);
});

test("after agreeing to close, a save to a file on disk that fails during the backup keeps the window open", async () => {
  const t = await setUp();
  t.type("One. Two.");
  t.close();
  await settle();
  t.timers[0].resolve("slow");
  await settle();
  t.questions.shift().resolve(true);
  await settle();
  const file = held();
  t.session.trackFileSave(file.promise, "essay.md");
  file.resolve(false);
  await settle();
  t.backups.shift().resolve();
  await settle();
  assert.deepEqual(t.calls, ["ask true 0", "backup One. Two.", "stay"]);
});

test("what the writer agreed to leave unsaved is dropped when the window stays open", async () => {
  const t = await setUp();
  t.type("One. Two.");
  t.close();
  await settle();
  t.timers[0].resolve("slow");
  await settle();
  t.questions.shift().resolve(true);
  await settle();
  const file = held();
  t.session.trackFileSave(file.promise, "essay.md");
  file.resolve(false);
  await settle();
  t.backups.shift().resolve();
  await settle();
  assert.deepEqual(t.calls, ["ask true 0", "backup One. Two.", "stay"]);
  // The agreement was for that close only: the same unsaved writing warns.
  assert.equal(leavingLoses(t.session), true);
  // Closing again with the same save still slow, and keeping Faden open.
  t.close();
  await settle();
  t.timers[1].resolve("slow");
  await settle();
  t.questions.shift().resolve(false);
  await settle();
  assert.deepEqual(t.calls, [
    "ask true 0",
    "backup One. Two.",
    "stay",
    "ask true 0",
    "stay",
  ]);
  assert.equal(leavingLoses(t.session), true);
});

test("a save that is slow only once the backup is done asks then, and agreeing closes", async () => {
  const t = await setUp();
  t.close();
  await settle();
  t.type("One. Two.");
  t.backups.shift().resolve();
  await settle();
  // The first pass of finishing didn't ask: only finishing again does.
  assert.deepEqual(t.calls, ["backup One."]);
  t.timers[1].resolve("slow");
  await settle();
  assert.deepEqual(t.calls, ["backup One.", "ask true 0"]);
  t.questions.shift().resolve(true);
  await settle();
  assert.deepEqual(t.calls, ["backup One.", "ask true 0", "close"]);
  assert.equal(leavingLoses(t.session), false);
});

test("a failed save to a file on disk once the page agreed to close keeps it open, and closing again closes", async () => {
  const t = await setUp();
  t.close();
  await settle();
  t.backups.shift().resolve();
  await settle();
  assert.deepEqual(t.calls, ["backup One.", "close"]);
  const file = held();
  t.session.trackFileSave(file.promise, "essay.md");
  file.resolve(false);
  await settle();
  assert.equal(leavingLoses(t.session), true);
  // Asked to close again: the failure since keeps it open.
  t.close();
  await settle();
  assert.deepEqual(t.calls, ["backup One.", "close", "stay"]);
  // The writer has been told; closing once more closes.
  assert.equal(leavingLoses(t.session), false);
  t.close();
  await settle();
  t.backups.shift().resolve();
  await settle();
  assert.deepEqual(t.calls, [
    "backup One.",
    "close",
    "stay",
    "backup One.",
    "close",
  ]);
});

test("a request to close while closing is under way is ignored", async () => {
  const t = await setUp();
  t.type("One. Two.");
  t.close();
  t.close();
  await settle();
  assert.equal(t.timers.length, 1);
  t.saves.shift().resolve();
  await settle();
  t.close();
  t.backups.shift().resolve();
  await settle();
  assert.deepEqual(t.calls, ["backup One. Two.", "close"]);
  assert.equal(t.backups.length, 0);
});

test("stopping stops listening to the window", async () => {
  const t = await setUp();
  t.stop();
  assert.throws(() => t.close());
});

test("leaving warns while typing waits for a pause, or Settings holds an edit back", async () => {
  const t = await setUp();
  assert.equal(leavingLoses(t.session), false);
  const release = t.session.hold(() => t.session.set({ text: "One. Two." }));
  assert.equal(leavingLoses(t.session), true);
  release();
  assert.equal(leavingLoses(t.session), false);
  let settings = true;
  const stop = t.session.beforeFinish(
    () => (settings = false),
    () => settings,
  );
  assert.equal(leavingLoses(t.session), true);
  t.session.flushAll();
  assert.equal(leavingLoses(t.session), false);
  stop();
  t.stop();
});

test("closing saves typing that waits for a pause before it closes", async () => {
  const t = await setUp();
  t.session.hold(() => t.session.set({ text: "One. Two." }));
  t.close();
  await settle();
  assert.deepEqual(
    t.saves.map((s) => s.text),
    ["One. Two."],
  );
  t.saves.shift().resolve();
  await settle();
  assert.deepEqual(t.calls, ["backup One. Two."]);
  t.backups.shift().resolve();
  await settle();
  assert.deepEqual(t.calls, ["backup One. Two.", "close"]);
  t.stop();
});
