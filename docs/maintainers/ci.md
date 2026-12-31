# Continuous integration

These are the only workflows, in `.github/workflows/`. All use standard
hosted runners, with every action pinned to a commit.

| Workflow              | When                                     | What                                                                                                                                                                      |
| --------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci.yml`              | Every pull request, every push to `main` | Formatting, lint, types and build, size budget, unit tests; browser tests in Chromium, Firefox and WebKit, two parts each; desktop tests on Linux under a virtual display |
| `release-desktop.yml` | A `v*` tag, or by hand                   | Unit and desktop tests, then packages on Linux, macOS and Windows; a tag also gets a draft release                                                                        |
| `deploy-web.yml`      | By hand, on `main`                       | Deploys the web app and tags its version                                                                                                                                  |
| `simulation.yml`      | By hand, for any branch                  | Long runs of the sync simulation, in 15 parts; the summary lists the bad runs                                                                                             |

## Permissions and secrets

- Every workflow starts with read-only `contents` permission. Only the job
  that creates a draft release, and the deploy job, can write, and only to
  the repository's contents (tags and releases).
- `ci.yml` and `simulation.yml` use no secrets, so pull requests from forks
  run the first safely, and the second may run any branch.
- The deploy job runs in the `production` environment, which holds
  `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Set the environment to
  require a maintainer's approval and to allow only `main`. Pull requests
  can't start the deploy workflow, so they never see these secrets.
- Whether a pull request from a first-time contributor runs its workflows
  at once or waits for a maintainer's approval is a repository setting
  (Settings → Actions → General).

## Only in a public repository

Every job has `if: ${{ !github.event.repository.private }}`. In a private
copy of the repository, a run is still listed, but all its jobs are skipped,
and skipped jobs use no runner minutes.

## The long sync simulation

`npm test` does a few thousand runs of `tests/sync-sim.js`. A change to the
rules in `src/sync/` needs many more. Start **Long sync simulation** from the
Actions tab, or:

```sh
gh workflow run simulation.yml -f branch=my-branch -f runs=300000
```

The run's summary says for each part which commit it tried, which runs, and
the numbers of the bad ones. `node tests/sync-sim.js 1 <number>` does one of
them again. `-f first=300000` goes on where an earlier one ended.

## CI compared with the local check

CI passes the same options to each test run as `npm run check`: browser
tests with one retry and `--forbid-only`, desktop tests with
`--forbid-only`. What differs, and why:

- **No early stop.** The local check stops after five failures to save time;
  CI runs every test and reports all failures.
- **No test accounting.** The local check also fails when a listed test
  didn't run exactly once in each browser, or a browser ran none. CI relies
  on Playwright's own exit code, which fails on a failed test, a forgotten
  `test.only` and a run that finds no tests, but not on a test that was
  silently left out. Run `npm run check` before merging.
- **No check that the code stayed the same.** CI runs on a fresh checkout
  that nothing changes during the run.
- **Desktop tests on Linux only** for pull requests. The release workflow
  runs them on macOS and Windows too.
