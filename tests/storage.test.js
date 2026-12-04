import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { atomicWrite } from "../server/storage.js";

test("atomic replacement survives a transient destination lock without deleting the original", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "faden-storage-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "workspace.json");
  await fs.writeFile(filename, "Original");
  const rename = fs.rename;
  let attempts = 0;
  t.mock.method(fs, "rename", async (from, to) => {
    attempts++;
    assert.equal(await fs.readFile(to, "utf8"), "Original");
    if (attempts === 1)
      throw Object.assign(new Error("Destination temporarily locked"), {
        code: "EPERM",
      });
    return rename(from, to);
  });
  await atomicWrite(filename, "Latest captured source");
  assert.equal(attempts, 2);
  assert.equal(await fs.readFile(filename, "utf8"), "Latest captured source");
  assert.deepEqual(await fs.readdir(directory), ["workspace.json"]);
});

test("a failed atomic replacement preserves the original and cleans its temporary file", async (t) => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "faden-storage-failed-"),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "workspace.json");
  await fs.writeFile(filename, "Original");
  let attempts = 0;
  t.mock.method(fs, "rename", async () => {
    attempts++;
    throw Object.assign(new Error("Disk unavailable"), { code: "ENOSPC" });
  });
  await assert.rejects(
    atomicWrite(filename, "Must not corrupt original"),
    /Disk unavailable/,
  );
  assert.equal(attempts, 1);
  assert.equal(await fs.readFile(filename, "utf8"), "Original");
  assert.deepEqual(await fs.readdir(directory), ["workspace.json"]);
});
