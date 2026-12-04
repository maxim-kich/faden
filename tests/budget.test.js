import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BUDGET, measure, overBudget, staleFiles } from "../scripts/budget.mjs";
import { firstSteps } from "../scripts/first-steps.mjs";

test("the budget counts what index.html loads up front, not parts loaded on demand", (t) => {
  const dist = mkdtempSync(path.join(tmpdir(), "faden-budget-"));
  t.after(() => rmSync(dist, { recursive: true, force: true }));
  mkdirSync(path.join(dist, "assets"));
  const file = (name, size) =>
    // Random-ish text, so gzip can't shrink it to nothing.
    writeFileSync(
      path.join(dist, "assets", name),
      Array.from({ length: size }, (_, i) =>
        String.fromCharCode(33 + ((i * 7919) % 90)),
      ).join(""),
    );
  file("index-a.js", 4000);
  file("vendor-b.js", 3000);
  file("index-c.css", 2000);
  file("SourceEditor-d.js", 9000);
  writeFileSync(
    path.join(dist, "index.html"),
    `<script type="module" crossorigin src="/assets/index-a.js"></script>
     <link rel="modulepreload" crossorigin href="/assets/vendor-b.js">
     <link rel="stylesheet" crossorigin href="/assets/index-c.css">`,
  );
  const sizes = measure(dist);
  assert.deepEqual(
    sizes.files.js.map((f) => f.file),
    ["assets/index-a.js", "assets/vendor-b.js"],
  );
  assert.deepEqual(
    sizes.files.css.map((f) => f.file),
    ["assets/index-c.css"],
  );
  assert.deepEqual(
    sizes.files.lazy.map((f) => f.file),
    ["assets/SourceEditor-d.js"],
  );
  assert.equal(sizes.js, sizes.files.js[0].gzip + sizes.files.js[1].gzip);
  assert.ok(sizes.js > 0 && sizes.css > 0);
});

test("the budget fails with a message naming what grew and where the limit is", () => {
  assert.deepEqual(overBudget({ js: 1000, css: 1000 }), []);
  const problems = overBudget({ js: BUDGET.js * 1000 + 1, css: 1000 });
  assert.equal(problems.length, 1);
  assert.match(
    problems[0],
    /^Initial JS is [\d.]+ kB gzip, over its budget of [\d.]+ kB/,
  );
  assert.match(problems[0], /scripts\/budget\.mjs/);
  assert.equal(overBudget({ js: 0, css: 2000 }, { js: 1, css: 1 }).length, 1);
});

/** Runs the check's first steps without starting anything. `end` finishes a
 *  step that has started. */
function fakeSteps() {
  const started = new Map();
  const ends = new Map();
  const logged = [];
  const results = firstSteps(
    ([name, command, args]) => {
      started.set(name, [command, ...args]);
      return new Promise((resolve) =>
        ends.set(name, (ok) => resolve({ name, ok, seconds: 0 })),
      );
    },
    { log: (text) => logged.push(text) },
  );
  const end = async (name, ok = true) => {
    ends.get(name)(ok);
    await new Promise(setImmediate);
  };
  return { started, end, logged, results };
}

test("the check measures the size only after its own build has finished", async () => {
  const before = Date.now();
  const { started, end, results } = fakeSteps();
  const after = Date.now();
  // The rest runs side by side, so the check is no slower.
  assert.deepEqual([...started.keys()].sort(), [
    "Formatting",
    "Lint",
    "Types and build",
    "Unit tests",
  ]);
  await end("Formatting");
  await end("Lint");
  await end("Unit tests");
  assert.ok(!started.has("Size budget"), "measured while still building");
  await end("Types and build");
  const [command, script, since] = started.get("Size budget");
  assert.deepEqual([command, script], ["node", "scripts/budget.mjs"]);
  // It accepts only files written since the build started.
  const time = Number(since.match(/^--since=(\d+)$/)[1]);
  assert.ok(time >= before && time <= after);
  await end("Size budget", false);
  assert.deepEqual(
    (await results).map(({ name, ok }) => [name, ok]),
    [
      ["Formatting", true],
      ["Lint", true],
      ["Types and build", true],
      ["Size budget", false],
      ["Unit tests", true],
    ],
  );
});

test("the size step fails, unmeasured, when the build fails", async () => {
  const { started, end, logged, results } = fakeSteps();
  await end("Types and build", false);
  await end("Formatting");
  await end("Lint");
  await end("Unit tests");
  const size = (await results).find(({ name }) => name === "Size budget");
  assert.equal(size.ok, false);
  assert.ok(!started.has("Size budget"));
  assert.match(logged.join(), /Not measured: the build failed/);
});

test("the check leaves the size step to the first steps", () => {
  const check = readFileSync(
    new URL("../scripts/run-check.mjs", import.meta.url),
    "utf8",
  );
  assert.match(check, /await firstSteps\(/);
  assert.doesNotMatch(check, /budget\.mjs/);
});

test("the size step fails on a missing, unfinished or older build", (t) => {
  const dist = mkdtempSync(path.join(tmpdir(), "faden-budget-"));
  t.after(() => rmSync(dist, { recursive: true, force: true }));
  const since = Date.now() - 60_000;
  const budget = (...args) => {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("../scripts/budget.mjs", import.meta.url)),
        dist,
        ...args,
      ],
      { encoding: "utf8" },
    );
    return { status, output: stdout + stderr };
  };
  const fails = (result, reason) => {
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, reason);
    // No sizes, which could be taken for this build's.
    assert.doesNotMatch(result.output, /Initial load/);
  };
  const missing = /✗ No complete build to measure: .* is missing/;
  fails(budget(`--since=${since}`), missing);

  const files = [
    "assets/index-a.js",
    "assets/index-c.css",
    "assets/Lazy-d.js",
    "index.html",
  ];
  mkdirSync(path.join(dist, "assets"));
  for (const file of files) writeFileSync(path.join(dist, file), "x");
  writeFileSync(
    path.join(dist, "index.html"),
    `<script src="/first-paint.js"></script>
     <script type="module" src="/assets/index-a.js"></script>
     <link rel="stylesheet" href="/assets/index-c.css">`,
  );
  // A copy from public/ can keep its original's time, long before the build.
  writeFileSync(path.join(dist, "first-paint.js"), "x");
  utimesSync(path.join(dist, "first-paint.js"), new Date(0), new Date(0));
  // The build writes sw.js last: without it, the build isn't done.
  fails(budget(`--since=${since}`), /Not this run's build: sw\.js is missing/);
  writeFileSync(path.join(dist, "sw.js"), "x");
  assert.equal(budget(`--since=${since}`).status, 0);

  // One file left from before is enough to fail.
  const old = new Date(since - 1000);
  for (const file of [...files, "sw.js"]) {
    utimesSync(path.join(dist, file), old, old);
    assert.deepEqual(staleFiles(dist, measure(dist), since), [file]);
    utimesSync(path.join(dist, file), new Date(), new Date());
  }
  // A time that can't be read fails too, rather than accept any build.
  fails(budget("--since="), /Not this run's build/);
  // Run by hand after a build, without --since, its age doesn't matter.
  utimesSync(path.join(dist, "index.html"), old, old);
  fails(budget(`--since=${since}`), /Not this run's build: index\.html/);
  assert.equal(budget().status, 0);
});
