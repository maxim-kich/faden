// The parts of a deploy that wait for a site and name what is published.

/**
 * How long a deploy may take to spread, in one place: checks run until
 * `limit` ms have passed since the first began, the time the checks
 * themselves take included, `every` ms apart (5 minutes; 30 seconds).
 */
export const WAIT = { limit: 5 * 60_000, every: 30_000 };
/** How long, and how often, a publish waits for the site to serve its
 *  commit before checking it, and how many reads in a row must name it
 *  (waitForServed). */
export const SERVED = { limit: 90_000, every: 3_000, inARow: 3 };

/**
 * Throws when npm took one of `options` (or any setting whose name matches
 * `pattern`) as its own, which happens without "--": npm run deploy
 * --worker-is-ours gives the script no argument and sets
 * npm_config_worker_is_ours instead.
 */
export function refuseNpmFlags(env, options, pattern = null) {
  const names = new Set(
    options.map((o) => `npm_config_${o.replace(/^--/, "").replace(/-/g, "_")}`),
  );
  // npm on Windows, or a person, may write the name in capitals.
  const taken = Object.keys(env)
    .map((name) => name.toLowerCase())
    .filter(
      (name) =>
        names.has(name) ||
        (pattern && name.startsWith("npm_config_") && pattern.test(name)),
    )
    .map((name) => `--${name.slice(11).replace(/_/g, "-")}`)
    .sort();
  if (taken.length)
    throw new Error(
      `npm took ${taken.join(", ")} as its own setting, so the script never saw it. Put "--" before the script's options: npm run deploy -- --worker-is-ours`,
    );
}

/**
 * Wrangler's arguments to publish a version (scripts/wrangler.mjs adds the
 * site's environment and the config). The tag and the message stay with
 * the Cloudflare version: the message names the commit and the build stamp,
 * so a later deploy can tell exactly which build a version is
 * (scripts/deploy-run.mjs, liveVerified).
 */
export const publishArgs = (version, commit, stamp) => [
  "deploy",
  "--tag",
  `web-${version}`,
  "--message",
  versionMessage(version, commit, stamp),
];

/** The message each published Cloudflare version carries. */
export const versionMessage = (version, commit, stamp) =>
  `web-${version} ${commit} ${stamp}`;

/**
 * Runs `check` until it passes, or fails for a reason other than a deploy
 * still spreading (its result's `waiting`), or WAIT.limit has passed.
 * `check` gets an AbortSignal; at the limit it is aborted and the check
 * counts as failed. Resolves to the last result, with `ok`.
 */
export async function waitForCheck(
  check,
  {
    limit = WAIT.limit,
    every = WAIT.every,
    now = () => Date.now(),
    sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
    log = console.log,
  } = {},
) {
  const end = now() + limit;
  for (;;) {
    // At the limit, the check's requests are aborted, not left running.
    const stop = new AbortController();
    let timer;
    const late = new Promise((done) => {
      timer = setTimeout(
        () => {
          stop.abort();
          done({ failed: 1, waiting: false, late: true });
        },
        Math.max(0, end - now()),
      );
    });
    const result = await Promise.race([check(stop.signal), late]);
    clearTimeout(timer);
    if (result.late) {
      log(`\nThe check didn't finish within ${limit / 1000} seconds.`);
      return { ...result, ok: false };
    }
    if (!result.failed) return { ...result, ok: true };
    if (!result.waiting) return { ...result, ok: false };
    if (now() + every >= end) {
      log(`\nStill spreading after ${limit / 1000} seconds: giving up.`);
      return { ...result, ok: false };
    }
    log(`\nTrying again in ${every / 1000} seconds.\n`);
    await sleep(every);
  }
}

/**
 * Right after a publish (or going back), Cloudflare's edge may serve the
 * version before it for a moment. Asks `read()` (the page's `commit` and
 * `stamp`, or null) every SERVED.every until it names `commit` (and
 * `stamp`, when given) SERVED.inARow times in a row (the edge may still
 * flip back to the version before), for at most SERVED.limit, and says in
 * one line how long it waited. Resolves to whether it was served; the full check runs
 * after it either way, and judges.
 */
export async function waitForServed(
  read,
  { commit, stamp },
  {
    limit = SERVED.limit,
    every = SERVED.every,
    inARow = SERVED.inARow,
    now = () => Date.now(),
    sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
    log = console.log,
  } = {},
) {
  const start = now();
  let matched = 0;
  for (;;) {
    const page = await read();
    const named = page?.commit === commit && (!stamp || page?.stamp === stamp);
    matched = named ? matched + 1 : 0;
    const served = matched >= inARow;
    const waited = Math.round((now() - start) / 1000);
    if (served) {
      log(
        `The site serves commit ${commit}, ${inARow} reads in a row (waited ${waited} s).`,
      );
      return { served, waited };
    }
    if (now() - start + every > limit) {
      log(
        `The site didn't serve commit ${commit} ${inARow} reads in a row within ${limit / 1000} s (waited ${waited} s); checking what it serves.`,
      );
      return { served, waited };
    }
    await sleep(every);
  }
}
