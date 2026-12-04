import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { writeAtomically } from "../scripts/check-queue.mjs";

function setUp(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "faden-supervisor-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "checkout");
  const queue = path.join(dir, "queue");
  for (const name of ["checkout", "other"]) {
    const cwd = path.join(dir, name);
    mkdirSync(cwd);
    writeFileSync(path.join(cwd, "tracked.js"), "one");
    execFileSync("git", ["init", "-q"], { cwd });
    execFileSync("git", ["add", "."], { cwd });
  }
  /** Runs a check that writes `result`, its result, and exits with `code`. */
  const run = (result, { code = 0, tests = "" } = {}) => {
    // Stands in for scripts/run-check.mjs.
    const command = `require("fs").writeFileSync(process.env.FADEN_CHECK_RESULT, ${JSON.stringify(result)});
      console.log("It ran");
      process.exit(${code});`;
    const script = `
      import { check } from ${JSON.stringify(new URL("../scripts/check-supervisor.mjs", import.meta.url).href)};
      process.exit(await check({
        root: ${JSON.stringify(root)}, dir: ${JSON.stringify(queue)},
        name: "a check", command: ["-e", ${JSON.stringify(command)}],
      }));`;
    const { status, stdout } = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      {
        encoding: "utf8",
        env: { ...process.env, FADEN_CHECK_TESTS: tests },
      },
    );
    return { status, stdout };
  };
  return { dir, queue, root, run };
}
const result = (complete) =>
  JSON.stringify({ complete, passed: "All passed", ran: ["a", "b"] });

test("only a complete result is a pass, whatever the exit code", (t) => {
  const { run } = setUp(t);
  const passed = run(result(true));
  assert.equal(passed.status, 0);
  assert.match(passed.stdout, /All passed/);
  for (const incomplete of [result(false), "", "{"]) {
    const { status, stdout } = run(incomplete);
    assert.equal(status, 1);
    assert.match(stdout, /Not a pass.* complete result/);
    assert.doesNotMatch(stdout, /All passed/);
  }
  const failed = run(result(true), { code: 3 });
  assert.equal(failed.status, 3);
  assert.doesNotMatch(failed.stdout, /All passed/);
});

test("the list of tests that ran never replaces what is checked", (t) => {
  const { dir, queue, root, run } = setUp(t);
  const tests = path.join(dir, "tests");
  for (const code of [0, 1]) {
    rmSync(tests, { force: true });
    run(result(true), { code, tests });
    assert.equal(readFileSync(tests, "utf8"), "a\nb\n");
  }

  const tracked = path.join(root, "tracked.js");
  const link = path.join(dir, "link");
  symlinkSync(tracked, link);
  const lock = path.join(queue, "queue.lock");
  const lockLink = path.join(dir, "lock-link");
  symlinkSync(lock, lockLink);
  const inode = statSync(lock).ino;
  for (const file of [
    lock,
    lockLink,
    path.join(queue, "new"),
    tracked,
    "new.js", // in the checkout
    link,
    path.join(dir, "other", "tracked.js"),
  ]) {
    const { status, stdout } = run(result(true), { tests: file });
    assert.notEqual(status, 0, file);
    assert.doesNotMatch(stdout, /It ran|All passed/);
  }
  assert.equal(readFileSync(tracked, "utf8"), "one");
  assert.equal(statSync(lock).ino, inode);
  assert.equal(existsSync(path.join(queue, "new")), false);
});

test("a lock that is a link is refused, so nothing can replace what it leads to", (t) => {
  const { dir, queue, run } = setUp(t);
  const outside = path.join(dir, "outside");
  const lock = path.join(queue, "queue.lock");
  mkdirSync(queue);
  writeFileSync(outside, "");
  symlinkSync(outside, lock);
  const inode = statSync(outside).ino;
  for (const tests of [lock, outside, ""]) {
    const { status, stdout } = run(result(true), { tests });
    assert.notEqual(status, 0, tests);
    assert.doesNotMatch(stdout, /It ran|All passed/);
    assert.equal(statSync(outside).ino, inode);
  }
});

test("the list of tests can have as long a name as any file", (t) => {
  const { dir, run } = setUp(t);
  const tests = path.join(dir, "x".repeat(255));
  assert.equal(run(result(true), { tests }).status, 0);
  assert.equal(readFileSync(tests, "utf8"), "a\nb\n");
});

test("writing a file never follows a link to somewhere else", (t) => {
  const { dir, root } = setUp(t);
  const target = path.join(root, "tracked.js");
  const file = path.join(dir, "list");
  symlinkSync(target, file);
  // A temporary file that is already there, as a file or a link, is refused.
  const taken = path.join(dir, "list-taken");
  const link = path.join(dir, "list-link");
  writeFileSync(taken, "mine");
  symlinkSync(target, link);
  for (const temporary of [taken, link])
    assert.throws(() => writeAtomically(file, "new", temporary), /EEXIST/);
  assert.equal(readFileSync(taken, "utf8"), "mine");
  assert.equal(readFileSync(file, "utf8"), "one");

  const before = readdirSync(dir);
  writeAtomically(file, "new");
  assert.equal(readFileSync(file, "utf8"), "new");
  assert.equal(readFileSync(target, "utf8"), "one");
  assert.deepEqual(readdirSync(dir), before);
});
