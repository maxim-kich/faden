# Testing and checks

Faden has four kinds of tests:

- **Unit tests** in `tests/*.test.js`, run with Node's test runner
  (`npm test`, or `node --test tests/goals.test.js` for one file).
- **Browser tests** in `tests/browser/`, run with Playwright in Chromium,
  Firefox and WebKit.
- **Desktop tests** in `tests/desktop/`, which start the real Electron app
  (`npm run build && npm run test:desktop`).
- **Static checks**: formatting (Prettier), types (`tsc -b`), the
  boundaries between core, platform and screen code (`npm run lint`), and
  the size budget.

Install the browsers once with
`npx playwright install --with-deps chromium firefox webkit`.

## Which check to run

1. **While you code:** the unit tests your change affects, and single browser
   tests in Chromium:

   ```sh
   node --test tests/goals.test.js
   npx playwright test --config playwright.web.config.ts --project=chromium goals -g "part of its title"
   ```

2. **Before you ask for review:** formatting, lint, types, the unit tests
   your change affects (or all of them), and, in Chromium, the browser spec
   files you changed or that directly test what you changed:

   ```sh
   npx prettier --check . && npm run lint && npx tsc -b && npm test
   npx playwright test --config playwright.web.config.ts --project=chromium goals
   ```

   If your change touches `desktop/`, or code the desktop app calls, also run
   `npm run build && npm run test:desktop`.

3. **Before merging:** GitHub CI runs the full suite on every push to a
   pull request. The "CI passed" check must be green on the final commit.

## What the checks run

`npm run check:quick` runs formatting, lint, types and build, and the unit
tests side by side, then the size budget on that build. Browser tests run only for the spec files it is given:

- `--affected` chooses them from the files changed since the merge base with
  `origin/main`, including uncommitted and untracked files.
- Names add spec files: `npm run check:quick -- goals settings` runs every
  spec file whose path contains `goals` or `settings`. They can be combined
  with `--affected`.
- Without either, it runs no browser tests, and says so.

Each named spec runs in all three browsers. A name that matches no spec, a
spec with no test that ran in some browser, or a forgotten `test.only` fails
the check.

`npm run check` runs everything: all browser tests in all three browsers,
and the desktop tests.

`node scripts/affected-specs.mjs` only says which specs `--affected` would
choose, and why.

`npm run hooks` installs an optional git hook that runs the quick check,
without browser tests, before every push.

### The spec map

`tests/browser/affects.mjs` maps each file in the repository to the browser
spec files a change to it can affect. Each line is a pattern and a list of
specs, `ALL`, or `NONE`; every line a file matches adds its specs.

- Every file git tracks needs a line, which a line for its folder may
  already give. A unit test fails until a new file has one.
- A file that matches no line runs every spec.
- When unsure, choose more specs, or `ALL`, never fewer.
- Docs and repository files (licenses, templates, workflows) affect no
  browser test: `NONE`.
- A line can also mark files whose change needs the desktop tests; the
  quick check then reminds you to run them.

### Rules the check enforces

- **Every test runs once.** While the static checks run, the check lists
  every browser test. Each of them must then run exactly once in each
  browser and pass or skip itself. A browser that runs no test at all fails.
- **Retries are reported.** Browser tests retry once. A test that passed on
  its retry counts as passed, and the summary names it: fix that test.
  In GitHub CI, the failed first try keeps a trace (steps, console, network)
  and its `error-context.md` even when the retry passes: they are in the
  run's `browser-results-<browser>-<shard>` artifact for 7 days. Open the
  trace with `npx playwright show-trace <trace.zip>`.
- **Broken runs stop early.** After five browser tests have failed for good,
  the check stops and names them.
- **Changed code fails.** The check notes the code when it starts and when it
  ends, uncommitted and untracked files included. If they differ, it fails:
  some steps may have checked other code.
- **One at a time.** Where `flock` is available, a check started while
  another check runs waits for its turn. Tests you start
  directly don't wait: make sure no other test run is active.

### The size budget

The check fails if the JavaScript or CSS that loads before you can start
typing grows past its limit, after gzip. The limits are at the top of
`scripts/budget.mjs`; after `npm run build`, `node scripts/budget.mjs` prints
the sizes. Anything not needed to start writing should load on demand.

### Third-party licenses

`tests/licenses.test.js` fails when a package the app ships has a license
outside `MIT`, `ISC`, `BSD-2-Clause`, `BSD-3-Clause`, `Apache-2.0`,
`BlueOak-1.0.0` and `0BSD` (an `OR` needs one allowed side, an `AND` all of
them), or when
`THIRD_PARTY_NOTICES.md` is out of date. The build fails, too, when what it
bundles differs from that list. `npm run licenses` writes it again.

## Writing browser tests

- Take `test` and `expect` from `tests/browser/test.ts`. Its `page` starts
  with one empty file, Untitled, in light mode, instead of the Welcome file.
  `startFollowingSystem` from there tests dark mode with `emulateMedia`.
  Tests of the first visit, and tests that start their own server, use
  Playwright's own `test`.
- Every test runs in Chromium, Firefox and WebKit. Skip a browser only when
  it can't do what is tested, and say why.
- Wait for the thing itself, never for a while: `expect(...)` and
  `expect.poll(...)` retry until they pass. `tests/browser/helpers.ts` has
  `animationsDone` for something that slides in, `settle` to let the app
  react, and `waitForSave` before a reload. A fixed `waitForTimeout` belongs
  only in a test that proves nothing happens for a while, with a comment.
- Keep tests cheap: start the app once and check related things in one test.
  Make a long document with an import, not by typing it.
- Close a menu or panel and wait for it to be gone (`toHaveCount(0)`) before
  opening the next.
- Tests run side by side. Don't rely on another test, on test order or on a
  fixed port.

## Settings for test runs

| Variable             | What it does                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------ |
| `FADEN_TEST_PORT`    | The port the browser tests' server uses (default 5179).                                                |
| `FADEN_TEST_WORKERS` | How many browser test workers to run. By default, one per two CPU threads, fewer when memory is short. |
| `FADEN_TEST_RETRIES` | Retries per browser test in a check (default 1).                                                       |
| `FADEN_CHECK_TESTS`  | A file, outside the checkout, to write the list of browser tests to.                                   |

## Optional: a second machine

The full check can hand part of its browser tests to a second machine, a Mac,
over ssh, so it finishes sooner. Without one, everything runs locally.

Configure it in `~/.config/faden/mac.json` (outside the repository), with the
machine's `host`, the ssh `user`, the path to the ssh `key`, and the `dir`
the check may use there (by default `~/margin-check`, a name kept from
before the rename: see `tests/kept-names.test.js`). Or set
`FADEN_MAC_HOST`, `FADEN_MAC_USER`, `FADEN_MAC_KEY` and `FADEN_MAC_DIR`,
which win over the file.
`FADEN_MAC=off` keeps one check local.

The second machine needs Remote Login (ssh) with that key, and Node. The check
installs what else it needs in that folder, runs at low priority, takes work
only while the machine has memory to spare, and hands a chunk back if the
machine gets busy or stops answering. The summary says where each chunk ran.
