// Space used in Settings → Storage and backup: the amount alone, until the
// browser's limit is at least half used.
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";
// desktop.ts reads the desktop bridge from `window` when it loads.
globalThis.window ??= {};
const { spaceShown, noteSaved, noteSaveFailed, readStorageStatus } =
  await loadTs("storage/storageStatus.ts");

const space = (usage, quota) => ({
  writing: 3_000,
  history: 2_000,
  restoreCopies: 1_000,
  trash: 0,
  offlineApp: 4_000,
  dictation: 0,
  usage,
  quota,
});

test("far from the limit, only the amount", () => {
  assert.deepEqual(spaceShown(space(3_000_000, 300_000_000_000)), {
    total: 10_000,
    share: null,
    nearlyFull: false,
  });
});

test("what dictation downloaded counts", () => {
  const { total } = spaceShown({ ...space(null, null), dictation: 37_000_000 });
  assert.equal(total, 37_010_000);
});

test("without the browser's figures, only the amount", () => {
  assert.deepEqual(spaceShown(space(null, null)), {
    total: 10_000,
    share: null,
    nearlyFull: false,
  });
});

test("from half the limit on, the share; above 80%, nearly full", () => {
  assert.equal(spaceShown(space(499, 1_000_000)).share, null);
  assert.deepEqual(spaceShown(space(500_000, 1_000_000)), {
    total: 10_000,
    share: 0.5,
    nearlyFull: false,
  });
  assert.equal(spaceShown(space(800_000, 1_000_000)).nearlyFull, false);
  assert.equal(spaceShown(space(900_000, 1_000_000)).nearlyFull, true);
  // Faden's own total counts when the browser's usage is lower.
  assert.equal(spaceShown(space(0, 15_000)).share, 10_000 / 15_000);
  assert.equal(spaceShown(space(2_000_000, 1_000_000)).share, 1);
});

// The Saved row: "Not saved" only while the writing a failed save carried
// isn't stored.
test("a failed save of writing not yet stored is recorded until a save works", () => {
  const first = { docs: [] };
  const edited = { docs: [] };
  noteSaved(first);
  noteSaveFailed("Storage failed.", edited);
  assert.equal(readStorageStatus().saveError, "Storage failed.");
  noteSaveFailed("Storage failed again.", edited);
  assert.equal(readStorageStatus().saveError, "Storage failed again.");
  noteSaved(edited);
  assert.equal(readStorageStatus().saveError, null);
});

test("a failed save of the writing already stored isn't recorded", () => {
  const stored = { docs: [] };
  noteSaved(stored);
  const savedAt = readStorageStatus().savedAt;
  noteSaveFailed("Storage failed.", stored);
  assert.equal(readStorageStatus().saveError, null);
  assert.equal(readStorageStatus().savedAt, savedAt);
  // The next edit's failure is.
  noteSaveFailed("Storage failed.", { docs: [] });
  assert.equal(readStorageStatus().saveError, "Storage failed.");
});
