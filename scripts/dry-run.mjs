// npm run deploy:dry-run: builds, then shows what Wrangler would upload to
// the live site, and uploads nothing. It takes no options at all, so none
// can turn the dry run off (such as --no-dry-run), and runs Wrangler as the
// deploy does (scripts/wrangler.mjs): no account is needed.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { refuseNpmFlags } from "./release.mjs";
import { redact } from "./secrets.mjs";
import { loadConfig, runWrangler, writeConfig } from "./wrangler.mjs";

/** Throws unless there are no options, not even ones npm took. */
export function refuseOptions(args, env) {
  if (args.length)
    throw new Error(
      `npm run deploy:dry-run takes no options, and was given ${args.length}.`,
    );
  refuseNpmFlags(env, ["--dry-run", "--no-dry-run"], /dry_run/);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  let written;
  try {
    refuseOptions(process.argv.slice(2), process.env);
    const { status } = spawnSync("npm", ["run", "build"], { stdio: "inherit" });
    if (status !== 0)
      throw new Error(`The build failed (exit code ${status}).`);
    written = writeConfig(loadConfig().config);
    const { code } = await runWrangler("live", ["deploy", "--dry-run"], {
      env: { PATH: process.env.PATH },
      config: written.file,
    });
    process.exitCode = code;
  } catch (e) {
    console.error(redact(e.message));
    process.exitCode = 1;
  } finally {
    written?.remove();
  }
}
