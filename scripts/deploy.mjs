// Publishes the built app: `npm run deploy` (which builds it first).
// Wrangler replaces a Worker, a domain or a DNS record in its way without
// asking, so nothing is uploaded unless scripts/deploy-preflight.mjs finds
// the way clear. `npm run deploy -- --worker-is-ours` is only for trying
// again after a first deploy that uploaded the Worker but couldn't attach
// its address. Only a clean checkout of main is deployed, and the build
// must name its commit and version (scripts/web-version.mjs).
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  blocking,
  credentials,
  preflight,
  print,
  target,
} from "./deploy-preflight.mjs";
import { checkBuild, headCommit, releaseCheck } from "./web-version.mjs";

const args = process.argv.slice(2);
try {
  // Options for Wrangler, such as another name, would skip the checks.
  if (args.some((arg) => arg !== "--worker-is-ours"))
    throw new Error("The only option is --worker-is-ours.");
  // The build just made has these flags in it (src/flags.ts).
  if (process.env.FADEN_FLAGS)
    throw new Error(
      "Not deployed. FADEN_FLAGS is set, and would change the flags for everyone. Unset it, then run npm run deploy again.",
    );
  const report = await preflight({
    ...credentials(),
    ...target(),
    workerIsOurs: args.includes("--worker-is-ours"),
  });
  print(report);
  const blocked = blocking(report);
  if (blocked.length)
    throw new Error(
      `\nNot deployed. These must be ok first: ${blocked.join(", ")}. See docs/maintainers/deploying-web.md.`,
    );
  let version;
  try {
    // One commit for all of it: the checks, the version and the build.
    const commit = headCommit();
    releaseCheck(undefined, { commit });
    version = checkBuild(
      readFileSync(new URL("../dist/index.html", import.meta.url), "utf8"),
      undefined,
      commit,
    );
  } catch (e) {
    throw new Error(`\nNot deployed. ${e.message}`);
  }
  console.log(`\nDeploying version ${version}.`);
  // Wrangler gets only the deploy token, and no other environment to use.
  const env = { ...process.env };
  delete env.CLOUDFLARE_SETUP_TOKEN;
  delete env.CLOUDFLARE_ENV;
  const root = fileURLToPath(new URL("..", import.meta.url));
  const wrangler = spawn(
    process.execPath,
    [
      fileURLToPath(
        new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url),
      ),
      "deploy",
      "--config",
      fileURLToPath(new URL("../wrangler.jsonc", import.meta.url)),
      // Shown in Cloudflare's list of versions, to go back to.
      "--tag",
      `web-${version}`,
    ],
    { cwd: root, env, stdio: "inherit" },
  );
  wrangler.on("error", (e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
  wrangler.on("exit", (code) => (process.exitCode = code ?? 1));
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
