// Did every browser test the checkout has run, once, and pass? For
// scripts/run-check.mjs, which lists the tests before it runs them
// (listTests) and collects the check reporter's lines from every run that
// counts, on either machine.
import { spawn } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * The tests a Playwright run would have: `args` as for the run (`npx`
 * arguments, without its own reporters), `env` exactly the run's
 * environment, for anything a test file reads. Resolves with them, or with
 * why they couldn't be listed.
 */
export function listTests(args, env, cwd = process.cwd()) {
  const file = path.join(os.tmpdir(), `faden-check-${process.pid}-list.json`);
  rmSync(file, { force: true });
  return new Promise((resolve) => {
    const child = spawn(
      "npx",
      [...args, "--list", "--reporter=./scripts/check-reporter.mjs"],
      {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        shell: process.platform === "win32",
        env: { ...env, FADEN_CHECK_LIST: file },
      },
    );
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("error", (error) => (output += error.message));
    child.on("close", (status) => {
      try {
        const tests = JSON.parse(readFileSync(file, "utf8"));
        rmSync(file);
        if (status === 0) return resolve({ tests });
      } catch {}
      resolve({ error: output.trim().slice(-2000) || `exit code ${status}` });
    });
  });
}

export const projects = ["chromium", "firefox", "webkit"];
export const browserName = (project) =>
  ({ chromium: "Chromium", firefox: "Firefox", webkit: "WebKit" })[project] ??
  project;
const projectOf = (test) =>
  test.project ?? test.name.match(/^\[([^\]]*)\]/)?.[1];

/** At most this many tests are named for each problem in each browser. */
const named = 10;

/**
 * Compares what ran (`entries`, the reporter's lines) with what the checkout
 * expects (`expected`, the listing). In each browser, every expected test
 * must have run exactly once and passed, or skipped itself; no other test
 * may have run. Each browser must also have executed at least one test, of
 * every spec in `specs` when there are any. Returns the problems, one text
 * each, empty when there are none.
 */
export function account(expected, entries, specs = []) {
  const runs = new Map(); // id → the reports of it
  for (const entry of entries)
    for (const test of entry.ran)
      runs.set(test.id, [...(runs.get(test.id) ?? []), test]);
  const passed = new Set(entries.flatMap((entry) => entry.passed ?? []));
  const wanted = new Set(expected.map((test) => test.id));
  const problems = new Map(); // project → why → names
  const add = (project, why, test) => {
    const of = problems.get(project) ?? new Map();
    problems.set(project, of);
    of.set(why, [...(of.get(why) ?? []), test.name]);
  };
  for (const test of expected) {
    const ran = runs.get(test.id) ?? [];
    const project = projectOf(test);
    if (!ran.length) add(project, "didn't run", test);
    else if (ran.length > 1) add(project, "ran more than once", test);
    else if (!ran[0].skipped && !passed.has(test.id))
      add(project, "ran but didn't pass", test);
  }
  for (const [id, [test]] of runs)
    if (!wanted.has(id))
      add(projectOf(test), "ran but the checkout doesn't have them", test);

  const texts = [];
  for (const project of [
    ...projects,
    ...[...problems.keys()].filter((p) => !projects.includes(p)),
  ])
    for (const [why, names] of problems.get(project) ?? []) {
      const more = names.length - named;
      texts.push(
        [
          `${browserName(project)}, ${why} (${names.length}):`,
          ...names.slice(0, named).map((name) => `  ${name}`),
          ...(more > 0 ? [`  and ${more} more`] : []),
        ].join("\n"),
      );
    }

  const executed = entries.flatMap((entry) =>
    entry.ran.filter((test) => !test.skipped),
  );
  for (const project of projects)
    for (const spec of specs.length ? specs : [null])
      if (
        !executed.some(
          (test) =>
            projectOf(test) === project && (!spec || test.spec === spec),
        )
      )
        texts.push(
          `${browserName(project)}: no tests were executed${spec ? ` for ${spec}` : ""}`,
        );
  return texts;
}

/** The tests each browser executed, and those it skipped, with the machine
 *  each ran on. */
export function tally(entries) {
  const by = Object.fromEntries(
    projects.map((p) => [p, { executed: 0, skipped: [] }]),
  );
  for (const { ran, machine } of entries)
    for (const test of ran) {
      const counts = (by[projectOf(test)] ??= { executed: 0, skipped: [] });
      if (test.skipped) counts.skipped.push({ name: test.name, machine });
      else counts.executed++;
    }
  return by;
}
