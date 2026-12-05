// The CI check before a deploy, against stand-in answers from GitHub's API.
// Nothing here reaches GitHub.
import test from "node:test";
import assert from "node:assert/strict";
import { ciGate, repositoryOf } from "../scripts/ci-gate.mjs";

const COMMIT = "a".repeat(40);
const REPO = "owner/project";

/** A fetch() that answers from `answers` by path, and notes each call. */
function github({ runs = [], checks = [], status = 200, headers = {} } = {}) {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url: new URL(url), options });
    const path = new URL(url).pathname;
    const body = path.endsWith("/actions/runs")
      ? { workflow_runs: runs }
      : { check_runs: checks };
    return {
      status,
      headers: new Headers(headers),
      json: async () => body,
    };
  };
  return { fetch, calls };
}
const ciRun = {
  name: "CI",
  path: ".github/workflows/ci.yml",
  head_sha: COMMIT,
  check_suite_id: 7,
};
const check = (status, conclusion, suite = 7) => ({
  name: "CI passed",
  status,
  conclusion,
  check_suite: { id: suite },
});
const gate = (answers, options = {}) =>
  ciGate({
    repository: REPO,
    commit: COMMIT,
    api: "https://api.example",
    ...answers,
    ...options,
  });

test("a successful CI passed check of the CI workflow on this commit lets the deploy go on", async () => {
  const { fetch, calls } = github({
    runs: [ciRun],
    checks: [check("completed", "success")],
  });
  await gate({ fetch });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url.searchParams.get("head_sha"), COMMIT);
  assert.equal(
    calls[1].url.pathname,
    `/repos/${REPO}/commits/${COMMIT}/check-runs`,
  );
  assert.equal(calls[1].url.searchParams.get("check_name"), "CI passed");
  assert.equal(calls[0].options.headers.Authorization, undefined);
  // A re-run that passed counts, beside one that failed.
  await gate(
    github({
      runs: [ciRun, { ...ciRun, check_suite_id: 8 }],
      checks: [check("completed", "failure", 8), check("completed", "success")],
    }),
  );
});

test("each way CI hasn't passed stops the deploy, saying which", async () => {
  for (const [what, answers, says] of [
    [
      "missing",
      { runs: [ciRun], checks: [] },
      /CI hasn't run on commit aaaaaaaaaaaa/,
    ],
    [
      "running",
      { runs: [ciRun], checks: [check("in_progress", null)] },
      /still running/,
    ],
    [
      "queued",
      { runs: [ciRun], checks: [check("queued", null)] },
      /still running/,
    ],
    [
      "skipped",
      { runs: [ciRun], checks: [check("completed", "skipped")] },
      /CI was skipped/,
    ],
    [
      "failed",
      { runs: [ciRun], checks: [check("completed", "failure")] },
      /didn't pass .*failure/,
    ],
    [
      "cancelled",
      { runs: [ciRun], checks: [check("completed", "cancelled")] },
      /didn't pass .*cancelled/,
    ],
    // A check of the same name from another workflow doesn't count.
    [
      "another workflow",
      {
        runs: [
          {
            ...ciRun,
            name: "Deploy web app",
            path: ".github/workflows/deploy-web.yml",
          },
        ],
        checks: [check("completed", "success")],
      },
      /hasn't run/,
    ],
    [
      "another commit's run",
      {
        runs: [{ ...ciRun, head_sha: "b".repeat(40) }],
        checks: [check("completed", "success")],
      },
      /hasn't run/,
    ],
  ])
    await assert.rejects(gate(github(answers)), says, what);
});

test("reviewer's case: another workflow file named CI, with a CI passed job, doesn't count", async () => {
  const copy = {
    ...ciRun,
    path: ".github/workflows/other.yml",
    check_suite_id: 9,
  };
  await assert.rejects(
    gate(github({ runs: [copy], checks: [check("completed", "success", 9)] })),
    /CI hasn't run on commit .*\.github\/workflows\/ci\.yml/,
  );
  // The real one passing beside it does.
  await gate(
    github({
      runs: [copy, ciRun],
      checks: [check("completed", "success", 9), check("completed", "success")],
    }),
  );
});

test("reviewer's case: GitHub's secondary limit, with or without a reset time, is said plainly", async () => {
  for (const [status, headers, says] of [
    [403, { "retry-after": "60" }, /used up for 60 seconds/],
    [429, { "retry-after": "5" }, /used up for 5 seconds/],
    [429, {}, /used up for now/],
    [403, { "x-ratelimit-remaining": "0" }, /used up for now/],
  ])
    await assert.rejects(gate(github({ status, headers })), says);
  // A 403 that isn't a limit is a refusal, said as such.
  await assert.rejects(gate(github({ status: 403 })), /GitHub answered 403/);
});

test("GitHub's limit on calls without a token is said plainly", async () => {
  const limited = github({
    status: 403,
    headers: {
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset": String(Date.UTC(2026, 11, 5, 14, 30) / 1000),
    },
  });
  await assert.rejects(
    gate(limited),
    /limit on calls without a token is used up until 14:30 UTC.*Set GITHUB_TOKEN, or wait/,
  );
  const withToken = github({
    status: 429,
    headers: { "x-ratelimit-remaining": "0" },
  });
  await assert.rejects(
    gate(withToken, { token: "t" }),
    /limit on calls is used up.*Wait/,
  );
  await assert.rejects(gate(github({ status: 404 })), /GitHub answered 404/);
  await assert.rejects(
    gate({
      fetch: async () => {
        throw new Error("offline");
      },
    }),
    /GitHub didn't answer/,
  );
});

test("a token is sent when there is one, and never shown", async () => {
  const token = "ghs_madeUpToken";
  const { fetch, calls } = github({
    runs: [ciRun],
    checks: [check("completed", "failure")],
  });
  const error = await gate({ fetch }, { token }).catch((e) => e);
  assert.equal(calls[0].options.headers.Authorization, `Bearer ${token}`);
  assert.ok(!error.message.includes(token));
});

test("the repository is read from the remote's address", () => {
  for (const url of [
    "https://github.com/owner/project.git",
    "https://github.com/owner/project",
    "https://x-access-token:abc@github.com/owner/project.git",
    "git@github.com:owner/project.git",
    "ssh://git@github.com/owner/project.git\n",
  ])
    assert.equal(repositoryOf(url), REPO, url);
  assert.equal(repositoryOf("https://example.com/owner/project.git"), null);
});
