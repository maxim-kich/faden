// The deploy (scripts/deploy.mjs), as a function the tests can run with
// stand-ins for Cloudflare, git, the build and Wrangler.
//
// Its first argument names the site, and each npm script states it:
//   npm run deploy           → node scripts/deploy.mjs live
//   npm run deploy:staging   → node scripts/deploy.mjs staging
// so no site is ever chosen by a flag that is missing. The one option,
// given after "--" (npm run deploy -- --worker-is-ours):
//   --worker-is-ours   only for trying again after a first deploy that
//                      uploaded this site's Worker but couldn't attach its
//                      address
// Anything else is refused before anything is built, read or sent.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  blocking,
  credentials,
  heading,
  preflight,
  print,
  siteOptions,
} from "./deploy-preflight.mjs";
import { publishArgs, refuseNpmFlags, waitForCheck } from "./release.mjs";
import { redact } from "./secrets.mjs";
import { prepareStaging } from "./staging.mjs";
import { verify } from "./verify-deploy.mjs";
import { checkBuild, headCommit, releaseCheck } from "./web-version.mjs";
import {
  checkTarget,
  confirmUpload,
  deployEvent,
  loadConfig,
  refuseOverrides,
  runWrangler,
  writeConfig,
} from "./wrangler.mjs";

export const SITES = ["live", "staging"];
const OPTIONS = ["--worker-is-ours"];

/** The site (the first argument) and the option, taken exactly. */
export function parseDeployArgs(args) {
  const [site, ...rest] = args;
  if (!SITES.includes(site))
    throw new Error(
      `The first argument names the site, ${SITES.join(" or ")}. Use npm run deploy or npm run deploy:staging.`,
    );
  const seen = new Set();
  for (const arg of rest) {
    if (!OPTIONS.includes(arg))
      throw new Error(
        `Unknown option ${JSON.stringify(redact(arg))}. The only option is ${OPTIONS.join(", ")}.`,
      );
    if (seen.has(arg)) throw new Error(`${arg} is given twice.`);
    seen.add(arg);
  }
  return { site, workerIsOurs: seen.has("--worker-is-ours") };
}

/** `npm run build`, with this process's environment. */
function npmBuild() {
  const { status } = spawnSync("npm", ["run", "build"], { stdio: "inherit" });
  if (status !== 0) throw new Error(`The build failed (exit code ${status}).`);
}

/**
 * Builds and publishes to one site. Resolves to the exit code. Everything
 * it prints goes through the secrets filter.
 */
export async function deploy(
  args,
  {
    env = process.env,
    api,
    configFile,
    build = npmBuild,
    checkout = {
      headCommit,
      releaseCheck,
      checkBuild,
      page: (dist) => readFileSync(path.join(dist, "index.html"), "utf8"),
    },
    prepare = prepareStaging,
    wrangler = {},
    check = (address, options) =>
      waitForCheck((signal) => verify(address, { ...options, signal })),
    log = (text) => console.log(redact(text)),
  } = {},
) {
  let written;
  try {
    // Our option, and anything naming a site or a Worker, such as an old
    // habit like --staging-only.
    refuseNpmFlags(env, OPTIONS, /^npm_config_.*(staging|live|worker)/);
    const { site, workerIsOurs } = parseDeployArgs(args);
    refuseOverrides(env);
    // The build has these flags in it (src/flags.ts).
    if (env.FADEN_FLAGS)
      throw new Error(
        "Not deployed. FADEN_FLAGS is set, and would change the flags for everyone. Unset it, then run the deploy again.",
      );
    // The config is read once: the preflight, the dry run and the upload
    // all go by this.
    const { config, sites } = loadConfig(configFile);
    const chosen = sites[site];
    const report = await preflight({
      ...credentials(env),
      ...(api && { api }),
      ...siteOptions(site, { workerIsOurs, sites }),
    });
    log(heading(site));
    print(report);
    const blocked = blocking(report);
    if (blocked.length)
      throw new Error(
        `\nNot deployed. These must be ok first: ${blocked.join(", ")}. See docs/maintainers/deploying-web.md.`,
      );
    // One commit for all of it: the checks, the version and the build.
    let version;
    let stamp;
    const commit = checkout.headCommit();
    try {
      checkout.releaseCheck(undefined, { commit });
      build();
      const page = checkout.page(sites.live.assets);
      version = checkout.checkBuild(page, undefined, commit);
      stamp = /<meta name="build" content="([0-9a-f]{16})"/.exec(page)?.[1];
      if (site === "staging") prepare(sites.live.assets, chosen.assets);
    } catch (e) {
      throw new Error(`\nNot deployed. ${e.message}`);
    }
    written = writeConfig(config);
    // The file Wrangler will read must give every site the Worker, address
    // and build folder the preflight approved.
    if (
      JSON.stringify(loadConfig(written.file).sites) !== JSON.stringify(sites)
    )
      throw new Error(
        "\nNot deployed. The config written for Wrangler doesn't match the one the preflight checked.",
      );
    const options = {
      env,
      out: (text) => log(text.trimEnd()),
      ...wrangler,
      config: written.file,
    };
    // Wrangler must publish to the Worker the preflight checked.
    await checkTarget(site, chosen.worker, chosen.assets, options);
    log(`\nDeploying version ${version} to ${heading(site)}`);
    const { code, events } = await runWrangler(
      site,
      publishArgs(version, commit),
      options,
    );
    if (code)
      throw new Error(
        `\nWrangler stopped (exit code ${code}). A publish may have happened part way: look at the Worker's deployments.`,
      );
    confirmUpload(deployEvent(events), site, chosen.worker);
    if (site === "staging") {
      const address = `https://${chosen.host}`;
      log(`\nChecking ${address}:\n`);
      const result = await check(address, {
        commit,
        version,
        build: stamp,
        staging: true,
      });
      if (!result.ok) throw new Error("\nStaging failed its check.");
      log(`\nStaging runs version ${version}, and passed its check.`);
    }
    return 0;
  } catch (e) {
    log(e.message);
    return 1;
  } finally {
    written?.remove();
  }
}
