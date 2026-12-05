// npm run deploy:dry-run: builds, then has Wrangler show what it would
// upload to each site, and uploads nothing. It takes no options at all, so
// none can turn the dry run off (such as --no-dry-run). It runs what the
// deploy runs before an upload, as the deploy does (scripts/wrangler.mjs):
// the guards against variables that change Wrangler's target, the config
// read once and checked against the two fixed sites, the copy written for
// Wrangler, staging's build, and Wrangler's dry run for each site, which
// must name that site's Worker and build folder. No account is needed, so
// CI runs it on every pull request, on a hosted runner as the deploy is.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { refuseNpmFlags } from "./release.mjs";
import { redact } from "./secrets.mjs";
import { prepareStaging } from "./staging.mjs";
import {
  checkTarget,
  loadConfig,
  refuseOverrides,
  writeConfig,
} from "./wrangler.mjs";

/** Throws unless there are no options, not even ones npm took. */
export function refuseOptions(args, env) {
  if (args.length)
    throw new Error(
      `npm run deploy:dry-run takes no options, and was given ${args.length}.`,
    );
  refuseNpmFlags(env, ["--dry-run", "--no-dry-run"], /dry_run/);
}

/**
 * Everything before an upload, for both sites, with `build` and Wrangler
 * given. Resolves when each site's dry run names its Worker and folder.
 */
export async function dryRun({
  args = [],
  env = process.env,
  build = npmBuild,
  configFile,
  wrangler = {},
  log = (text) => console.log(redact(text)),
}) {
  refuseOptions(args, env);
  refuseOverrides(env);
  const { config, sites } = loadConfig(configFile);
  build();
  prepareStaging(sites.live.assets, sites.staging.assets);
  const written = writeConfig(config);
  try {
    if (
      JSON.stringify(loadConfig(written.file).sites) !== JSON.stringify(sites)
    )
      throw new Error(
        "The config written for Wrangler doesn't match the one read.",
      );
    for (const site of ["live", "staging"]) {
      const { worker, host, assets } = sites[site];
      await checkTarget(site, worker, assets, {
        env: { PATH: env.PATH },
        config: written.file,
        out: (text) => log(text.trimEnd()),
        ...wrangler,
      });
      log(
        `ok   ${site === "live" ? "Live site" : "Staging"}: Wrangler would publish ${assets} to ${worker} at ${host}`,
      );
    }
  } finally {
    written.remove();
  }
}

/** `npm run build`, with this process's environment. */
function npmBuild() {
  const { status } = spawnSync("npm", ["run", "build"], { stdio: "inherit" });
  if (status !== 0) throw new Error(`The build failed (exit code ${status}).`);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    await dryRun({ args: process.argv.slice(2) });
  } catch (e) {
    console.error(redact(e.message));
    process.exitCode = 1;
  }
}
