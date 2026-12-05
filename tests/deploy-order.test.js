// The order of a deploy and what each failure does, with every step a
// stand-in that notes when it ran. Nothing here runs Wrangler, git or a
// request.
import test from "node:test";
import assert from "node:assert/strict";
import {
  finalOutcome,
  liveDeployment,
  liveStep,
  OUTCOME,
  outcomeText,
  stagingStep,
  succeeded,
  summary,
} from "../scripts/deploy-order.mjs";
import { redact } from "../scripts/secrets.mjs";
import { formatDecision } from "../scripts/stored-formats.mjs";

const COMMIT = "a".repeat(40);
const BEFORE = "b".repeat(40);
const STAMP = "0123456789abcdef";
const DIGEST = "f".repeat(64);
const OLD_STAMP = "1111111111111111";
const TARGET = "11111111-2222-3333-4444-555555555555";
const NEW = "99999999-2222-3333-4444-555555555555";
const fail = (message) => () => {
  throw new Error(message);
};

/**
 * Stand-in steps, all fine unless `change` says otherwise: an answer, or a
 * function of what the step is given. `calls` lists each step as it runs.
 */
function stand(change = {}) {
  const calls = [];
  const note =
    (name, answer) =>
    async (...given) => {
      calls.push(
        [name, ...given.map((g) => (typeof g === "object" ? "{…}" : g))].join(
          " ",
        ),
      );
      return typeof answer === "function" ? answer(...given) : answer;
    };
  const defaults = {
    preflight: [],
    checkout: { commit: COMMIT },
    ciGate: undefined,
    version: "0.1.9",
    build: { stamp: STAMP, digest: DIGEST },
    readBuild: { version: "0.1.9", stamp: STAMP, digest: DIGEST },
    tagFree: undefined,
    compare: [],
    stagingNow: { ok: true },
    livePage: { version: "0.1.8", commit: BEFORE, stamp: OLD_STAMP },
    formats: () => ({ workspace: 1 }),
    decide: ({ live, next }) =>
      formatDecision({ live, next, acknowledged: false }),
    liveVerified: { ok: true, text: "What is live ended a deploy as verified" },
    liveDeployment: { state: "one", versionId: TARGET },
    tag: "tagged",
    publishing: undefined,
    publish: 0,
    check: { ok: true },
    rollback: 0,
    confirmRollback: { ok: true },
  };
  const steps = {};
  for (const [name, answer] of Object.entries({ ...defaults, ...change }))
    steps[name] = note(name, answer);
  return { steps, calls };
}
const names = (calls) => calls.map((c) => c.split(" ")[0]);
const quiet = { log: () => {} };

test("the staging step runs in order, and publishes only after every check", async () => {
  const { steps, calls } = stand();
  const record = await stagingStep(steps, quiet);
  assert.deepEqual(calls, [
    "preflight staging",
    "checkout",
    `ciGate ${COMMIT}`,
    `version ${COMMIT}`,
    // The tag is checked before the build.
    `tagFree 0.1.9 ${COMMIT}`,
    `build ${COMMIT} 0.1.9`,
    "compare {…}",
    `publish staging 0.1.9 ${COMMIT} ${STAMP}`,
    "check staging {…}",
  ]);
  assert.equal(record.outcome, OUTCOME.stagingChecked);
  assert.deepEqual(
    [record.version, record.commit, record.stamp, record.digest],
    ["0.1.9", COMMIT, STAMP, DIGEST],
  );
  assert.equal(succeeded(record), true);
  assert.equal(
    outcomeText(record, { stagingAddress: "https://staging.example" }),
    `Staging is at https://staging.example and runs web-0.1.9 (commit ${COMMIT}). Try it, then approve the Live job.`,
  );
});

test("the staging step stops before publishing on each failed check, and never tags", async () => {
  for (const [what, change, says] of [
    ["a preflight STOP", { preflight: ["dns"] }, /\(staging\): dns/],
    [
      "a checkout that may not be deployed",
      { checkout: fail("has changes") },
      /has changes/,
    ],
    [
      "CI that hasn't passed",
      { ciGate: fail("CI is still running") },
      /still running/,
    ],
    ["a failed build", { build: fail("The build failed") }, /build failed/],
    [
      "the tag on another commit",
      { tagFree: fail("already on another commit") },
      /another commit/,
    ],
  ]) {
    const { steps, calls } = stand(change);
    const record = await stagingStep(steps, quiet);
    assert.equal(record.outcome, OUTCOME.stopped, what);
    assert.match(record.reason, says);
    assert.ok(!names(calls).includes("publish"), what);
    assert.ok(!names(calls).includes("tag"));
  }
});

test("staging that fails to publish or fails its check stops", async () => {
  for (const [change, staging] of [
    [{ publish: 1 }, "publish failed"],
    [{ publish: fail("spawn") }, "publish failed"],
    [{ check: { ok: false } }, "failed its check"],
    [{ check: fail("network") }, "failed its check"],
  ]) {
    const record = await stagingStep(stand(change).steps, quiet);
    assert.equal(record.outcome, OUTCOME.stopped);
    assert.equal(record.staging, staging);
    assert.equal(succeeded(record), false);
  }
});

test("what the staging step finds about the live site is said, not decided: a format change can be tried on staging", async () => {
  const { steps, calls } = stand({
    compare: ["The stored format changes (workspace 1 → 2)."],
  });
  const record = await stagingStep(steps, quiet);
  assert.equal(record.outcome, OUTCOME.stagingChecked);
  assert.ok(names(calls).includes("publish"));
  assert.match(summary(record), /- The stored format changes/);
});

const LIVE = [
  "preflight live",
  "checkout",
  `readBuild ${COMMIT}`,
  "stagingNow {…}",
  "livePage",
  `formats ${BEFORE}`,
  `formats ${COMMIT}`,
  "decide {…}",
  "liveDeployment",
  "liveVerified {…}",
  `tag 0.1.9 ${COMMIT}`,
  "publishing {…}",
  `publish live 0.1.9 ${COMMIT} ${STAMP}`,
  "check live {…}",
];

test("the live step runs in order: checks, the version to go back to, the tag, then the live site", async () => {
  const { steps, calls } = stand();
  const record = await liveStep(steps, quiet);
  assert.deepEqual(calls, LIVE);
  assert.equal(record.outcome, OUTCOME.verified);
  assert.equal(record.target, TARGET);
  assert.equal(record.tag, "tagged");
  assert.equal(record.live, "passed its check");
  assert.equal(succeeded(record), true);
  // Nothing is published before every check before it has passed.
  const at = (step) => calls.indexOf(step);
  assert.ok(at("stagingNow {…}") < at(`tag 0.1.9 ${COMMIT}`));
  assert.ok(at("liveDeployment") < at(`tag 0.1.9 ${COMMIT}`));
  assert.ok(
    at(`tag 0.1.9 ${COMMIT}`) < at(`publish live 0.1.9 ${COMMIT} ${STAMP}`),
  );
});

const refusals = [
  ["a preflight STOP", { preflight: ["domain"] }, /\(live site\): domain/],
  [
    "a checkout that may not be deployed",
    { checkout: fail("has changes") },
    /has changes/,
  ],
  [
    "another build than staging's",
    { readBuild: fail("The build in dist/ is x, not y") },
    /not y/,
  ],
  [
    "staging that no longer serves this build or passes",
    { stagingNow: { ok: false } },
    /Staging doesn't serve this commit and build/,
  ],
  ["staging unreadable", { stagingNow: fail("network") }, /network/],
  ["a live page that names no version", { livePage: null }, /couldn't be read/],
  [
    "a version older than the live one",
    { livePage: { version: "0.1.10", commit: BEFORE } },
    /older than the live 0\.1\.10/,
  ],
  [
    "a stored-format change, not intended",
    { formats: (c) => ({ workspace: c === COMMIT ? 2 : 1 }) },
    /stored format changes \(workspace 1 → 2\)/,
  ],
  [
    "no live version to go back to",
    { liveDeployment: { state: "none" } },
    /nothing to go back to/,
  ],
  [
    "two live versions at once",
    { liveDeployment: { state: "split" } },
    /two versions at once/,
  ],
  [
    "Cloudflare unreadable",
    { liveDeployment: fail("needs Account · Workers Scripts · Read") },
    /Workers Scripts · Read/,
  ],
  [
    "a tag that can't be pushed",
    { tag: fail("Could not push") },
    /tag couldn't be made: Could not push/,
  ],
];
for (const [what, change, says] of refusals)
  test(`the live step stops before publishing: ${what}`, async () => {
    const { steps, calls } = stand(change);
    const record = await liveStep(steps, quiet);
    assert.equal(record.outcome, OUTCOME.stopped);
    assert.match(record.reason, says);
    assert.ok(!names(calls).includes("publish"), calls.join("\n"));
    assert.match(outcomeText(record), /The live site wasn't touched\./);
  });

test("the same version and commit again is a deploy, and its tag counts as made", async () => {
  const { steps, calls } = stand({
    livePage: { version: "0.1.9", commit: COMMIT },
    tag: "already",
  });
  const record = await liveStep(steps, quiet);
  assert.equal(record.outcome, OUTCOME.verified);
  assert.equal(record.tag, "already");
  assert.ok(calls.includes(`publish live 0.1.9 ${COMMIT} ${STAMP}`));
  assert.match(summary(record), /web-0\.1\.9, already on this commit/);
});

test("a failed live check goes back to exactly the version noted before publishing", async () => {
  let published = false;
  const { steps, calls } = stand({
    publish: () => {
      published = true;
      return 0;
    },
    // Cloudflare's latest deployment is the new version by now.
    liveDeployment: () => ({
      state: "one",
      versionId: published ? NEW : TARGET,
    }),
    check: { ok: false },
  });
  const record = await liveStep(steps, quiet);
  assert.equal(record.outcome, OUTCOME.rolledBack);
  assert.deepEqual(calls.slice(LIVE.length), [
    `rollback ${TARGET} Rolled back: web-0.1.9 failed its live check`,
    "confirmRollback {…}",
  ]);
  assert.equal(record.live, "failed its check");
  assert.equal(record.tag, "tagged");
  assert.match(
    outcomeText(record),
    new RegExp(`back on 0\\.1\\.8 \\(Cloudflare version ${TARGET}\\)`),
  );
});

test("a live publish that fails is always set back to the version noted: a read of the deployment could be stale", async () => {
  for (const after of [
    // What a stale read would show: the version noted, unchanged.
    { state: "one", versionId: TARGET },
    { state: "one", versionId: NEW },
    { state: "split" },
  ]) {
    let published = false;
    const { steps, calls } = stand({
      publish: () => {
        published = true;
        return 1;
      },
      liveDeployment: () =>
        published ? after : { state: "one", versionId: TARGET },
    });
    const record = await liveStep(steps, quiet);
    assert.equal(record.outcome, OUTCOME.publishFailed, JSON.stringify(after));
    assert.equal(record.live, "publish failed");
    assert.ok(
      calls.includes(
        `rollback ${TARGET} Set back: publishing web-0.1.9 failed`,
      ),
    );
    assert.ok(!names(calls).includes("check"));
    assert.match(outcomeText(record), /set back to the version noted, 0\.1\.8/);
  }
  // Setting back that fails is said as such.
  const failing = await liveStep(
    stand({ publish: 1, rollback: 1 }).steps,
    quiet,
  );
  assert.equal(failing.outcome, OUTCOME.rollbackFailed);
});

test("reviewer's case: a rollback is confirmed with the version, commit and build it went back to", async () => {
  const { steps } = stand({
    livePage: { version: "0.1.8", commit: BEFORE, stamp: "1111111111111111" },
    check: { ok: false },
  });
  const given = [];
  steps.confirmRollback = async (what) => {
    given.push(what);
    return { ok: true };
  };
  await liveStep(steps, quiet);
  assert.deepEqual(given, [
    { versionId: TARGET, commit: BEFORE, stamp: "1111111111111111" },
  ]);
});

test("reviewer's case: what is live isn't taken as the version to go back to unless it was verified, or accepted", async () => {
  // A stopped deploy left its candidate live; a later run must not adopt it.
  const { steps, calls } = stand({
    liveVerified: {
      ok: false,
      text: "What is live, web-0.1.8, isn't shown to have ended a deploy as verified",
    },
  });
  const record = await liveStep(steps, quiet);
  assert.equal(record.outcome, OUTCOME.stopped);
  assert.match(record.reason, /isn't shown to have ended a deploy as verified/);
  assert.ok(!names(calls).includes("tag"));
  assert.ok(!names(calls).includes("publish"));
  // Accepted on purpose: no evidence asked, and the summary says so.
  const accepted = stand({ liveVerified: fail("must not be asked") });
  const done = await liveStep(accepted.steps, { ...quiet, acceptLive: true });
  assert.equal(done.outcome, OUTCOME.verified);
  assert.ok(!names(accepted.calls).includes("liveVerified"));
  // It names exactly what it accepts.
  assert.match(
    summary(done),
    new RegExp(
      `Accepted on purpose as the version to go back to, without evidence that it was verified: Cloudflare version ${TARGET}, web-0\\.1\\.8, commit ${BEFORE}, build ${OLD_STAMP}`,
    ),
  );
  // Only one version at 100 % can be accepted, and only one it can name.
  for (const change of [
    { liveDeployment: { state: "split" } },
    { livePage: { version: "0.1.8", commit: BEFORE } },
  ]) {
    const refused = await liveStep(stand(change).steps, {
      ...quiet,
      acceptLive: true,
    });
    assert.equal(refused.outcome, OUTCOME.stopped, JSON.stringify(change));
  }
});

test("reviewer's case: the start of publishing is written down before the first write to the live site", async () => {
  const { steps, calls } = stand();
  const seen = [];
  steps.publishing = async (record) => {
    calls.push("publishing");
    seen.push({ target: record.target, before: record.before });
  };
  await liveStep(steps, quiet);
  assert.ok(
    calls.indexOf("publishing") <
      calls.indexOf(`publish live 0.1.9 ${COMMIT} ${STAMP}`),
  );
  assert.deepEqual(seen, [
    {
      target: TARGET,
      before: { version: "0.1.8", commit: BEFORE, stamp: OLD_STAMP },
    },
  ]);
  // Not written down: nothing is published.
  const cannot = stand({ publishing: fail("no outputs file") });
  const record = await liveStep(cannot.steps, quiet);
  assert.equal(record.outcome, OUTCOME.stopped);
  assert.ok(!names(cannot.calls).includes("publish"));
});

test("a rollback is tried twice, then the run says so and how to go back by hand", async () => {
  for (const change of [
    { rollback: 1 },
    { rollback: fail("Wrangler crashed") },
    { confirmRollback: { ok: false } },
    { confirmRollback: fail("network") },
  ]) {
    const { steps, calls } = stand({ check: { ok: false }, ...change });
    const record = await liveStep(steps, quiet);
    assert.equal(record.outcome, OUTCOME.rollbackFailed);
    assert.equal(names(calls).filter((n) => n === "rollback").length, 2);
    assert.match(
      outcomeText(record),
      /THE LIVE SITE MAY STILL RUN web-0\.1\.9/,
    );
    assert.match(
      outcomeText(record),
      new RegExp(`npx wrangler rollback ${TARGET} --message`),
    );
  }
  let tries = 0;
  const second = stand({
    check: { ok: false },
    rollback: () => (++tries === 1 ? 1 : 0),
  });
  assert.equal(
    (await liveStep(second.steps, quiet)).outcome,
    OUTCOME.rolledBack,
  );
});

test("option A: a stored-format change goes live only when intended, and a failed check still rolls back, with a warning", async () => {
  const formats = (commit) => ({ workspace: commit === COMMIT ? 2 : 1 });
  const decide = ({ live, next }) =>
    formatDecision({ live, next, acknowledged: true });
  const good = await liveStep(stand({ formats, decide }).steps, quiet);
  assert.equal(good.outcome, OUTCOME.verified);
  assert.deepEqual(good.notes, []);
  const { steps, calls } = stand({ formats, decide, check: { ok: false } });
  const back = await liveStep(steps, quiet);
  assert.equal(back.outcome, OUTCOME.rolledBack);
  assert.ok(names(calls).includes("rollback"));
  assert.match(summary(back), /saved by a newer version/);
});

test("a first deploy has nothing to compare with or go back to, and says so", async () => {
  const none = { liveDeployment: { state: "none" } };
  const good = stand(none);
  const record = await liveStep(good.steps, { ...quiet, firstDeploy: true });
  assert.equal(record.outcome, OUTCOME.verified);
  assert.ok(!names(good.calls).includes("livePage"));
  assert.match(record.notes[0], /no earlier version/);
  const bad = await liveStep(stand({ ...none, check: { ok: false } }).steps, {
    ...quiet,
    firstDeploy: true,
  });
  assert.equal(bad.outcome, OUTCOME.nothingToRollBackTo);
  assert.match(outcomeText(bad), /Take the address off the Worker/);
  const unpublished = await liveStep(stand({ ...none, publish: 1 }).steps, {
    ...quiet,
    firstDeploy: true,
  });
  assert.equal(unpublished.outcome, OUTCOME.publishFailed);
  // With a version live, it is not a first deploy.
  const refused = await liveStep(stand().steps, {
    ...quiet,
    firstDeploy: true,
  });
  assert.equal(refused.outcome, OUTCOME.stopped);
  assert.match(refused.reason, /isn't a first deploy/);
  // Reviewer's case: a first try that uploaded the Worker, and so made a
  // deployment, before its address could be attached: --worker-is-ours
  // goes on, with nothing to go back to.
  const retried = stand({ liveDeployment: { state: "one", versionId: NEW } });
  const again = await liveStep(retried.steps, {
    ...quiet,
    firstDeploy: true,
    workerIsOurs: true,
  });
  assert.equal(again.outcome, OUTCOME.verified);
  assert.equal(again.target, undefined);
});

test("the summaries name the outcome, the version, the build, the tag and what was live before", async () => {
  const back = summary(
    await liveStep(stand({ check: { ok: false } }).steps, quiet),
  );
  assert.match(back, /^## Live site: ROLLED BACK\n/);
  assert.match(back, /\| Version \| 0\.1\.9 \|/);
  assert.match(back, new RegExp(`\\| Build \\| \`${STAMP}\` \\|`));
  assert.match(back, /\| Tag \| web-0\.1\.9, pushed \|/);
  assert.match(
    back,
    new RegExp(
      `\\| Live before \\| 0\\.1\\.8 \\(\`${BEFORE}\`\\), Cloudflare version \`${TARGET}\` \\|`,
    ),
  );
  assert.match(back, /\| Live \| failed its check \|/);
  const stopped = summary(
    await liveStep(stand({ stagingNow: { ok: false } }).steps, quiet),
  );
  assert.match(stopped, /STOPPED BEFORE LIVE/);
  assert.match(stopped, /\| Tag \| not made \|/);
  assert.match(stopped, /\| Live \| not touched \|/);
  const staged = summary(await stagingStep(stand().steps, quiet));
  assert.match(staged, /^## Staging: STAGING CHECKED\n/);
  assert.match(staged, /\| Staging \| passed its check \|/);
});

test("the run's one outcome line rests on the tag, not on the Live job's outputs", () => {
  const base = { staging: OUTCOME.stagingChecked, version: "0.1.9" };
  // A final outcome from after publishing stands.
  assert.deepEqual(
    finalOutcome({ ...base, live: OUTCOME.verified, tag: "present" }),
    {
      ok: true,
      line: "VERIFIED: the live site runs web-0.1.9 and passed its check.",
    },
  );
  for (const live of [
    OUTCOME.rolledBack,
    OUTCOME.rollbackFailed,
    OUTCOME.publishFailed,
  ]) {
    const result = finalOutcome({ ...base, live, tag: "present" });
    assert.equal(result.ok, false);
    assert.match(result.line, new RegExp(`^${live}: see the Live job`));
  }
  // Reviewer's case: the Live job's outputs entirely absent (a lost
  // runner), and the tag present: unknown.
  const lost = finalOutcome({ ...base, tag: "present" });
  assert.equal(lost.ok, false);
  assert.equal(lost.unknown, true);
  assert.match(lost.line, /^UNKNOWN: the live site may run web-0\.1\.9\./);
  assert.match(lost.line, /its log names it before the tag was pushed/);
  // With the target, when it arrived: the command.
  assert.match(
    finalOutcome({
      ...base,
      tag: "present",
      target: TARGET,
      targetVersion: "0.1.8",
      found: "The live site serves web-0.1.9.",
    }).line,
    new RegExp(
      `The live site serves web-0\\.1\\.9\\. To go back by hand to the version that was live before, web-0\\.1\\.8: npx wrangler rollback ${TARGET}`,
    ),
  );
  // Whatever the Live job wrote before publishing: STOPPED BEFORE LIVE with
  // the tag present is unknown too.
  assert.match(
    finalOutcome({ ...base, live: OUTCOME.stopped, tag: "present" }).line,
    /^UNKNOWN:/,
  );
  // The tag unreadable: unknown, never "untouched".
  assert.match(finalOutcome({ ...base, tag: "unknown" }).line, /^UNKNOWN:/);
  // Reviewer's case: outputs absent and the tag absent: untouched.
  const untouched = finalOutcome({ ...base, tag: "absent" });
  assert.equal(untouched.ok, false);
  assert.match(
    untouched.line,
    /^STOPPED BEFORE LIVE: the Live job didn't publish .* the live site wasn't touched/,
  );
  // Staging didn't pass, and no tag.
  assert.match(
    finalOutcome({ ...base, staging: OUTCOME.stopped, tag: "absent" }).line,
    /^STOPPED BEFORE LIVE: staging didn't pass/,
  );
  // Reviewer's case: a rerun with the tag from before, the Live job never
  // started in this attempt: unknown, not untouched and not a publish of
  // this attempt.
  for (const staging of [OUTCOME.stagingChecked, OUTCOME.stopped]) {
    const rerun = finalOutcome({ ...base, staging, tag: "present" });
    assert.match(rerun.line, /^UNKNOWN:/);
    assert.match(
      rerun.line,
      /in this run, or in an earlier attempt or run on this commit/,
    );
  }
});

test("what runs live is read from the latest deployment", () => {
  const at = (date, versions) => ({ created_on: date, versions });
  const one = (id) => [{ version_id: id, percentage: 100 }];
  assert.deepEqual(liveDeployment(null), { state: "none" });
  assert.deepEqual(liveDeployment([]), { state: "none" });
  assert.deepEqual(
    liveDeployment([
      at("2026-12-01T00:00:00Z", one(NEW)),
      at("2026-12-05T00:00:00Z", one(TARGET)),
    ]),
    { state: "one", versionId: TARGET },
  );
  assert.deepEqual(
    liveDeployment([
      at("2026-12-05T00:00:00Z", [
        { version_id: TARGET, percentage: 90 },
        { version_id: NEW, percentage: 10 },
      ]),
    ]),
    { state: "split" },
  );
  // An ID that isn't one is never taken (or printed).
  assert.deepEqual(
    liveDeployment([at("2026-12-05T00:00:00Z", one("x; rm -rf /"))]),
    { state: "split" },
  );
});

test("an error carrying a secret is summed up without it once filtered", async () => {
  const token = "made-up-deploy-token-123";
  const record = await liveStep(
    stand({ liveDeployment: fail(`Cloudflare said: ${token}`) }).steps,
    quiet,
  );
  assert.match(redact(summary(record), [token]), /Cloudflare said: \[hidden\]/);
});

test("reviewer's case: the real Outcome script, with no Live outputs at all, against a remote that has the tag", async (t) => {
  const { execFileSync, execFile } = await import("node:child_process");
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const http = await import("node:http");
  // No settings, hooks or signing from this machine.
  const gitEnv = {
    PATH: process.env.PATH,
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
    GIT_TERMINAL_PROMPT: "0",
  };
  const git = (cwd, ...args) =>
    execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8" }).trim();
  const dir = mkdtempSync(path.join(os.tmpdir(), "faden-outcome-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = path.join(dir, "origin.git");
  const work = path.join(dir, "work");
  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  git(dir, "clone", "-q", origin, work);
  writeFileSync(path.join(work, "web-version.txt"), "0.1\n");
  git(work, "add", "web-version.txt");
  git(work, "commit", "-q", "-m", "Start");
  git(work, "push", "-q", "origin", "main");
  const commit = git(work, "rev-parse", "HEAD");
  // Nothing listens here: the live check finds no answer.
  const closed = http.createServer();
  await new Promise((done) => closed.listen(0, "127.0.0.1", done));
  const address = `http://127.0.0.1:${closed.address().port}/`;
  await new Promise((done) => closed.close(done));
  const run = (env) =>
    new Promise((done) =>
      execFile(
        process.execPath,
        [new URL("../scripts/deploy-outcome.mjs", import.meta.url).pathname],
        {
          cwd: work,
          env: {
            ...gitEnv,
            GITHUB_SHA: commit,
            LIVE_ADDRESS: address,
            STAGING_OUTCOME: OUTCOME.stagingChecked,
            ...env,
          },
        },
        (error, stdout) => done({ code: error?.code ?? 0, stdout }),
      ),
    );
  // No tag on the remote: the Live job can't have published.
  const before = await run({});
  assert.equal(before.code, 1);
  assert.match(
    before.stdout,
    /^STOPPED BEFORE LIVE: the Live job didn't publish/,
  );
  assert.match(before.stdout, /The tag web-0\.1\.1 isn't on this commit/);
  // The tag pushed (as the Live job does just before publishing), and then
  // the job lost: none of its outputs reach the Outcome job.
  git(work, "tag", "web-0.1.1");
  git(work, "push", "-q", "origin", "refs/tags/web-0.1.1");
  const lost = await run({});
  assert.equal(lost.code, 1);
  assert.match(lost.stdout, /^UNKNOWN: the live site may run web-0\.1\.1\./);
  assert.match(lost.stdout, /didn't answer with a page that names its version/);
  assert.match(lost.stdout, /its log names it before the tag was pushed/);
  assert.match(lost.stdout, /::error title=Web deploy::UNKNOWN/);
  // A rerun in which Live never started, with the tag from before: the
  // same, never "untouched".
  const rerun = await run({ LIVE_OUTCOME: "" });
  assert.match(rerun.stdout, /^UNKNOWN:/);
  // A final outcome that arrived stands.
  const verified = await run({ LIVE_OUTCOME: OUTCOME.verified });
  assert.equal(verified.code, 0);
  assert.match(verified.stdout, /^VERIFIED: the live site runs web-0\.1\.1/);
});
