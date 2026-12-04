// The desktop app's automatic backups (src/storage/automaticBackups.ts):
// written only when the writing changed, never in the way of saving or
// closing, and shown in Settings only once they keep failing.
import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { loadTs } from "./load-ts.js";

// desktop.ts reads the desktop bridge from `window` when it loads.
globalThis.window ??= {};
const { automaticBackups } = await loadTs("storage/automaticBackups.ts");

function bridge() {
  const b = {
    written: [],
    fail: null,
    writeBackup: async (json) => {
      if (b.fail) throw new Error(b.fail);
      b.written.push(JSON.parse(json));
    },
  };
  return b;
}

test("the same writing is backed up once", async () => {
  const b = bridge();
  let w = { docs: ["opened"] };
  const backups = automaticBackups(() => w, { bridge: b, every: 1e6 });
  await backups.now();
  await backups.now();
  w = { docs: ["typed"] };
  await backups.now();
  await backups.now();
  assert.deepEqual(b.written, [{ docs: ["opened"] }, { docs: ["typed"] }]);
  backups.stop();
});

test("while the writing changes, a backup is written every so often", async () => {
  const b = bridge();
  let w = { n: 1 };
  const backups = automaticBackups(() => w, { bridge: b, every: 20 });
  await delay(70);
  w = { n: 2 };
  await delay(70);
  backups.stop();
  assert.deepEqual(b.written, [{ n: 1 }, { n: 2 }]);
});

test("without writing, or outside the desktop app, nothing is written", async () => {
  const b = bridge();
  const none = automaticBackups(() => null, { bridge: b, every: 1e6 });
  await none.now();
  none.stop();
  assert.deepEqual(b.written, []);
  const web = automaticBackups(() => ({}), { bridge: undefined });
  await web.now();
});

test("closing waits for a backup only so long", async () => {
  let w = { n: 0 };
  const stuck = { writeBackup: () => new Promise(() => {}) };
  const backups = automaticBackups(() => w, {
    bridge: stuck,
    every: 1e6,
    closeWait: 30,
  });
  w = { n: 1 };
  const started = Date.now();
  await backups.now();
  assert.ok(Date.now() - started < 1000);
  backups.stop();
});

test("backups that keep failing are shown, until one is written again", async () => {
  let shown = null;
  const note = (error) => (shown = error);
  const b = bridge();
  b.fail = "No room";
  let w = { n: 0 };
  const backups = automaticBackups(() => w, { bridge: b, every: 1e6, note });
  for (let i = 1; i <= 3; i++) {
    w = { n: i };
    await backups.now();
    assert.equal(shown, i < 3 ? null : "No room", `after ${i}`);
  }
  b.fail = null;
  w = { n: 4 };
  await backups.now();
  assert.equal(shown, null);
  assert.deepEqual(b.written, [{ n: 4 }]);
  backups.stop();
});

test("a session that saves the old way says so at its first backup", async (t) => {
  let shown = null;
  const note = (error) => (shown = error);
  const b = { writeBackup: async () => "saved the old way" };
  const backups = automaticBackups(() => ({ n: 1 }), {
    bridge: b,
    every: 1e6,
    note,
  });
  t.after(() => backups.stop());
  await backups.now();
  assert.equal(
    shown,
    "your writing couldn’t be moved to Faden’s new storage, so this session saves it the old way",
  );
});
