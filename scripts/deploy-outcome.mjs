// The Deploy web app workflow's last job: the run's one outcome line
// (scripts/deploy-order.mjs, finalOutcome). Run from the checkout of the
// run's commit (GITHUB_SHA), with full history and tags.
//
// It decides from what outlives the Live job: whether the tag web-<version>
// is on this commit on the remote (the deploy pushes it just before its
// first write to the live site). The Live job's outputs (LIVE_OUTCOME,
// LIVE_TARGET, LIVE_TARGET_VERSION) count when they arrived, but GitHub
// sets them only when that job ends on its runner, so nothing rests on
// them alone. For UNKNOWN it also checks the live site (LIVE_ADDRESS,
// read-only, no secrets) and says what it serves. It ends with 0 only when
// the live site was published and passed its check.
import { appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { finalOutcome } from "./deploy-order.mjs";
import { redact } from "./secrets.mjs";
import { verify } from "./verify-deploy.mjs";
import { tagState, webVersion } from "./web-version.mjs";

/** "present", "absent" or "unknown": web-<version> on `commit`, remotely. */
export function tagOnRemote(version, cwd, commit) {
  try {
    const state = tagState(version, cwd, { commit });
    return state === "already"
      ? "present"
      : state === "free"
        ? "absent"
        : "unknown";
  } catch (e) {
    // The name on another commit: not this commit's publish.
    return /already on another commit/.test(e.message) ? "absent" : "unknown";
  }
}

/** One line on what the live site serves now. */
export async function liveFinding(address, { commit, version }) {
  const result = await verify(address, { commit, version, log: () => {} });
  if (!result.version && !result.commit)
    return `The live site (${address}) didn't answer with a page that names its version.`;
  return `The live site serves web-${result.version ?? "?"} (commit ${result.commit ?? "?"})${
    result.commit === commit
      ? result.failed
        ? `, and ${result.failed} of its checks failed.`
        : ", and passes its checks."
      : "."
  } Nobody confirmed this deploy.`;
}

/** The outcome from the environment the workflow gives this job. */
export async function outcome({
  env = process.env,
  cwd = process.cwd(),
  check = liveFinding,
} = {}) {
  const commit = env.GITHUB_SHA;
  let version = "?";
  let tag = "unknown";
  try {
    version = webVersion(cwd, commit);
    tag = tagOnRemote(version, cwd, commit);
  } catch {}
  const facts = {
    staging: env.STAGING_OUTCOME,
    live: env.LIVE_OUTCOME,
    tag,
    version,
    target: env.LIVE_TARGET,
    targetVersion: env.LIVE_TARGET_VERSION,
  };
  let result = finalOutcome(facts);
  if (result.unknown) {
    let found;
    try {
      found = await check(env.LIVE_ADDRESS || "https://writer.fdn.md", {
        commit,
        version,
      });
    } catch {
      found = "The live site couldn't be checked.";
    }
    result = finalOutcome({ ...facts, found });
  }
  return result;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const { ok, line } = await outcome();
  console.log(redact(line));
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      redact(`## Web deploy\n\n${line}\n`),
    );
  if (!ok) console.log(redact(`::error title=Web deploy::${line}`));
  process.exitCode = ok ? 0 : 1;
}
