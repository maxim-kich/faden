// The checks themselves. Run them with `npm run check` or `npm run
// check:quick`, not directly: scripts/check.mjs takes care that only one
// check runs at a time, and clears up after this one.
//
// Formatting, lint, types and build, and unit tests run side by side, and
// the size budget as soon as the build is done (scripts/first-steps.mjs);
// then the browser tests, against the Vite dev server; then the desktop app,
// which uses the build. The quick check (--quick) runs only the spec files it
// is given, if any, and no desktop tests.
//
// Browser tests retry once, so a test that fails only on a busy machine
// doesn't fail the whole check. Any test that needed its retry is named in
// the summary: that is a flaky test to fix, not to ignore.
// FADEN_TEST_RETRIES=0 turns the retry off. Once five browser tests have
// failed for good, the check stops.
//
// The browser tests the checkout has are listed first, while the first
// steps run; afterwards each of them must have run exactly once, wherever it
// ran, and passed or skipped itself (scripts/test-accounting.mjs). The code
// must also be the same at the end as at the start.
//
// When a Mac is set up for it (README: "Sharing browser tests with a Mac"),
// both checks share the browser tests with it (scripts/mac-share.mjs);
// without one, or when the Mac can't help, everything runs here.
import { spawn } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { endRun } from "./check-queue.mjs";
import { firstSteps } from "./first-steps.mjs";
import {
  connect,
  fullChunks,
  macConfig,
  maxFailures,
  quickChunks,
  runEnv,
  share,
  snapshots,
} from "./mac-share.mjs";
import { fromEnv } from "./old-names.mjs";
import { pattern } from "./spec-files.mjs";
import {
  account,
  browserName as label,
  listTests,
  tally,
} from "./test-accounting.mjs";

if (!process.env.FADEN_CHECK_RESULT) {
  console.error("Use npm run check or npm run check:quick.");
  process.exit(2);
}
// scripts/check.mjs is gone, killed outright: end everything, here and, as
// the connection goes, on the Mac.
let abandoned = false;
process.on("disconnect", () => {
  abandoned = true;
  endRun(process.env.MARGIN_CHECK_RUN).finally(() => process.exit(1));
});
process.channel?.unref();

const args = process.argv.slice(2);
const quick = args.includes("--quick");
const specs = args.filter((a) => !a.startsWith("-"));
// --affected: add the spec files the changes affect
// (scripts/affected-specs.mjs). They are chosen again once the code's
// snapshot is taken, below, and must come out the same.
let chosen = null;
let chooseSpecs;
if (quick && args.includes("--affected")) {
  try {
    ({ chooseSpecs } = await import("./affected-specs.mjs"));
    chosen = chooseSpecs(specs);
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  console.log(`▶ Spec files the changes affect\n${chosen.lines.join("\n")}`);
  specs.splice(0, specs.length, ...chosen.specs);
}
const report = path.join(os.tmpdir(), `faden-check-${process.pid}.jsonl`);
rmSync(report, { force: true });
const retries = fromEnv("TEST_RETRIES") ?? "1";

// Named by their spec files' names, without the folder.
const specNames = specs
  .map((file) => path.basename(file).replace(".spec.ts", ""))
  .join(", ");
const browserName = !quick
  ? "Browser tests (Chromium, Firefox, WebKit)"
  : `Browser tests (${specNames} in Chromium, Firefox and WebKit)`;
const runsBrowsers = !quick || specs.length > 0;
/** All the browser tests in one go, on this machine. */
const browser = [
  browserName,
  "npx",
  [
    "playwright",
    "test",
    "--config",
    "playwright.web.config.ts",
    `--retries=${retries}`,
    `--max-failures=${maxFailures}`,
    // Otherwise a forgotten test.only would pass for the whole suite.
    "--forbid-only",
    "--reporter=list,./scripts/check-reporter.mjs",
    ...specs.map(pattern),
  ],
  { FADEN_CHECK_REPORT: report },
];
const desktop = [
  "Desktop app tests",
  "npm",
  ["run", "test:desktop", "--", "--forbid-only"],
];

/** Runs one step. Output goes straight through, or is kept and printed
 *  in one piece when the step ends, for steps that run side by side. */
function run([name, command, args, env = {}], { buffered = false } = {}) {
  if (!buffered) console.log(`\n▶ ${name}`);
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      stdio: buffered ? ["ignore", "pipe", "pipe"] : "inherit",
      shell: process.platform === "win32",
      env: { ...process.env, ...env },
    });
    let output = "";
    child.stdout?.on("data", (d) => (output += d));
    child.stderr?.on("data", (d) => (output += d));
    child.on("close", (status) => {
      if (abandoned) return; // Nothing may follow, only endRun's exit.
      const ok = status === 0;
      if (buffered) {
        console.log(`\n▶ ${name}`);
        process.stdout.write(output);
      }
      resolve({ name, ok, seconds: (Date.now() - started) / 1000 });
    });
  });
}

const started = Date.now();
// The code as it is now: what the Mac gets, and what the code must still be
// when the check ends.
const code = snapshots();
// Whatever way this process ends, what the snapshots stored goes.
process.on("exit", () => code.remove());
const tree = code.take();
if (chosen && chooseSpecs(chosen.named).specs.join() !== specs.join()) {
  // An edit before the snapshot changed the choice; one after it fails the
  // check as changed code.
  console.error(
    "The code changed while the affected spec files were chosen. Run it again.",
  );
  process.exit(2);
}
// The Mac, when there is one, gets ready while the first steps run, and
// starts on its share of the browser tests as soon as it is.
const config = runsBrowsers ? macConfig() : null;
const sharing = config && !config.off;
// Listed with the environment the browser tests run in here, for anything a
// test file reads: without a Mac, the browser step's; with one, that of each
// chunk here (runEnv). A listing writes no report.
const listed = runsBrowsers
  ? listTests(
      browser[2].filter(
        (arg) => !/^--(retries|max-failures|reporter)=/.test(arg),
      ),
      sharing
        ? runEnv(`${report}.listing`, "linux")
        : { ...process.env, ...browser[3] },
    )
  : null;
let macNote = config?.off ?? null;
let shared = null;
let beforeDone;
const firstStepsDone = new Promise((resolve) => (beforeDone = resolve));
const macStop = new AbortController();
if (sharing) {
  console.log("\n▶ Browser tests, shared with the Mac where it can help");
  shared = share({
    chunks: quick ? quickChunks(specs) : fullChunks(),
    fallback: [{ id: "local", label: browserName, args: browser[2] }],
    mac: connect(config, {
      log: (text) => console.log(`[mac] ${text}`),
      signal: macStop.signal,
      tree,
      gitEnv: code.env,
    }),
    stopMac: () => macStop.abort(),
    local: firstStepsDone,
    retries,
  });
}
const results = await firstSteps((step) => run(step, { buffered: true }));
beforeDone();
let reportLines = "";
let browserResult = null;
if (shared) {
  const browserStarted = Date.now();
  const outcome = await shared;
  if (abandoned) await new Promise(() => {});
  macNote = outcome.macNote;
  const onMac = outcome.chunks.some((c) => c.machine === "mac");
  browserResult = {
    name: `${browserName}${onMac ? ", shared with the Mac" : ""}`,
    ok: outcome.ok,
    // From when this machine could start; the Mac may have begun earlier.
    seconds: (Date.now() - browserStarted) / 1000,
  };
  reportLines = outcome.chunks
    .map((c) => (c.report ?? "").trim() + "\n")
    .join("");
  shared = outcome;
} else if (runsBrowsers) browserResult = await run(browser);
else
  console.log(
    "\n▶ Browser tests\nNone run: no spec files were named. Name those your change affects, as in: npm run check:quick -- goals settings",
  );

if (browserResult) results.push(browserResult);

// The browser tests' notes. `entries` is one per Playwright run.
const notes = { flaky: [], failed: [], slowest: [], ran: [] };
const entries = [];
try {
  reportLines += "\n" + readFileSync(report, "utf8");
  rmSync(report);
} catch {}
for (const line of reportLines.trim().split("\n").filter(Boolean)) {
  const entry = JSON.parse(line);
  entries.push(entry);
  const { flaky, failed, slowest, ran, machine } = entry;
  const where = (test) => ({ ...test, machine });
  notes.flaky.push(...flaky.map(where));
  notes.failed.push(...failed.map(where));
  notes.slowest.push(...slowest);
  notes.ran.push(...ran);
}
const stopped = shared ? shared.stopped : notes.failed.length >= maxFailures;
if (!quick && !stopped) results.push(await run(desktop));

if (shared) notes.failed.push(...shared.missing);
notes.slowest = notes.slowest.sort((a, b) => b.seconds - a.seconds).slice(0, 5);
const onMac = (machine) => (machine === "mac" ? " (on the Mac)" : "");

// The browser tests passed, but did everything run? Every test the
// checkout has must have run once, wherever it ran, and passed or skipped
// itself; and each browser must have executed some: of every named spec
// file, in the quick check.
const gaps = [];
if (browserResult?.ok) {
  const expected = await listed;
  if (expected.error)
    gaps.push(
      `The browser tests the checkout has couldn't be listed:\n${expected.error}`,
    );
  else gaps.push(...account(expected.tests, entries, quick ? specs : []));
  browserResult.ok = !gaps.length;
}
console.log("\nSummary");
for (const { name, ok, seconds } of results)
  console.log(`  ${ok ? "✓" : "✗"} ${name} (${seconds.toFixed(0)} s)`);
if (!runsBrowsers) console.log("  – Browser tests: none, no specs named");
if (stopped && !quick) console.log("  – Desktop app tests: skipped");
console.log(`  Total ${((Date.now() - started) / 1000).toFixed(0)} s`);
if (shared) {
  console.log("\nWhere the browser tests ran");
  for (const c of shared.chunks) {
    if (!c.startedAt) {
      console.log(`  ${c.label}: not started`);
      continue;
    }
    if (c.state !== "done") {
      console.log(`  ${c.label}: stopped`);
      continue;
    }
    const where =
      c.machine === "mac"
        ? `Mac, ${c.workers} workers (${c.free} cores free)`
        : "this machine";
    console.log(
      `  ${c.label}: ${where}, ${c.seconds} s from ${c.from} s${c.note ? ` (${c.note})` : ""}`,
    );
  }
  if (shared.macWaited)
    console.log(
      `  The Mac was too busy to take a chunk for ${shared.macWaited} s`,
    );
  if (shared.healed.length)
    console.log(`  The Mac reinstalled: ${shared.healed.join(", ")}`);
}
if (macNote)
  console.log(
    `  The Mac didn't help${shared?.chunks.some((c) => c.machine === "mac") ? " with the rest" : ""}: ${macNote}`,
  );
if (notes.ran.length) {
  const counts = Object.entries(tally(entries));
  console.log(
    `  Tests run: ${counts.map(([project, { executed }]) => `${label(project)} ${executed}`).join(", ")}`,
  );
  const where = { mac: " (on the Mac)", linux: " (here)" };
  for (const [project, { skipped }] of counts)
    if (skipped.length)
      console.log(
        `  Skipped in ${label(project)}: ${skipped
          .map(
            ({ name, machine }) =>
              name.replace(/^\[[^\]]*\] /, "") +
              (shared ? (where[machine] ?? "") : ""),
          )
          .join("; ")}`,
      );
}
if (notes.slowest.length) {
  console.log("\nSlowest browser tests");
  for (const { name, seconds, machine } of notes.slowest)
    console.log(`  ${seconds.toFixed(1)} s ${name}${onMac(machine)}`);
}
if (notes.flaky.length) {
  console.log(`\nNeeded their retry (flaky, please fix):`);
  for (const { name, machine } of notes.flaky)
    console.log(`  ! ${name}${onMac(machine)}`);
}
if (notes.failed.length) {
  console.log(`\nFailed:`);
  for (const { name, machine } of notes.failed)
    console.log(
      `  ✗ ${name}${machine === "mac" ? " (on the Mac; traces in test-results-mac)" : ""}`,
    );
}
if (stopped)
  console.log(
    `\nStopped early, after ${notes.failed.length} browser tests failed. This run is incomplete: other tests may fail too, and failures on the Mac may not have had their retry here.`,
  );
const failed = results.filter((r) => !r.ok);
// Saved while it ran, a change may be in some steps and not in others.
const changed =
  tree && code.take() === tree
    ? null
    : tree
      ? "The code changed while the check ran, so not every step checked the same code. Run it again."
      : "Git couldn't take a snapshot of the code, so the check can't tell whether it changed while it ran.";
// For scripts/check-supervisor.mjs, which has the last word: it says whether
// this is a pass.
writeFileSync(
  process.env.FADEN_CHECK_RESULT,
  JSON.stringify({
    complete: !stopped && !gaps.length && !changed,
    passed: `All ${results.length} checks passed${runsBrowsers ? "" : ", without any browser tests"}.`,
    ran: notes.ran.map((test) => test.name).sort(),
  }),
);
if (gaps.length)
  console.log(`\nThe browser tests are incomplete.\n${gaps.join("\n")}`);
if (changed) console.log(`\n${changed}`);
if (failed.length) {
  console.log(`\n${failed.length} of ${results.length} checks failed.`);
  process.exit(1);
}
if (changed) process.exit(1);
// Whatever may still be open, such as a connection to the Mac.
process.exit(0);
