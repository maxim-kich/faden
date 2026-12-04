import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  writeFile,
  readFile,
  rm,
  mkdir,
  symlink,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { FileBroker, hashText } from "../desktop/files.js";
test("desktop writes only explicitly selected files and detects external edits", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "faden-files-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "essay.md");
  await writeFile(file, "Original");
  const broker = new FileBroker(path.join(dir, "state"));
  await broker.load();
  await assert.rejects(
    broker.save("invented", "Overwrite", hashText("Original")),
    /Reconnect/,
  );
  const granted = await broker.grant(file);
  const saved = await broker.save(granted.handle, "My revision", granted.hash);
  assert.equal(await readFile(file, "utf8"), "My revision");
  assert.equal(saved.hash, hashText("My revision"));
  await writeFile(file, "Outside edit");
  await assert.rejects(
    broker.save(granted.handle, "Stale change", saved.hash),
    /changed outside/,
  );
  assert.equal(await readFile(file, "utf8"), "Outside edit");
  const restored = new FileBroker(path.join(dir, "state"));
  await restored.load();
  assert.equal((await restored.grant(file)).handle, granted.handle);
});
test("directory import preserves relative paths and ignores hidden files and symlinked directories", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "faden-tree-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, "Essays", "Notes"), { recursive: true });
  await writeFile(path.join(dir, "Essays", "opening.md"), "Opening");
  await writeFile(path.join(dir, "Essays", "Notes", "idea.txt"), "Idea");
  await writeFile(path.join(dir, "Essays", ".private.md"), "Private");
  await writeFile(path.join(dir, "Essays", "photo.png"), "Not text");
  if (process.platform !== "win32")
    await symlink(dir, path.join(dir, "Essays", "recursive-link"), "dir");
  const broker = new FileBroker(path.join(dir, "state"));
  await broker.load();
  const files = await broker.chooseDirectory(path.join(dir, "Essays"));
  assert.deepEqual(files.map((f) => f.relativePath).sort(), [
    "Essays/Notes/idea.txt",
    "Essays/opening.md",
  ]);
});

test("selected Markdown retains BOM and line endings and invalid UTF-8 is refused", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "faden-encoding-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filename = path.join(dir, "raw.md");
  const original = "\uFEFF# Raw\r\n\r\n[^a]: A note\r\n<div>Original</div>\r";
  await writeFile(filename, original);
  const broker = new FileBroker(path.join(dir, "state"));
  await broker.load();
  const file = await broker.grant(filename);
  assert.equal(file.content, original);
  await broker.save(file.handle, file.content, file.hash);
  assert.deepEqual(await readFile(filename), Buffer.from(original));
  await writeFile(filename, Buffer.from([0xff, 0xfe, 0x23, 0x00]));
  await assert.rejects(broker.grant(filename), /not valid UTF-8/);
  assert.deepEqual(
    await readFile(filename),
    Buffer.from([0xff, 0xfe, 0x23, 0x00]),
  );
});
