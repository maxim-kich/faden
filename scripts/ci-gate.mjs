// Before a deploy: has the "CI passed" job of the CI workflow, identified
// by its file .github/workflows/ci.yml, succeeded on this very commit? Asks GitHub's
// API, which answers for a public repository without a token; with
// GITHUB_TOKEN set it uses that, and GitHub allows more calls.

/** The CI workflow, by its file: a display name can be copied. */
export const WORKFLOW = ".github/workflows/ci.yml";
export const CHECK = "CI passed";

/** A refusal; `message` is safe to print. */
export class Refused extends Error {}

/** owner/name of the GitHub repository at a remote address, or null. */
export function repositoryOf(url) {
  const match =
    /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(
      String(url).trim(),
    );
  return match ? match[1] : null;
}

/**
 * A reader of GitHub's API: ask(path) resolves to the answer's JSON, or
 * throws Refused saying why not (no answer, a limit, a refusal). `what`
 * names what couldn't be checked, for its messages.
 */
export function githubReader({
  token,
  api = "https://api.github.com",
  fetch: get = fetch,
  what = "CI",
}) {
  async function ask(path) {
    let response;
    try {
      response = await get(`${api.replace(/\/$/, "")}${path}`, {
        redirect: "error",
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          ...(token && { Authorization: `Bearer ${token}` }),
        },
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      throw new Refused(
        `GitHub didn't answer, so ${what} couldn't be checked.`,
      );
    }
    // GitHub's limits: the hourly one (remaining 0, a reset time) and the
    // secondary one (403 or 429, a retry-after, or neither).
    const left = response.headers.get("x-ratelimit-remaining");
    const retry = response.headers.get("retry-after");
    if (
      response.status === 429 ||
      (response.status === 403 && (left === "0" || retry !== null))
    ) {
      const reset = Number(response.headers.get("x-ratelimit-reset"));
      const when =
        left === "0" && reset > 0
          ? ` until ${new Date(reset * 1000).toISOString().slice(11, 16)} UTC`
          : Number(retry) > 0
            ? ` for ${Number(retry)} seconds`
            : " for now";
      throw new Refused(
        `GitHub's limit on calls${token ? "" : " without a token"} is used up${when}, so ${what} couldn't be checked. ${token ? "Wait" : "Set GITHUB_TOKEN, or wait"}, then try again.`,
      );
    }
    if (response.status !== 200)
      throw new Refused(
        `GitHub answered ${response.status}, so ${what} couldn't be checked.`,
      );
    try {
      return await response.json();
    } catch {
      throw new Refused("GitHub's answer couldn't be read.");
    }
  }
  return ask;
}

/**
 * Resolves when the check passed; throws Refused saying why not: no such
 * check, still running, skipped, failed, or GitHub couldn't be asked.
 */
export async function ciGate({ repository, commit, ...github }) {
  const ask = githubReader(github);
  const short = commit.slice(0, 12);
  // The workflow runs of "CI" on this commit, and their check suites.
  const runs = await ask(
    `/repos/${repository}/actions/runs?head_sha=${commit}&per_page=100`,
  );
  const suites = new Set(
    (runs.workflow_runs ?? [])
      .filter((run) => run.path === WORKFLOW && run.head_sha === commit)
      .map((run) => run.check_suite_id),
  );
  const checks = await ask(
    `/repos/${repository}/commits/${commit}/check-runs?check_name=${encodeURIComponent(CHECK)}&per_page=100`,
  );
  const ours = (checks.check_runs ?? []).filter(
    (run) => run.name === CHECK && suites.has(run.check_suite?.id),
  );
  if (ours.some((run) => run.conclusion === "success")) return;
  if (!ours.length)
    throw new Refused(
      `CI hasn't run on commit ${short}: there is no "${CHECK}" check from ${WORKFLOW}. Start CI on main, wait for it to pass, then deploy.`,
    );
  if (ours.some((run) => run.status !== "completed"))
    throw new Refused(
      `CI is still running on commit ${short}. Wait for "${CHECK}" to pass, then deploy.`,
    );
  if (ours.every((run) => run.conclusion === "skipped"))
    throw new Refused(
      `CI was skipped on commit ${short}, so it never passed. Run it, then deploy.`,
    );
  const how = [...new Set(ours.map((run) => run.conclusion))].join(", ");
  throw new Refused(
    `CI didn't pass on commit ${short} ("${CHECK}": ${how}). Deploy only a commit whose CI passed.`,
  );
}

/**
 * The commit of the last deploy that ended VERIFIED: GitHub's latest
 * deployment to the production environment whose latest status is
 * "success" (only a Live job that verified the live site ends that way).
 * Null when there is none.
 */
export async function lastVerifiedCommit({ repository, ...github }) {
  const ask = githubReader({ ...github, what: "the last verified deploy" });
  const deployments = await ask(
    `/repos/${repository}/deployments?environment=production&per_page=30`,
  );
  for (const deployment of Array.isArray(deployments) ? deployments : []) {
    const statuses = await ask(
      `/repos/${repository}/deployments/${deployment.id}/statuses?per_page=1`,
    );
    if (Array.isArray(statuses) && statuses[0]?.state === "success")
      return /^[0-9a-f]{40}$/.test(deployment.sha) ? deployment.sha : null;
  }
  return null;
}
