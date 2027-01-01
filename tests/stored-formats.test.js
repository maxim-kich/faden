// The stored formats a deploy compares, and the policy on a change.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatDecision,
  formatIn,
  FORMATS,
  NOT_STORED,
  numberConstants,
  readFormats,
  versionTypes,
} from "../scripts/stored-formats.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

test("every stored format number in src/ is one the deploy compares, or is known not to be stored", () => {
  const found = [];
  for (const file of readdirSync(path.join(root, "src"), { recursive: true })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f))
    .map((f) => `src/${f.split(path.sep).join("/")}`)) {
    const text = readFileSync(path.join(root, file), "utf8");
    for (const name of [...numberConstants(text), ...versionTypes(text)])
      found.push(`${file} ${name}`);
  }
  const listed = [
    ...FORMATS.map((f) => `${f.file} ${f.declares}`),
    ...Object.keys(NOT_STORED),
  ];
  assert.deepEqual([...new Set(found)].sort(), listed.sort());
  for (const entry of FORMATS)
    assert.notEqual(
      formatIn(readFileSync(path.join(root, entry.file), "utf8"), entry),
      null,
      entry.name,
    );
});

test("reviewer's case: typed declarations and any name ending in FORMAT or VERSION are found", () => {
  assert.deepEqual(numberConstants("const FORMAT: number = 3;"), ["FORMAT"]);
  assert.deepEqual(numberConstants("export const DB_FORMAT = 1;"), [
    "DB_FORMAT",
  ]);
  assert.deepEqual(numberConstants("let CACHE_VERSION: 2 = 2;"), [
    "CACHE_VERSION",
  ]);
  assert.deepEqual(numberConstants('const FORMAT_KEY = "x";'), []);
  assert.deepEqual(
    versionTypes("export type Saved = {\n  id: string;\n  version: 4;\n};"),
    ["Saved"],
  );
  assert.deepEqual(versionTypes("interface Copy { version?: 1, id: string }"), [
    "Copy",
  ]);
  assert.deepEqual(versionTypes("type T = { version: typeof V };"), []);
  // The restore copy's literal is one of the numbers compared.
  const restore = FORMATS.find((f) => f.name === "restore copy");
  assert.equal(
    formatIn(
      "export type RestoreCopy = {\n  version: 2;\n  id: string;\n};",
      restore,
    ),
    2,
  );
});

test("the formats are read at a commit, or not at all", () => {
  const now = readFormats("HEAD");
  assert.deepEqual(
    Object.keys(now),
    FORMATS.map((f) => f.name),
  );
  assert.ok(Object.values(now).every(Number.isInteger));
  assert.equal(readFormats("0".repeat(40)), null);
  assert.equal(formatIn("const FORMAT = 3;\n"), 3);
  assert.equal(formatIn("const FORMAT_KEY = 1;"), null);
});

test("the policy: the same formats go; a change goes only when intended, with a warning for a rollback", () => {
  const one = { workspace: 1, "record store": 2 };
  const two = { workspace: 1, "record store": 3 };
  const same = formatDecision({ live: one, next: one, acknowledged: false });
  assert.deepEqual(
    [same.go, same.changed, same.warning],
    [true, false, undefined],
  );
  const refused = formatDecision({ live: one, next: two, acknowledged: false });
  assert.equal(refused.go, false);
  assert.match(refused.text, /record store 2 → 3/);
  assert.match(refused.text, /"format change" ticked/);
  const intended = formatDecision({ live: one, next: two, acknowledged: true });
  assert.equal(intended.go, true);
  assert.match(intended.warning, /saved by a newer version/);
  // Intended but not changed: nothing to warn about.
  assert.equal(
    formatDecision({ live: one, next: one, acknowledged: true }).warning,
    undefined,
  );
  // Unreadable counts as changed.
  const unknown = formatDecision({
    live: null,
    next: one,
    acknowledged: false,
  });
  assert.equal(unknown.go, false);
  assert.match(unknown.text, /couldn't be read/);
});

test("a format the live version doesn't have yet is no change, but one that moved is", () => {
  const repo = mkdtempSync(path.join(os.tmpdir(), "faden-formats-"));
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args],
      { cwd: repo, encoding: "utf8" },
    ).trim();
  const list = "scripts/stored-formats.mjs";
  const added = FORMATS.find((f) => f.name === "sign-in and keys");
  const copy = (file, change = (text) => text) => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    const text = readFileSync(path.join(root, file), "utf8");
    writeFileSync(path.join(repo, file), change(text));
  };
  const commit = () => {
    git("add", "-A");
    git("commit", "-qm", "x");
    return git("rev-parse", "HEAD");
  };
  try {
    git("init", "-q");
    for (const { file } of FORMATS) if (file !== added.file) copy(file);
    copy(list, (text) => text.replace(`name: "${added.name}"`, ""));
    const before = commit();
    copy(list);
    const moved = commit();
    copy(added.file);
    const next = readFormats(commit(), repo);

    const live = readFormats(before, repo);
    assert.equal(live[added.name], null);
    assert.equal(live.workspace, next.workspace);
    const decision = formatDecision({ live, next, acknowledged: false });
    assert.deepEqual([decision.go, decision.changed], [true, false]);
    // Another one that did change is still refused, and named alone.
    const other = formatDecision({
      live: { ...live, workspace: 0 },
      next,
      acknowledged: false,
    });
    assert.equal(other.go, false);
    assert.match(other.text, /\(workspace 0 → \d+\)/);
    // In the list, but its file isn't where it says.
    assert.equal(readFormats(moved, repo), null);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
