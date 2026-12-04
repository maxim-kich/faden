// A Playwright reporter for `npm run check`: adds a line to the file
// FADEN_CHECK_REPORT names, with the tests that needed their retry, the
// tests that failed, the slowest tests, every test that ran and those that
// passed, for the check's summary. FADEN_CHECK_MACHINE names the machine
// that ran them, when the check shares them with a Mac; each test that
// failed for good is then also printed at once, so that scripts/
// mac-share.mjs can stop both machines.
//
// With `--list`, FADEN_CHECK_LIST names a file for every test the run
// would have: what the checkout expects to run (scripts/test-accounting.mjs).
import { appendFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const relative = (file) =>
  path.relative(process.cwd(), file).replaceAll(path.sep, "/");

/** A test as the check knows it, the same on every machine. */
function describe(test) {
  let file = test.parent;
  while (file.type !== "file") file = file.parent;
  const project = test.parent.project()?.name;
  return {
    // Playwright's own id, the same on every machine. Names are only for
    // people: two tests can share one.
    id: test.id,
    project,
    spec: relative(file.location.file),
    at: { file: relative(test.location.file), line: test.location.line },
    name: `[${project}] ${path.basename(test.location.file)}:${test.location.line} › ${test.title}`,
  };
}

export default class CheckReporter {
  tests = new Map();
  errors = 0;
  onBegin(config, suite) {
    this.maxFailures = config.maxFailures;
    const list = process.env.FADEN_CHECK_LIST;
    if (list)
      writeFileSync(list, JSON.stringify(suite.allTests().map(describe)));
  }
  onTestEnd(test, result) {
    const entry = this.tests.get(test) ?? { ...describe(test), seconds: 0 };
    entry.seconds += result.duration / 1000;
    // Stopped while it ran, or never started (after another test failed):
    // whatever its earlier attempt was, there is no result. A test that
    // skips itself has one, but wasn't executed.
    entry.finished =
      result.status !== "interrupted" &&
      (result.status !== "skipped" || test.expectedStatus === "skipped");
    // Playwright calls a test that failed and then skipped itself on its
    // retry flaky, as if it had passed: it never did.
    const last = test.results.at(-1);
    entry.outcome =
      test.outcome() === "flaky" && last?.status === "skipped"
        ? "unexpected"
        : test.outcome();
    entry.skipped = entry.outcome === "skipped";
    // Failed for good only after its retries, which is also how Playwright
    // counts for --max-failures.
    entry.final =
      entry.finished &&
      entry.outcome === "unexpected" &&
      test.results.length > test.retries;
    this.tests.set(test, entry);
    if (entry.final && process.env.FADEN_CHECK_MACHINE)
      process.stdout.write(
        `faden-check-failed: ${JSON.stringify({ id: entry.id, name: entry.name })}\n`,
      );
  }
  /** Errors outside any test. */
  onError() {
    this.errors++;
  }
  onEnd({ status }) {
    const file = process.env.FADEN_CHECK_REPORT;
    // A listing runs nothing to report.
    if (!file || process.env.FADEN_CHECK_LIST) return;
    const machine = process.env.FADEN_CHECK_MACHINE;
    const tests = [...this.tests.values()];
    const list = (keep) =>
      tests.filter(keep).map(({ id, project, name, spec, at, skipped }) => ({
        ...{ id, project, name, spec, at, skipped },
      }));
    // Stopped early, some tests that failed once haven't had their retry.
    const stopped =
      status === "interrupted" ||
      (this.maxFailures > 0 && list((t) => t.final).length >= this.maxFailures);
    appendFileSync(
      file,
      JSON.stringify({
        machine,
        flaky: list((t) => t.outcome === "flaky"),
        failed: list((t) => (stopped ? t.final : t.outcome === "unexpected")),
        ran: list(
          (t) =>
            t.finished && (!stopped || t.final || t.outcome !== "unexpected"),
        ),
        // Skipped tests aren't among these.
        passed: list(
          (t) =>
            t.finished && (t.outcome === "expected" || t.outcome === "flaky"),
        ).map((t) => t.id),
        errors: this.errors,
        slowest: tests
          .sort((a, b) => b.seconds - a.seconds)
          .slice(0, 5)
          .map(({ name, seconds }) => ({ name, seconds, machine })),
      }) + "\n",
    );
  }
  printsToStdio() {
    return false;
  }
}
