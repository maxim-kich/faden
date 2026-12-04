import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, utimes } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  RestoreCopyFiles,
  RESTORE_PENDING_MS,
} from "../desktop/restoreCopies.js";

const id = (n) =>
  `${n.toString(36).padStart(9, "0")}-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const copy = (n, markdown = `Copy ${n}`) => ({
  version: 1,
  id: id(n),
  savedAt: new Date(n).toISOString(),
  workspace: { version: 1, docs: [{ id: "d", title: `File ${n}`, markdown }] },
});
const titles = async (copies) => (await copies.list()).map((c) => c.titles[0]);

test("desktop restore copies: pending until kept, prune keeps three counted ones, discard drops one, and other names are refused", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-copies-"));
  try {
    const copies = new RestoreCopyFiles(directory);
    assert.deepEqual(await copies.list(), []);
    for (const n of [1, 2, 3, 4]) {
      await copies.keep(copy(n));
      await copies.markKept(id(n));
    }
    // Saving and keeping never remove another copy; prune does.
    assert.equal((await copies.list()).length, 4);
    // A pending copy (a restore still under way, maybe in another window)
    // isn't listed, counted or removed.
    await copies.keep(copy(5));
    assert.deepEqual(await titles(copies), [
      "File 4",
      "File 3",
      "File 2",
      "File 1",
    ]);
    await copies.prune();
    assert.deepEqual(await titles(copies), ["File 4", "File 3", "File 2"]);
    await copies.markKept(id(5));
    assert.deepEqual(await titles(copies), [
      "File 5",
      "File 4",
      "File 3",
      "File 2",
    ]);
    // Discarding removes a copy, pending or kept.
    await copies.discard(id(5));
    assert.deepEqual(await titles(copies), ["File 4", "File 3", "File 2"]);
    // Saving the same copy again replaces it.
    await copies.keep(copy(2, "Edited"));
    await copies.markKept(id(2));
    assert.equal(
      (await copies.read(id(2))).workspace.docs[0].markdown,
      "Edited",
    );
    assert.equal(await copies.read(id(1)), null);
    // A copy still pending after an hour (its window closed, or it couldn't
    // be marked kept) is never removed for that: it is listed and counted
    // like a kept one, and readable by id while pending.
    await copies.keep(copy(6));
    assert.equal(
      (await copies.read(id(6))).workspace.docs[0].markdown,
      "Copy 6",
    );
    const old = (Date.now() - RESTORE_PENDING_MS - 1000) / 1000;
    await utimes(
      path.join(directory, "before-restore", `${id(6)}.pending.json`),
      old,
      old,
    );
    await copies.keep(copy(7));
    assert.deepEqual(await titles(copies), [
      "File 6",
      "File 4",
      "File 3",
      "File 2",
    ]);
    await copies.prune();
    assert.deepEqual(
      (await readdir(path.join(directory, "before-restore"))).sort(),
      [
        `${id(3)}.json`,
        `${id(4)}.json`,
        `${id(6)}.pending.json`,
        `${id(7)}.pending.json`,
      ],
    );
    for (const call of [
      () => copies.read("../workspace"),
      () => copies.discard("../workspace"),
      () => copies.markKept("../workspace"),
      () => copies.keep({ ...copy(8), id: "../../evil" }),
    ])
      await assert.rejects(call(), /Invalid restore copy/);
    await assert.rejects(
      copies.keep({ ...copy(9), workspace: null }),
      /Invalid or oversized/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
