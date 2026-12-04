import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  affected,
  browserSpecFiles,
  changedFiles,
  select,
} from "../scripts/affected-specs.mjs";
import map, { ALL, DESKTOP_ONLY, NONE } from "./browser/affects.mjs";

const root = path.resolve(import.meta.dirname, "..");
const spec = (name) => `tests/browser/${name}.spec.ts`;
const specs = ["goals", "settings", "writer"].map(spec);
const sample = [
  [/^docs\//, NONE],
  [/^src\/App\.tsx$/, ALL],
  [/^src\/goals\.ts$/, ["goals", "settings"]],
  [/^src\/(goals|writer)\.ts$/, ["writer"]],
  [/^desktop\//, NONE, { desktop: true }],
  [/^tests\/browser\/(.+)\.spec\.ts$/, (match) => [match[1]]],
];

test("a file with no line chooses every spec and is named", () => {
  const result = affected(["docs/a.md", "notes.txt"], sample, specs);
  assert.deepEqual(result.specs, specs);
  assert.deepEqual(result.unknown, ["notes.txt"]);
  assert.deepEqual(result.reasons.get(spec("writer")), ["notes.txt"]);
});

test("NONE chooses nothing, ALL everything", () => {
  assert.deepEqual(affected(["docs/a.md"], sample, specs).specs, []);
  const all = affected(["src/App.tsx"], sample, specs);
  assert.deepEqual(all.specs, specs);
  assert.deepEqual(all.everything, ["src/App.tsx"]);
  assert.deepEqual(all.unknown, []);
});

test("the specs of every matching line add up, with the files that chose them", () => {
  const result = affected(
    ["src/goals.ts", "tests/browser/settings.spec.ts"],
    sample,
    specs,
  );
  assert.deepEqual(result.specs, specs);
  assert.deepEqual(result.reasons.get(spec("goals")), ["src/goals.ts"]);
  assert.deepEqual(result.reasons.get(spec("settings")), [
    "src/goals.ts",
    "tests/browser/settings.spec.ts",
  ]);
  assert.deepEqual(result.reasons.get(spec("writer")), ["src/goals.ts"]);
});

test("a deleted spec file needs no run", () => {
  const result = affected(["tests/browser/gone.spec.ts"], sample, specs);
  assert.deepEqual(result.specs, []);
  assert.deepEqual(result.unknown, []);
});

test("a desktop line asks for the desktop tests", () => {
  const result = affected(["desktop/main.js", "src/App.tsx"], sample, specs);
  assert.deepEqual(result.desktop, ["desktop/main.js"]);
  assert.deepEqual(affected(["src/App.tsx"], sample, specs).desktop, []);
});

test("a line naming a spec file that doesn't exist fails", () => {
  assert.throws(
    () => affected(["src/x.ts"], [[/^src\//, ["no-such"]]], specs),
    /names "no-such", but there is no tests\/browser\/no-such\.spec\.ts/,
  );
});

test("every spec file the map names exists", () => {
  const all = browserSpecFiles(root);
  for (const [pattern, chosen] of map)
    if (Array.isArray(chosen))
      for (const name of chosen)
        assert.ok(all.includes(spec(name)), `${pattern} names "${name}"`);
});

test("every file git tracks has a line in the map", () => {
  const files = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);
  assert.ok(files.length > 100);
  // A line that only sets the desktop flag says nothing about browser specs.
  const missing = files.filter(
    (file) => !map.some(([p, specs]) => specs !== DESKTOP_ONLY && p.test(file)),
  );
  assert.deepEqual(
    missing,
    [],
    `Add a browser rule to tests/browser/affects.mjs for: ${missing.join(", ")}`,
  );
});

test("the map's lines for src/App.tsx and a new file choose every spec", () => {
  const all = browserSpecFiles(root);
  assert.deepEqual(select(root, ["src/App.tsx"]).specs, all);
  const unknown = select(root, ["notes/not-yet.txt"]);
  assert.deepEqual(unknown.specs, all);
  assert.match(
    unknown.lines.join("\n"),
    /No browser rule for notes\/not-yet\.txt/,
  );
});

// A repository of its own, without this machine's git settings.
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test",
  GIT_TERMINAL_PROMPT: "0",
};
const git = (dir, ...args) =>
  execFileSync("git", args, { cwd: dir, env, encoding: "utf8", stdio: "pipe" });

const fixtureSpecs = ["a", "b"].map(spec);

/** A repository with two spec files, a.spec.ts and b.spec.ts. */
function repository(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "faden-affected-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(path.join(dir, "old.txt"), "a\n");
  writeFileSync(path.join(dir, "kept.txt"), "a\n");
  mkdirSync(path.join(dir, "tests/browser"), { recursive: true });
  for (const file of fixtureSpecs) writeFileSync(path.join(dir, file), "\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "first");
  return dir;
}

test("changed files: committed, uncommitted and untracked; a rename under both names", (t) => {
  const dir = repository(t);
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(dir, "checkout", "-q", "-b", "work");
  writeFileSync(path.join(dir, "committed.txt"), "a\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "second");
  renameSync(path.join(dir, "old.txt"), path.join(dir, "new.txt"));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "rename");
  writeFileSync(path.join(dir, "kept.txt"), "b\n");
  writeFileSync(path.join(dir, "untracked.txt"), "a\n");
  const found = changedFiles(dir);
  assert.deepEqual(found.files, [
    "committed.txt",
    "kept.txt",
    "new.txt",
    "old.txt",
    "untracked.txt",
  ]);
});

test("without a merge base, every spec runs and the check says why", (t) => {
  const dir = repository(t);
  const found = changedFiles(dir);
  assert.equal(found.files, null);
  assert.match(found.reason, /git found no merge base with origin\/main/);
  const chosen = select(dir);
  assert.deepEqual(chosen.specs, fixtureSpecs);
  assert.match(chosen.lines[0], /no merge base .*: running every spec/);
  assert.match(chosen.lines.join("\n"), /test:desktop/);
});

test("in a shallow repository, every spec runs and the check says why", (t) => {
  const base = repository(t);
  writeFileSync(path.join(base, "kept.txt"), "b\n");
  git(base, "commit", "-q", "-am", "second");
  const dir = path.join(base, "shallow");
  git(base, "clone", "-q", "--depth", "1", `file://${base}`, dir);
  // A merge base exists, but it is only as old as the history fetched.
  assert.ok(git(dir, "merge-base", "HEAD", "origin/main").trim());
  const chosen = select(dir);
  assert.deepEqual(chosen.specs, fixtureSpecs);
  assert.match(chosen.lines[0], /shallow.*: running every spec/);
  assert.match(chosen.lines.join("\n"), /test:desktop/);
});

test("the quick check chooses the specs once it has its turn", (t) => {
  // scripts/run-check.mjs in a repository of its own, with stand-ins for
  // everything it starts.
  const dir = repository(t);
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  writeFileSync(path.join(dir, spec("a")), "// changed\n");
  const bin = mkdtempSync(path.join(os.tmpdir(), "faden-affected-steps-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  for (const name of ["npm", "node", "npx"])
    writeFileSync(path.join(bin, name), "#!/bin/sh\nexit 0\n", {
      mode: 0o755,
    });
  const run = spawnSync(
    process.execPath,
    [path.join(root, "scripts/run-check.mjs"), "--quick", "--affected"],
    {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...env,
        PATH: bin + path.delimiter + process.env.PATH,
        FADEN_MAC: "off",
        FADEN_CHECK_RESULT: path.join(bin, "result.json"),
      },
    },
  );
  assert.match(
    run.stdout,
    /tests\/browser\/a\.spec\.ts {2}← tests\/browser\/a\.spec\.ts\n1 of 2 spec files\./,
    run.stdout + run.stderr,
  );
  assert.match(
    run.stdout,
    /Browser tests \(a in Chromium, Firefox and WebKit\)/,
  );
});

test("by itself, the script says which specs, for the files named", () => {
  const run = spawnSync(
    process.execPath,
    [path.join(root, "scripts/affected-specs.mjs"), "src/App.tsx"],
    { encoding: "utf8" },
  );
  assert.equal(run.status, 0);
  assert.match(run.stdout, /src\/App\.tsx can affect every spec/);
  assert.match(run.stdout, /also run `npm run build && npm run test:desktop`/);
});

test("the full check takes no --affected", () => {
  const run = spawnSync(
    process.execPath,
    [path.join(root, "scripts/check.mjs"), "--affected"],
    { encoding: "utf8" },
  );
  assert.equal(run.status, 2);
  assert.match(run.stderr, /use --affected only with check:quick/);
});

test("lines the review found too narrow choose what they affect", () => {
  const all = browserSpecFiles(root);
  for (const [file, name] of [
    ["src/WritingGoals.tsx", "retry-save"],
    ["src/versions.ts", "writer"],
    ["src/PhoneTextStyle.tsx", "writing-focus"],
    ["public/_headers", "offline"],
    ["scripts/check.mjs", "lazy-parts"],
  ])
    assert.ok(affected([file], map, all).specs.includes(spec(name)), file);
  for (const file of [
    "src/export/docx.ts",
    "src/HistoryPanel.tsx",
    "src/versions.ts",
    "src/treeReorder.tsx",
    "src/useWritingFocus.tsx",
    "src/settings/StorageSettings.tsx",
    "public/first-paint.js",
  ])
    assert.deepEqual(affected([file], map, all).desktop, [file]);
});

test("a file with only a desktop line has no browser rule, so every spec runs", () => {
  const all = browserSpecFiles(root);
  const result = affected(["public/new-asset.js"], map, all);
  assert.deepEqual(result.unknown, ["public/new-asset.js"]);
  assert.deepEqual(result.specs, all);
  assert.deepEqual(result.desktop, ["public/new-asset.js"]);
});
