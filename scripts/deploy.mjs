// Builds and publishes the app: npm run deploy (the live site) or
// npm run deploy:staging. Wrangler, with its output not on a terminal (as
// here), answers its own questions with yes: it takes over a custom domain
// or DNS record in its way without asking. The preflight
// (scripts/deploy-preflight.mjs) stands in for those questions: nothing is
// uploaded unless it finds the way clear. Only a clean checkout of main is
// deployed, and the build must name its commit and version
// (scripts/web-version.mjs). What Wrangler is given, and how its target is
// checked: scripts/wrangler.mjs. The steps and options: scripts/deploy-run.mjs.
import { deploy } from "./deploy-run.mjs";

process.exitCode = await deploy(process.argv.slice(2));
