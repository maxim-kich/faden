import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

// macOS and Windows disks usually ignore case, so two paths that differ only
// in case are one file there. An import without an extension is ambiguous in
// the same way when two modules in a folder share a name ignoring case:
// `import("./ProjectReplace")` once found `projectReplace.ts` on a Mac.

// Extensions an import may leave out (TypeScript and Vite resolution).
const MODULE_EXTENSIONS = /\.(?:[cm]?[jt]sx?|json)$/i;

function groupBy(paths, keyOf) {
  const groups = new Map();
  for (const path of paths) {
    const key = keyOf(path);
    if (key === null) continue;
    groups.set(key, [...(groups.get(key) ?? []), path]);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}

function caseCollisions(paths) {
  return groupBy(paths, (path) => path.toLowerCase());
}

function importCollisions(paths) {
  return groupBy(paths, (path) =>
    MODULE_EXTENSIONS.test(path)
      ? path.replace(MODULE_EXTENSIONS, "").toLowerCase()
      : null,
  );
}

// Folders `git ls-files` leaves out (see .gitignore), for a copy without git.
const SKIPPED = new Set([
  ".git",
  "node_modules",
  "dist",
  "release",
  "test-results",
  "playwright-report",
  ".playwright",
  ".margin",
]);

function walk(root, folder = "") {
  return readdirSync(new URL(folder, root), { withFileTypes: true }).flatMap(
    (entry) => {
      const path = folder + entry.name;
      if (!entry.isDirectory()) return [path];
      return SKIPPED.has(entry.name) ? [] : walk(root, path + "/");
    },
  );
}

function repoPaths() {
  const root = new URL("..", import.meta.url);
  try {
    const output = execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd: fileURLToPath(root), encoding: "utf8", stdio: "pipe" },
    );
    return [...new Set(output.split("\0").filter(Boolean))];
  } catch {
    // Not a git checkout (an exported copy): look at the files on disk.
    return walk(root);
  }
}

test("the checks catch paths that differ only in case", () => {
  assert.deepEqual(caseCollisions(["src/Notes.md", "src/notes.md", "a.md"]), [
    ["src/Notes.md", "src/notes.md"],
  ]);
  assert.deepEqual(caseCollisions(["Docs/a.md", "docs/a.md"]), [
    ["Docs/a.md", "docs/a.md"],
  ]);
  assert.deepEqual(caseCollisions(["src/a.ts", "src/b.ts"]), []);
});

test("the checks catch modules an extension-less import cannot tell apart", () => {
  assert.deepEqual(
    importCollisions(["src/ProjectReplace.tsx", "src/projectReplace.ts"]),
    [["src/ProjectReplace.tsx", "src/projectReplace.ts"]],
  );
  assert.deepEqual(importCollisions(["src/a.ts", "src/a.js"]), [
    ["src/a.ts", "src/a.js"],
  ]);
  // A stylesheet or image is always imported with its extension.
  assert.deepEqual(importCollisions(["src/goals.ts", "src/goals.css"]), []);
  assert.deepEqual(importCollisions(["src/a/b.ts", "src/b.ts"]), []);
});

test("no two files in the repo differ only in case", () => {
  assert.deepEqual(caseCollisions(repoPaths()), []);
});

test("no two modules in a folder differ only in case or extension", () => {
  assert.deepEqual(importCollisions(repoPaths()), []);
});
