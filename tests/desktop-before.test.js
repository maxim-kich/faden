// The desktop app's writing from before records (src/storage/before.ts):
// with nothing in the app's database, the newest automatic backup the move
// can take, past a damaged one, but never past one a newer version wrote.
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

// desktop.ts reads the desktop bridge from `window` when it loads.
globalThis.window ??= {};
const { desktopBackend } = await loadTs("storage/before.ts");
const { initialWorkspace, validateWorkspace } = await loadTs("workspace.ts");

const files = { workspace: { version: 1, files: "from before" }, history: [] };
const read = (backups) =>
  desktopBackend(
    {
      newerBackups: async () => backups,
      readSaved: async () => files,
    },
    validateWorkspace,
  ).read();

test("the newest backup that opens is the writing", async () => {
  const older = initialWorkspace(true);
  const newer = { ...initialWorkspace(true), id: "newer" };
  assert.equal((await read([newer, older])).workspace, newer);
});

test("a damaged backup is passed over for the one before it", async () => {
  const older = initialWorkspace(true);
  const damaged = { ...initialWorkspace(true), docs: "damaged" };
  assert.equal((await read([damaged, older])).workspace, older);
  const lost = { ...initialWorkspace(true), version: 0 };
  assert.equal((await read([lost, older])).workspace, older);
});

test("a backup a newer version wrote is kept, to be refused", async () => {
  const newer = { ...initialWorkspace(true), version: 2 };
  assert.equal((await read([newer, initialWorkspace(true)])).workspace, newer);
});

test("with no backup that opens, the files from before", async () => {
  assert.equal((await read([])).workspace, files.workspace);
  const damaged = { ...initialWorkspace(true), docs: "damaged" };
  assert.equal((await read([damaged])).workspace, files.workspace);
});
