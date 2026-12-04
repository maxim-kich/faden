// The desktop app's automatic backup files (desktop/backups.js): each written
// whole under a new name, the newest three kept, and nothing else in their
// folder ever removed.
import test from "node:test";
import assert from "node:assert/strict";
import {
  chmod,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
  mkdir,
  utimes,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BackupFiles } from "../desktop/backups.js";

async function folder(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-backups-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
const names = async (directory) =>
  (await readdir(path.join(directory, "backups"))).sort();

test("the newest three backups are kept, each whole; nothing else there goes", async (t) => {
  const directory = await folder(t);
  await mkdir(path.join(directory, "backups"));
  await writeFile(path.join(directory, "backups", "mine.json"), "{}");
  const backups = new BackupFiles(directory);
  const written = [];
  for (let i = 1; i <= 5; i++) {
    written.push(await backups.write(JSON.stringify({ n: i })));
    // Names are to the millisecond.
    await new Promise((done) => setTimeout(done, 3));
  }
  const kept = (await names(directory)).filter((n) => n !== "mine.json");
  assert.equal(kept.length, 3);
  assert.deepEqual(
    kept.map((n) => path.join(directory, "backups", n)),
    written.slice(2),
  );
  assert.deepEqual(JSON.parse(await readFile(written[4], "utf8")), { n: 5 });
  assert.ok((await names(directory)).includes("mine.json"));
});

test("the same writing as the newest backup isn't written again", async (t) => {
  const directory = await folder(t);
  const backups = new BackupFiles(directory);
  assert.ok(await backups.write('{"n":1}'));
  assert.equal(await backups.write('{"n":1}'), null);
  // Nor in another order.
  assert.ok(await backups.write('{"n":1,"m":[1,2]}'));
  assert.equal(await backups.write('{"m":[1,2],"n":1}'), null);
  assert.equal((await names(directory)).length, 2);
});

test("a backup that can't be written leaves nothing of itself, and keeps the ones before", async (t) => {
  const directory = await folder(t);
  const backups = new BackupFiles(directory);
  const first = await backups.write('{"n":1}');
  await assert.rejects(backups.write("not a workspace"));
  const dir = path.join(directory, "backups");
  await chmod(dir, 0o500);
  try {
    if (process.platform !== "win32" && process.getuid?.() !== 0)
      await assert.rejects(backups.write('{"n":2}'));
  } finally {
    await chmod(dir, 0o700);
  }
  assert.deepEqual(await names(directory), [path.basename(first)]);
  // And the next one is written.
  assert.ok(await backups.write('{"n":3}'));
});

test("without room for its folder, writing a backup fails and nothing else changes", async (t) => {
  const directory = await folder(t);
  // A file where its folder would be.
  await writeFile(path.join(directory, "backups"), "");
  await assert.rejects(new BackupFiles(directory).write('{"n":1}'));
  assert.equal(await readFile(path.join(directory, "backups"), "utf8"), "");
});

test("the backups newer than workspace.json, newest first, past any that can't be read", async (t) => {
  const directory = await folder(t);
  const saved = path.join(directory, "workspace.json");
  const backups = new BackupFiles(directory);
  assert.deepEqual(await backups.newerThan(saved), [], "no backups");
  await backups.write('{"n":1}');
  await new Promise((done) => setTimeout(done, 3));
  const second = await backups.write('{"n":2}');
  assert.deepEqual(await backups.newerThan(saved), [{ n: 2 }, { n: 1 }]);
  await writeFile(second, '{"n":');
  assert.deepEqual(await backups.newerThan(saved), [{ n: 1 }]);
  // Writing saved in workspace.json since then wins.
  await writeFile(saved, "{}");
  assert.deepEqual(await backups.newerThan(saved), []);
  await utimes(saved, new Date(0), new Date(0));
  assert.deepEqual(await backups.newerThan(saved), [{ n: 1 }]);
});

test("a backup that is no longer the writing once written is removed again, and the ones before stay", async (t) => {
  const directory = await folder(t);
  const backups = new BackupFiles(directory);
  const first = await backups.write('{"n":1}');
  assert.equal(await backups.write('{"n":2}', () => false), null);
  assert.deepEqual(await names(directory), [path.basename(first)]);
});

test("after the clock is put back, the backup just written is kept", async (t) => {
  const directory = await folder(t);
  await mkdir(path.join(directory, "backups"));
  // Named by a clock that was a year fast.
  for (const n of [1, 2, 3])
    await writeFile(
      path.join(
        directory,
        "backups",
        `faden-workspace-29990101-00000${n}-000.json`,
      ),
      `{"n":${n}}`,
    );
  const file = await new BackupFiles(directory).write('{"n":4}');
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { n: 4 });
  assert.equal((await names(directory)).length, 3);
});
