// The order of a deploy, in two steps with a person between them
// (docs/maintainers/deploying-web.md, "Deploying"):
//
//   staging step (npm run deploy:staging; the workflow's Staging job)
//     preflight for staging → clean checkout of a commit on main → CI passed
//     on it → the tag isn't on another commit → build → publish to staging
//     → full check of staging
//     (the version comes from git, so the tag is checked before the build)
//   live step (npm run deploy; the workflow's Live job, after approval)
//     preflight for the live site → clean checkout → the build in dist/ is
//     this commit's, with the build stamp staging reported → staging serves
//     exactly that and passes its check now → version not older than live
//     → stored formats (option A) → note the live version to go back to →
//     tag → publish → check the live site → on failure, go back to the
//     version noted
//
// Every step is given (scripts/deploy-run.mjs has the real ones; the tests,
// stand-ins), so this file holds only the order and what each failure
// does. The live site is touched only after everything before the tag has
// passed and the version to go back to is known.
import { compareVersions } from "./web-version.mjs";

export const OUTCOME = {
  stagingChecked: "STAGING CHECKED",
  verified: "VERIFIED",
  stopped: "STOPPED BEFORE LIVE",
  publishFailed: "PUBLISH FAILED",
  rolledBack: "ROLLED BACK",
  rollbackFailed: "ROLLBACK FAILED",
  nothingToRollBackTo: "FAILED, NOTHING TO ROLL BACK TO",
  unknown: "UNKNOWN",
};

/**
 * The mark the Live job writes (publish=<this>) before its first write to
 * the live site. With it, only an outcome that comes after publishing
 * counts; anything else is UNKNOWN.
 */
export const PUBLISH_STARTED = "started";
/** The outcomes that can follow the mark. */
const AFTER_PUBLISHING = new Set([
  "VERIFIED",
  "PUBLISH FAILED",
  "ROLLED BACK",
  "ROLLBACK FAILED",
  "FAILED, NOTHING TO ROLL BACK TO",
]);

/** Runs `step`; a throw becomes `fallback(error)`. */
async function attempt(step, fallback) {
  try {
    return await step();
  } catch (e) {
    return fallback(e);
  }
}

/**
 * What runs on the live Worker, from its latest deployment: { state:
 * "none" } (no Worker or no deployment), { state: "one", versionId } (one
 * version at 100 %), or { state: "split" }. `deployments` is Cloudflare's
 * list, or null when the Worker is missing.
 */
export function liveDeployment(deployments) {
  if (!deployments?.length) return { state: "none" };
  const [latest] = [...deployments].sort((a, b) =>
    String(b.created_on).localeCompare(String(a.created_on)),
  );
  const versions = latest.versions ?? [];
  const id = versions[0]?.version_id;
  return versions.length === 1 &&
    versions[0].percentage === 100 &&
    /^[0-9a-f-]{36}$/.test(id ?? "")
    ? { state: "one", versionId: id }
    : { state: "split" };
}

/**
 * The staging step. Steps:
 *   preflight(site)            the checks that aren't ok, by name
 *   checkout()                 { commit }, a clean checkout of main
 *   ciGate(commit)             throws unless CI passed on it
 *   version(commit)            its version (from git)
 *   tagFree(version, commit)   throws when the tag is on another commit
 *   build(commit, version)     { stamp, digest }; the build must name that
 *                              commit and version
 *   compare({ version, commit })  notes about the live site, or none
 *   publish("staging", version, commit, stamp)  0 when published
 *   check("staging", { commit, version, stamp })  { ok }
 * Resolves to the record; `outcome` is STAGING CHECKED or STOPPED BEFORE
 * LIVE.
 */
/** A failure that is said, and counts as an exit code of 1. */
const saidAs =
  (log, value = 1) =>
  (e) => {
    log(e.message);
    return value;
  };

export async function stagingStep(steps, { log = console.log } = {}) {
  const record = { step: "staging", outcome: null, notes: [] };
  const failed = saidAs(log);
  const stop = (reason) =>
    Object.assign(record, { outcome: OUTCOME.stopped, reason });
  const ready = await attempt(
    async () => {
      const blocked = await steps.preflight("staging");
      if (blocked.length)
        return `These must be ok first (staging): ${blocked.join(", ")}. See docs/maintainers/deploying-web.md.`;
      Object.assign(record, await steps.checkout());
      await steps.ciGate(record.commit);
      log("ok   CI passed on this commit");
      record.version = await steps.version(record.commit);
      await steps.tagFree(record.version, record.commit);
      Object.assign(record, await steps.build(record.commit, record.version));
      record.notes.push(...(await steps.compare(record)));
      return null;
    },
    (e) => e.message,
  );
  if (ready) return stop(ready);
  const { version, commit, stamp } = record;
  log(`\nPublishing version ${version} to staging.`);
  if (
    (await attempt(
      () => steps.publish("staging", version, commit, stamp),
      failed,
    )) !== 0
  ) {
    record.staging = "publish failed";
    return stop("Publishing to staging failed.");
  }
  const checked = await attempt(
    () => steps.check("staging", { commit, version, stamp }),
    saidAs(log, { ok: false }),
  );
  if (!checked.ok) {
    record.staging = "failed its check";
    return stop("Staging failed its check.");
  }
  record.staging = "passed its check";
  record.outcome = OUTCOME.stagingChecked;
  return record;
}

/**
 * The live step. Steps:
 *   preflight(site), checkout()   as above
 *   readBuild(commit)          { version, stamp } of the build in dist/,
 *                              which must be this commit's and carry the
 *                              stamp staging reported
 *   stagingNow({ commit, version, stamp })  { ok }: staging serves exactly
 *                              that and passes its full check
 *   livePage()                 { version, commit, stamp } the live page
 *                              names
 *   formats(commit)            its stored formats
 *   decide({ live, next })     the stored-format policy
 *   liveVerified({ live, versionId })  { ok, text }: that exact Cloudflare
 *                              version is the one a deploy verified: its
 *                              own tag and message name the version,
 *                              commit and build the live page names, that
 *                              commit is GitHub's last successful
 *                              production deployment, and it has its tag
 *   liveDeployment()           what runs on the live Worker (see above)
 *   tag(version, commit)       "tagged" or "already"
 *   publishing(record)         writes down, before the first write to the
 *                              live site, that it starts and what to go
 *                              back to
 *   publish("live", version, commit, stamp)  0 when published and confirmed
 *   check("live", { commit, version, stamp })  { ok }
 *   rollback(versionId, message)  0 when Wrangler went back
 *   confirmRollback({ versionId, commit, stamp })  { ok }: Cloudflare runs
 *                              that version alone, and the live site serves
 *                              that commit and build
 * `firstDeploy`: nothing is live yet, so there is nothing to compare with
 * or go back to; with `workerIsOurs` too, the Worker an earlier try
 * uploaded may already have a deployment. `acceptLive`: take what is live
 * as the version to go back to, without the evidence that it was verified.
 */
export async function liveStep(
  steps,
  {
    firstDeploy = false,
    workerIsOurs = false,
    acceptLive = false,
    log = console.log,
  } = {},
) {
  const record = { step: "live", outcome: null, notes: [] };
  const failed = saidAs(log);
  const end = (outcome, reason) =>
    Object.assign(record, { outcome }, reason ? { reason } : {});
  const stop = (reason) => end(OUTCOME.stopped, reason);

  // Before anything is published.
  const ready = await attempt(
    async () => {
      const blocked = await steps.preflight("live");
      if (blocked.length)
        return `These must be ok first (live site): ${blocked.join(", ")}. See docs/maintainers/deploying-web.md.`;
      Object.assign(record, await steps.checkout());
      Object.assign(record, await steps.readBuild(record.commit));
      const { version, commit, stamp } = record;
      const staged = await steps.stagingNow({ commit, version, stamp });
      if (!staged.ok)
        return "Staging doesn't serve this commit and build, or doesn't pass its check now. Publish it to staging again first.";
      log("ok   Staging serves this commit and build, and passes its check");
      if (!firstDeploy) {
        const live = await steps.livePage();
        if (!live?.version || !live?.commit)
          return "The live site's version and commit couldn't be read from its page.";
        record.before = live;
        if (compareVersions(version, live.version) < 0)
          return `This is version ${version}, older than the live ${live.version}. Going back is a rollback (see docs/maintainers/deploying-web.md), not a deploy.`;
        const decision = await steps.decide({
          live: await steps.formats(live.commit),
          next: await steps.formats(commit),
        });
        log(`${decision.go ? "ok  " : "STOP"} ${decision.text}`);
        if (!decision.go) return decision.text;
        if (decision.warning) record.formatWarning = decision.warning;
      }
      const running = await steps.liveDeployment();
      if (firstDeploy) {
        if (running.state !== "none" && !workerIsOurs)
          return "A version is already live, so this isn't a first deploy. Deploy from the workflow.";
        record.notes.push(
          "First deploy: there is no earlier version to go back to.",
        );
      } else if (running.state === "none")
        return "No version is live on Cloudflare, so there would be nothing to go back to. A first deploy runs with --first-deploy.";
      else if (running.state === "split")
        return "The live site runs two versions at once (a gradual deployment), so which one to go back to isn't clear. Bring it to one version first.";
      else {
        record.target = running.versionId;
        // Never go back to a version that wasn't verified (say, one a
        // stopped deploy left live): this exact Cloudflare version must be
        // shown to be the one a deploy verified, unless accepted on purpose.
        const { version: v, commit: c, stamp: b } = record.before;
        if (acceptLive) {
          if (!b)
            return "The live page names no build stamp, so what would be accepted can't be named. Go back by hand to a verified version first.";
          const text = `Accepted on purpose as the version to go back to, without evidence that it was verified: Cloudflare version ${running.versionId}, web-${v}, commit ${c}, build ${b ?? "(not named)"}.`;
          log(`ok   ${text}`);
          record.notes.push(text);
        } else {
          const verified = await steps.liveVerified({
            live: record.before,
            versionId: running.versionId,
          });
          if (!verified.ok) return verified.text;
          log(`ok   ${verified.text}`);
        }
        // In the job's log before the tag is pushed, so it survives a job
        // that dies after.
        log(
          `ok   If the live check fails, the live site goes back to Cloudflare version ${running.versionId} (web-${v}). To go back by hand: npx wrangler rollback ${running.versionId} --message "Rolled back by hand"`,
        );
      }
      return null;
    },
    (e) => e.message,
  );
  if (ready) return stop(ready);
  const { version, commit, stamp } = record;

  // The tag, before the live site changes.
  const tagged = await attempt(
    () => steps.tag(version, commit),
    (e) => ({ error: e.message }),
  );
  if (tagged?.error) return stop(`The tag couldn't be made: ${tagged.error}`);
  record.tag = tagged;
  log(
    tagged === "already"
      ? `ok   web-${version} was already tagged on this commit.`
      : `ok   Tagged web-${version} and pushed it.`,
  );

  // Written down before the first write to the live site, so that a job
  // stopped from here on is reported as unknown, not as untouched.
  const marked = await attempt(
    async () => {
      await steps.publishing(record);
      return null;
    },
    (e) => e.message,
  );
  if (marked)
    return stop(`Couldn't write down that publishing starts: ${marked}`);

  // The live site.
  log(`\nPublishing version ${version} to the live site.`);
  const code = await attempt(
    () => steps.publish("live", version, commit, stamp),
    failed,
  );
  if (code !== 0) {
    record.live = "publish failed";
    // A read of the deployment could be stale; going back to the noted
    // version is harmless if nothing changed, so it is always done.
    if (!record.target) {
      const now = await attempt(
        () => steps.liveDeployment(),
        () => null,
      );
      return end(
        now?.state === "none"
          ? OUTCOME.publishFailed
          : OUTCOME.nothingToRollBackTo,
      );
    }
  } else {
    const checked = await attempt(
      () => steps.check("live", { commit, version, stamp }),
      saidAs(log, { ok: false }),
    );
    if (checked.ok) {
      record.live = "passed its check";
      return end(OUTCOME.verified);
    }
    record.live = "failed its check";
  }
  if (!record.target) return end(OUTCOME.nothingToRollBackTo);

  // Back to exactly the version that was live before.
  if (record.formatWarning && record.live !== "publish failed")
    record.notes.push(record.formatWarning);
  const message =
    record.live === "publish failed"
      ? `Set back: publishing web-${version} failed`
      : `Rolled back: web-${version} failed its live check`;
  for (let turn = 1; turn <= 2; turn++) {
    log(
      `\nGoing back to Cloudflare version ${record.target} (${record.before.version}), try ${turn} of 2.`,
    );
    if (
      (await attempt(() => steps.rollback(record.target, message), failed)) !==
      0
    )
      continue;
    const confirmed = await attempt(
      () =>
        steps.confirmRollback({
          versionId: record.target,
          commit: record.before.commit,
          stamp: record.before.stamp,
        }),
      saidAs(log, { ok: false }),
    );
    if (confirmed.ok)
      return end(
        record.live === "publish failed"
          ? OUTCOME.publishFailed
          : OUTCOME.rolledBack,
      );
  }
  return end(OUTCOME.rollbackFailed);
}

/** The one sentence that says what happened. */
export function outcomeText(record, { stagingAddress = "staging" } = {}) {
  const v = `web-${record.version}`;
  switch (record.outcome) {
    case OUTCOME.stagingChecked:
      return `Staging is at ${stagingAddress} and runs ${v} (commit ${record.commit}). Try it, then approve the Live job.`;
    case OUTCOME.verified:
      return `${v} is live and passed its check.`;
    case OUTCOME.stopped:
      return `Stopped before the live site: ${record.reason} The live site wasn't touched.`;
    case OUTCOME.publishFailed:
      return record.target
        ? `Publishing ${v} to the live site failed. To be sure, the live site was set back to the version noted, ${record.before.version} (Cloudflare version ${record.target}), and runs it.`
        : `Publishing ${v} to the live site failed. Nothing was live before, and nothing is now.`;
    case OUTCOME.rolledBack:
      return `${v} failed its check on the live site. The live site is back on ${record.before.version} (Cloudflare version ${record.target}).`;
    case OUTCOME.rollbackFailed:
      return `${v} failed its check on the live site, and going back failed. THE LIVE SITE MAY STILL RUN ${v}. Go back by hand: npx wrangler rollback ${record.target} --message "Rolled back by hand"`;
    case OUTCOME.nothingToRollBackTo:
      return `${v} failed its check on the live site, and this was the first deploy, so there is nothing to go back to. Take the address off the Worker (Cloudflare dashboard → Workers → writer → Domains) until a fixed version is deployed.`;
    default:
      return "The deploy ended without an outcome.";
  }
}

/** Whether a step succeeded. */
export const succeeded = (record) =>
  record.outcome === OUTCOME.verified ||
  record.outcome === OUTCOME.stagingChecked;

/** A step's summary, in Markdown. */
export function summary(record, options) {
  const v = record.version ? `web-${record.version}` : "—";
  const rows = [
    ["Version", record.version ?? "—"],
    ["Commit", record.commit ? `\`${record.commit}\`` : "—"],
    ["Build", record.stamp ? `\`${record.stamp}\`` : "—"],
  ];
  if (record.step === "staging")
    rows.push(["Staging", record.staging ?? "not published"]);
  else
    rows.push(
      [
        "Tag",
        record.tag === "tagged"
          ? `${v}, pushed`
          : record.tag === "already"
            ? `${v}, already on this commit`
            : "not made",
      ],
      [
        "Live before",
        record.before
          ? `${record.before.version} (\`${record.before.commit}\`)${record.target ? `, Cloudflare version \`${record.target}\`` : ""}`
          : "—",
      ],
      ["Live", record.live ?? "not touched"],
    );
  return [
    `## ${record.step === "staging" ? "Staging" : "Live site"}: ${record.outcome}`,
    "",
    outcomeText(record, options),
    "",
    "| | |",
    "| --- | --- |",
    ...rows.map(([name, value]) => `| ${name} | ${value} |`),
    ...(record.notes.length
      ? ["", ...record.notes.map((note) => `- ${note}`)]
      : []),
    "",
  ].join("\n");
}

/**
 * The run's one outcome line. It doesn't rest on the Live job's outputs,
 * which GitHub sets only when the job ends on its runner (a lost runner, or
 * a job killed mid-step, leaves none), but on the tag: web-<version> is
 * pushed to the remote just before the first write to the live site, and
 * nothing is published without it.
 * - `live`: the Live job's outcome, if it arrived; `staging`: Staging's.
 * - `tag`: "present" (web-<version> is on this commit on the remote),
 *   "absent", or "unknown" (couldn't be read).
 * - `version`: this commit's version, from git.
 * - `target`, `targetVersion`: the version to go back to, if the Live job's
 *   outputs arrived with it.
 * - `found`: what the live site serves now, said with UNKNOWN.
 * Rules: a final outcome from after publishing stands. Otherwise, with the
 * tag present (from this attempt, or from an earlier attempt or run on the
 * same commit) or unreadable, the live site may have changed: UNKNOWN.
 * Only with the tag absent is the live site known to be untouched.
 */
export function finalOutcome({
  staging,
  live,
  tag,
  version,
  target,
  targetVersion,
  found,
}) {
  if (AFTER_PUBLISHING.has(live))
    return {
      ok: live === OUTCOME.verified,
      line:
        live === OUTCOME.verified
          ? `${OUTCOME.verified}: the live site runs web-${version} and passed its check.`
          : `${live}: see the Live job's summary.`,
    };
  if (tag !== "absent")
    return {
      ok: false,
      unknown: true,
      line: [
        `${OUTCOME.unknown}: the live site may run web-${version}.`,
        tag === "present"
          ? `The tag web-${version} is on this commit, so publishing may have started (in this run, or in an earlier attempt or run on this commit), and no outcome from after publishing arrived.`
          : `Whether the tag web-${version} was pushed couldn't be read, so publishing may have started.`,
        found ? `${found}` : "",
        target
          ? `To go back by hand to the version that was live before, web-${targetVersion}: npx wrangler rollback ${target} --message "Rolled back by hand: the Live job stopped"`
          : `The version to go back to didn't arrive from the Live job: its log names it before the tag was pushed, in the line "To go back by hand: npx wrangler rollback <id> …".`,
        "See docs/maintainers/deploying-web.md, After a stopped deploy.",
      ]
        .filter(Boolean)
        .join(" "),
    };
  if (staging !== OUTCOME.stagingChecked)
    return {
      ok: false,
      line: `${OUTCOME.stopped}: staging didn't pass (see the Staging job). The tag web-${version} isn't on this commit, so the live site wasn't touched.`,
    };
  return {
    ok: false,
    line: `${OUTCOME.stopped}: the Live job didn't publish (its approval was rejected or ran out, or it stopped before publishing). The tag web-${version} isn't on this commit, so the live site wasn't touched. Staging keeps the build that was tried.`,
  };
}
