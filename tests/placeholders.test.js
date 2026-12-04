// Text still to be filled in before the repository goes public is marked
// `<!-- contact: to be filled before launch -->` or similar. This lists every
// such mark, so none is published by accident: remove a file from the list
// when its placeholder is filled, and add one only on purpose.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const MARK = "to be filled before launch";
// None is left. Add a file here only for a placeholder meant to stay for a
// while, and fill it before the repository goes public.
const KNOWN = [];

test("placeholders still to be filled before launch are the known ones", () => {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: root })
    .toString()
    .split("\0")
    .filter(Boolean)
    .filter((file) => file !== "tests/placeholders.test.js")
    .filter((file) => {
      try {
        return readFileSync(path.join(root, file), "utf8").includes(MARK);
      } catch {
        return false;
      }
    });
  assert.deepEqual(files.sort(), KNOWN);
});
