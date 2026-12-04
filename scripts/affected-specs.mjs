// The browser spec files a change affects, from the map in
// tests/browser/affects.mjs; README: "Which check to run".
//
//   npm run check:quick -- --affected     runs them
//   node scripts/affected-specs.mjs       only says which they are
//   node scripts/affected-specs.mjs src/goals.ts
//                                         the same, for these files
//
// The changed files are those that differ from where this branch left
// origin/main, with uncommitted and untracked ones. Whatever it can't tell
// (a file with no line in the map, git not answering) runs every spec.
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { specFiles } from "./spec-files.mjs";
import map, { ALL, DESKTOP_ONLY, NONE } from "../tests/browser/affects.mjs";

const MAP_FILE = "tests/browser/affects.mjs";
const DESKTOP_TESTS = "also run `npm run build && npm run test:desktop`.";
const specPath = (name) => `tests/browser/${name}.spec.ts`;

/**
 * The spec files in `allSpecFiles` that `changedFiles` affect, by `map`.
 * `reasons` gives, for each spec, the changed files that chose it; `unknown`
 * the changed files that no browser rule matches, which choose every spec; `desktop`
 * the changed files whose lines ask for the desktop tests too.
 */
export function affected(changedFiles, map, allSpecFiles) {
  const reasons = new Map();
  const add = (spec, file) => {
    if (!reasons.has(spec)) reasons.set(spec, []);
    if (!reasons.get(spec).includes(file)) reasons.get(spec).push(file);
  };
  const unknown = [];
  const everything = [];
  const desktop = [];
  for (const file of new Set(changedFiles)) {
    let matched = false;
    for (const [pattern, specs, options] of map) {
      const match = file.match(pattern);
      if (!match) continue;
      if (options?.desktop && !desktop.includes(file)) desktop.push(file);
      // Says nothing about the browser specs.
      if (specs === DESKTOP_ONLY) continue;
      matched = true;
      if (specs === NONE) continue;
      if (specs === ALL) {
        if (!everything.includes(file)) everything.push(file);
        for (const spec of allSpecFiles) add(spec, file);
        continue;
      }
      const listed = typeof specs === "function" ? specs(match) : specs;
      for (const name of listed) {
        const spec = specPath(name);
        if (allSpecFiles.includes(spec)) add(spec, file);
        // A spec file that was deleted needs no run; a name in the map
        // must be a spec file.
        else if (typeof specs !== "function")
          throw new Error(
            `${MAP_FILE}: the line ${pattern} names "${name}", but there is no ${spec}.`,
          );
      }
    }
    if (!matched) {
      unknown.push(file);
      for (const spec of allSpecFiles) add(spec, file);
    }
  }
  const specs = allSpecFiles.filter((spec) => reasons.has(spec));
  return { specs, reasons, unknown, everything, desktop };
}

const git = (root, args) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

/**
 * The files changed since this branch left origin/main, with uncommitted and
 * untracked ones; a renamed file counts under both names. `files` is null
 * when git can't tell, with `reason` saying why.
 */
export function changedFiles(root, base = "origin/main") {
  let fork;
  try {
    // A shallow history can find a merge base that is too recent, and so
    // too few changed files.
    if (git(root, ["rev-parse", "--is-shallow-repository"]).trim() === "true")
      return {
        files: null,
        reason:
          "the repository is shallow, so git can't tell where this branch left it",
      };
    fork = git(root, ["merge-base", "HEAD", base]).trim();
  } catch (error) {
    const detail = String(error.stderr || error.message)
      .trim()
      .split("\n")[0];
    return {
      files: null,
      reason: `git found no merge base with ${base}${detail ? ` (${detail})` : ""}`,
    };
  }
  try {
    const split = (text) => text.split("\0").filter(Boolean);
    // Without rename detection a renamed file shows under both names.
    const changed = split(
      git(root, ["diff", "--name-only", "--no-renames", "-z", fork]),
    );
    const untracked = split(
      git(root, ["ls-files", "--others", "--exclude-standard", "-z"]),
    );
    return { files: [...new Set([...changed, ...untracked])].sort(), fork };
  } catch (error) {
    return {
      files: null,
      reason: `git couldn't list the changed files (${
        String(error.stderr || error.message)
          .trim()
          .split("\n")[0]
      })`,
    };
  }
}

/** The browser spec files, as scripts/check.mjs finds them. */
export const browserSpecFiles = (root) =>
  readdirSync(path.join(root, "tests/browser"), { recursive: true })
    .filter((file) => /\.(spec|test)\.[cm]?[jt]sx?$/.test(file))
    .map((file) => `tests/browser/${file.replaceAll(path.sep, "/")}`)
    .sort();

/**
 * The spec files to run for this checkout's changes (or for `files`, if
 * given), and what to print about them.
 */
export function select(root, files) {
  const all = browserSpecFiles(root);
  const lines = [];
  const found = files ? { files } : changedFiles(root);
  if (!found.files) {
    lines.push(`${found.reason}: running every spec.`);
    lines.push(`${all.length} of ${all.length} spec files.`);
    lines.push(
      `It can't tell either whether the desktop app is affected: ${DESKTOP_TESTS}`,
    );
    return { specs: all, lines };
  }
  const result = affected(found.files, map, all);
  const where = files
    ? "named here"
    : `since ${found.fork.slice(0, 7)}, the merge base with the local origin/main, with uncommitted and untracked files`;
  lines.push(
    `${found.files.length} changed file${found.files.length === 1 ? "" : "s"}, ${where}.`,
  );
  for (const file of result.unknown)
    lines.push(
      `No browser rule for ${file}: running every spec; add a line to ${MAP_FILE}.`,
    );
  for (const file of result.everything)
    lines.push(`${file} can affect every spec.`);
  if (!result.unknown.length && !result.everything.length)
    for (const spec of result.specs)
      lines.push(`  ${spec}  ← ${result.reasons.get(spec).join(", ")}`);
  lines.push(
    result.specs.length
      ? `${result.specs.length} of ${all.length} spec files.`
      : "No browser spec file is affected.",
  );
  if (result.desktop.length) {
    const [first, ...more] = result.desktop;
    const which = more.length ? `${first} and ${more.length} more` : first;
    lines.push(`${which} can affect the desktop app: ${DESKTOP_TESTS}`);
  }
  return { specs: result.specs, lines };
}

/**
 * For the quick check: the spec files to run, the affected ones and those
 * `named` by hand, and what to print about them. Throws as specFiles() does.
 */
export function chooseSpecs(named, root = process.cwd()) {
  const chosen = select(root);
  const lines = [...chosen.lines];
  if (named.length) lines.push(`Named as well: ${named.join(", ")}.`);
  const specs = specFiles([...chosen.specs, ...named], browserSpecFiles(root));
  return { specs, lines, named: [...named] };
}

if (import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const root = path.resolve(import.meta.dirname, "..");
    const files = process.argv.slice(2);
    console.log(
      select(root, files.length ? files : undefined).lines.join("\n"),
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
