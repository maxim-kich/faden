// The steps `npm run check` runs before the browser tests, full or quick.
// They run side by side, except the size budget: it waits for the build, so
// it measures what this run built and never a build left in dist/.

/**
 * Starts the steps with `run`, which takes [name, command, args] and
 * resolves with { name, ok, seconds }. Resolves with every step's result.
 * `log` gets the reason when the size budget can't be measured.
 */
export function firstSteps(run, { log = console.log } = {}) {
  // The build hasn't started yet, so everything it writes is newer.
  const since = Date.now();
  const build = run(["Types and build", "npm", ["run", "build"]]);
  const size = build.then(({ ok }) => {
    const name = "Size budget";
    // The size limits live in scripts/budget.mjs, which also fails when
    // dist/ is missing or not from this build.
    if (ok)
      return run([name, "node", ["scripts/budget.mjs", `--since=${since}`]]);
    log(`\n▶ ${name}\nNot measured: the build failed.`);
    return { name, ok: false, seconds: 0 };
  });
  return Promise.all([
    run(["Formatting", "npx", ["prettier", "--check", "."]]),
    run(["Lint", "npm", ["run", "lint"]]),
    build,
    size,
    run(["Unit tests", "npm", ["test"]]),
  ]);
}
