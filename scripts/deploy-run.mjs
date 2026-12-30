// The deploy (scripts/deploy.mjs), as a function the tests can run with
// stand-ins for Cloudflare, GitHub, git, the build and Wrangler. The order
// of its steps is in scripts/deploy-order.mjs.
//
// Its first argument names the step, and each npm script states it:
//   npm run deploy:staging   → node scripts/deploy.mjs staging
//   npm run deploy           → node scripts/deploy.mjs live
// so no step is ever chosen by a flag that is missing. Options, after "--":
//   --worker-is-ours     only for trying again after a first deploy that
//                        uploaded this site's Worker but couldn't attach its
//                        address
//   --format-change      (live) this version changes the stored format, on
//                        purpose
//   --build=<stamp>      (live) the build stamp the staging step reported;
//                        the build in dist/ must carry it
//   --first-deploy       (live) nothing is live yet; the only way to
//                        publish live outside GitHub Actions
// Anything else is refused before anything is built, read or sent.
//
// Publishing to the live site runs only in the Deploy web app workflow
// (GITHUB_ACTIONS), except a first deploy. That is a guard against
// mistakes, not a lock: the workflow's environment approval is the lock.
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { ciGate, lastVerifiedCommit, repositoryOf } from "./ci-gate.mjs";
import {
  blocking,
  credentials,
  heading,
  preflight,
  print,
  reader,
  siteOptions,
} from "./deploy-preflight.mjs";
import {
  OUTCOME,
  PUBLISH_STARTED,
  liveDeployment,
  liveStep,
  outcomeText,
  stagingStep,
  succeeded,
  summary,
} from "./deploy-order.mjs";
import {
  publishArgs,
  refuseNpmFlags,
  waitForCheck,
  waitForServed,
} from "./release.mjs";
import { redact } from "./secrets.mjs";
import { buildDigest, prepareStaging } from "./staging.mjs";
import { formatDecision, readFormats } from "./stored-formats.mjs";
import { verify } from "./verify-deploy.mjs";
import {
  checkBuild,
  compareVersions,
  headCommit,
  pageInfo,
  releaseCheck,
  tagRelease,
  tagState,
  webVersion,
} from "./web-version.mjs";
import {
  accountsBinding,
  checkTarget,
  confirmUpload,
  deployEvent,
  loadConfig,
  refuseOverrides,
  runWrangler,
  speechBinding,
  syncBinding,
  waitlistBinding,
  writeConfig,
} from "./wrangler.mjs";

export const SITES = ["live", "staging"];
const OPTIONS = {
  staging: ["--worker-is-ours"],
  live: [
    "--worker-is-ours",
    "--format-change",
    "--first-deploy",
    "--accept-live-version",
    "--build",
    "--digest",
  ],
};
/** Options that take a value, written --name=<value>, and its form. */
const VALUES = {
  "--build": [/^[0-9a-f]{16}$/, "the 16-character build stamp"],
  "--digest": [/^[0-9a-f]{64}$/, "the 64-character build digest"],
};

/** The step (the first argument) and its options, taken exactly. */
export function parseDeployArgs(args) {
  const [site, ...rest] = args;
  if (!SITES.includes(site))
    throw new Error(
      `The first argument names the step, ${SITES.join(" or ")}. Use npm run deploy:staging or npm run deploy.`,
    );
  const seen = new Map();
  for (const arg of rest) {
    const valued = Object.keys(VALUES).find((o) => arg.startsWith(`${o}=`));
    const [name, value] = valued
      ? [valued, arg.slice(valued.length + 1)]
      : [arg, true];
    if (!OPTIONS[site].includes(name) || (VALUES[name] && value === true))
      throw new Error(
        `Unknown option ${JSON.stringify(redact(arg))}. The options here are ${OPTIONS[site].map((o) => (VALUES[o] ? `${o}=<value>` : o)).join(", ")}.`,
      );
    if (seen.has(name)) throw new Error(`${name} is given twice.`);
    if (VALUES[name] && !VALUES[name][0].test(value))
      throw new Error(`${name} takes ${VALUES[name][1]}.`);
    seen.set(name, value);
  }
  return {
    site,
    workerIsOurs: seen.has("--worker-is-ours"),
    formatChange: seen.has("--format-change"),
    firstDeploy: seen.has("--first-deploy"),
    acceptLive: seen.has("--accept-live-version"),
    build: seen.get("--build"),
    digest: seen.get("--digest"),
  };
}

/** Publishing live runs only in GitHub Actions, or as a first deploy. */
export function refuseLocalLive({ site, firstDeploy }, env) {
  if (site !== "live") return;
  const inActions = env.GITHUB_ACTIONS === "true";
  if (firstDeploy && inActions)
    throw new Error(
      "A first deploy runs from a maintainer's computer, not from the workflow.",
    );
  if (!firstDeploy && !inActions)
    throw new Error(
      "The live site is published only by the Deploy web app workflow. From a checkout, publish to staging (npm run deploy:staging) and check it (npm run deploy:verify).",
    );
}

/** `npm run build`, with this process's environment. */
function npmBuild() {
  const { status } = spawnSync("npm", ["run", "build"], { stdio: "inherit" });
  if (status !== 0) throw new Error(`The build failed (exit code ${status}).`);
}

/** A page's version, commit and build stamp, or null when it can't be read. */
async function readPage(address) {
  try {
    const answer = await fetch(address, {
      headers: { Accept: "text/html" },
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    if (!answer.ok) return null;
    const html = await answer.text();
    return { ...pageInfo(html), stamp: stampOf(html) };
  } catch {
    return null;
  }
}

/** A file's bytes as a site serves it, or null. */
async function fetchBytes(url) {
  try {
    const answer = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    return answer.status === 200
      ? Buffer.from(await answer.arrayBuffer())
      : null;
  } catch {
    return null;
  }
}

const stampOf = (html) =>
  /<meta name="build" content="([0-9a-f]{16})"/.exec(html)?.[1] ?? null;

/** Appends to a GitHub Actions file (summary or outputs), when there is one. */
const appendTo = (file, text) => file && appendFileSync(file, text);

/**
 * Runs one step. Resolves to the exit code. Everything it prints goes
 * through the secrets filter.
 */
export async function deploy(
  args,
  {
    env = process.env,
    api,
    github,
    configFile,
    build = npmBuild,
    checkout = {
      headCommit,
      releaseCheck,
      checkBuild,
      version: (commit) => webVersion(undefined, commit),
      page: (dist) => readFileSync(path.join(dist, "index.html"), "utf8"),
      file: (dist, file) => readFileSync(path.join(dist, file)),
      // main as releaseCheck just fetched it.
      mainHead: () =>
        spawnSync("git", ["rev-parse", "refs/remotes/origin/main"], {
          encoding: "utf8",
        }).stdout.trim(),
    },
    prepare = prepareStaging,
    wrangler = {},
    // First until the edge serves the commit just published (a moment
    // after Wrangler returns, it may still serve the one before), then the
    // full check.
    check = async (address, options) => {
      await waitForServed(
        () => readPage(address),
        { commit: options.commit, stamp: options.build },
        { log: (line) => console.log(redact(line)) },
      );
      return waitForCheck((signal) => verify(address, { ...options, signal }));
    },
    checkOnce = (address, options) =>
      verify(address, options).then((r) => ({ ...r, ok: !r.failed })),
    page = readPage,
    fetchFile = fetchBytes,
    digest = buildDigest,
    lastVerified = lastVerifiedCommit,
    // After going back: only that the live site serves `commit` and
    // `stamp` again counts; the version gone back to was checked when it
    // went live. It is waited for as after a publish, then the full check
    // is printed, without the header checks: the checkout's _headers is
    // the new version's, not the one gone back to.
    confirm = async (address, { commit, stamp }, log) => {
      await waitForServed(() => readPage(address), { commit, stamp }, { log });
      return waitForCheck(async (signal) => {
        const result = await verify(address, {
          commit,
          staging: false,
          headers: null,
          signal,
          log,
        });
        const back =
          result.commit === commit &&
          result.sameBuild &&
          stampOf(result.page ?? "") === stamp;
        return { failed: back ? 0 : 1, waiting: !back };
      });
    },
    formats = readFormats,
    tags = { state: tagState, release: tagRelease },
    log = (text) => console.log(redact(text)),
  } = {},
) {
  let written;
  let publishingStarted = false;
  const say = (text) => log(text);
  try {
    // Our options, and anything naming a site or a Worker, such as an old
    // habit like --staging-only.
    refuseNpmFlags(
      env,
      Object.values(OPTIONS).flat(),
      /^npm_config_.*(staging|live|worker|format|first|build|digest|accept)/,
    );
    const options = parseDeployArgs(args);
    const { site } = options;
    refuseLocalLive(options, env);
    refuseOverrides(env);
    // The build has these flags in it (src/flags.ts).
    if (env.FADEN_FLAGS)
      throw new Error(
        "Not deployed. FADEN_FLAGS is set, and would change the flags for everyone. Unset it, then run the deploy again.",
      );
    // The config is read once: the preflight, the checks, the dry run and
    // the upload all go by this.
    const { config, sites } = loadConfig(configFile);
    const address = (name) => `https://${sites[name].host}`;
    const account = { ...credentials(env), ...(api && { api }) };
    say(
      waitlistBinding(config, site, env)
        ? "The waitlist's database is bound (WAITLIST_DATABASE_ID)."
        : "WAITLIST_DATABASE_ID isn't set: no waitlist database is bound, and /api/waitlist will answer 503.",
    );
    say(
      accountsBinding(config, site, env)
        ? "The accounts' database is bound (ACCOUNTS_DATABASE_ID)."
        : "ACCOUNTS_DATABASE_ID isn't set: no accounts database is bound, and /api/account will answer 503.",
    );
    say(
      speechBinding(config, site, env)
        ? "The bucket with dictation's files is bound (SPEECH_BUCKET)."
        : "SPEECH_BUCKET isn't set: dictation's files aren't served, and /speech/* will answer 503.",
    );
    say(
      syncBinding(config, site, env)
        ? "The bucket with the locked files is bound (SYNC_BUCKET)."
        : "SYNC_BUCKET isn't set: no bucket for locked files is bound, and /api/sync will answer 503.",
    );
    written = writeConfig(config);
    // The file Wrangler will read must give every site the Worker, address
    // and build folder the preflight approves.
    if (
      JSON.stringify(loadConfig(written.file).sites) !== JSON.stringify(sites)
    )
      throw new Error(
        "Not deployed. The config written for Wrangler doesn't match the one read.",
      );
    const wranglerOptions = {
      env,
      out: (text) => say(text.trimEnd()),
      ...wrangler,
      config: written.file,
    };
    const run = (name, args) => runWrangler(name, args, wranglerOptions);

    // Sites whose address this run attaches for the first time: the
    // preflight found it not yet this Worker's.
    const attaching = new Set();
    const shared = {
      async preflight(name) {
        const report = await preflight({
          ...account,
          ...siteOptions(name, { workerIsOurs: options.workerIsOurs, sites }),
        });
        say(heading(name, sites));
        print(report);
        if (report.deployed === false) attaching.add(name);
        return blocking(report);
      },
      checkout() {
        const commit = checkout.headCommit();
        checkout.releaseCheck(undefined, { commit });
        say(`Commit ${commit}.`);
        return { commit };
      },
      async publish(name, version, commit, stamp) {
        // Wrangler must publish to the Worker the preflight checked.
        await checkTarget(name, sites[name].worker, sites[name].assets, {
          ...wranglerOptions,
        });
        say(`\nPublishing version ${version} to ${heading(name, sites)}`);
        const { code, events } = await run(
          name,
          publishArgs(version, commit, stamp),
        );
        if (code) {
          say(
            `Wrangler stopped (exit code ${code}). A publish may have happened part way.`,
          );
          return code;
        }
        confirmUpload(deployEvent(events), name, sites[name].worker);
        return 0;
      },
      check: (name, { commit, version, stamp }) => {
        say(`\nChecking ${address(name)}:\n`);
        return check(address(name), {
          commit,
          version,
          build: stamp,
          staging: name === "staging",
          newAddress: attaching.has(name),
        });
      },
    };
    /** The live page's version and commit, as the page names them. */
    const livePage = () => page(address("live"));

    let record;
    if (site === "staging") {
      record = await stagingStep(
        {
          ...shared,
          ciGate: (commit) =>
            ciGate({
              repository:
                env.GITHUB_REPOSITORY ||
                repositoryOf(
                  spawnSync("git", ["remote", "get-url", "origin"], {
                    encoding: "utf8",
                  }).stdout,
                ),
              commit,
              token: env.GITHUB_TOKEN,
              ...(github && { api: github.api, fetch: github.fetch }),
            }),
          version: (commit) => checkout.version(commit),
          build(commit, version) {
            build();
            const html = checkout.page(sites.live.assets);
            if (checkout.checkBuild(html, undefined, commit) !== version)
              throw new Error(`The build isn't version ${version}.`);
            const stamp = stampOf(html);
            if (!stamp) throw new Error("The build names no build stamp.");
            // Over what the Staging job uploads for the Live job: dist/.
            const sum = digest(sites.live.assets);
            prepare(sites.live.assets, sites.staging.assets);
            say(`Version ${version}, build ${stamp}, digest ${sum}.`);
            return { stamp, digest: sum };
          },
          async tagFree(version, commit) {
            tags.state(version, undefined, { commit });
          },
          // Said, not decided: the live step decides, so a format change
          // can be tried on staging first.
          async compare({ version, commit }) {
            const live = await livePage();
            if (!live?.version || !live?.commit)
              return [
                "The live site's version couldn't be read; the live step will compare.",
              ];
            const notes = [];
            if (compareVersions(version, live.version) < 0)
              notes.push(
                `This version is older than the live ${live.version}: the live step will refuse it.`,
              );
            const decision = formatDecision({
              live: formats(live.commit),
              next: formats(commit),
              acknowledged: false,
            });
            if (decision.changed)
              notes.push(
                `${decision.text} Try writing kept on staging from before; the Live job needs "format change" ticked.`,
              );
            return notes;
          },
        },
        { log: say },
      );
    } else {
      const live = {
        ...shared,
        readBuild(commit) {
          if (!options.firstDeploy && (!options.build || !options.digest))
            throw new Error(
              "The live step needs --build=<stamp> and --digest=<digest>, from the staging step.",
            );
          const html = checkout.page(sites.live.assets);
          const version = checkout.checkBuild(html, undefined, commit);
          const stamp = stampOf(html);
          if (!stamp)
            throw new Error("The build in dist/ names no build stamp.");
          if (options.build && stamp !== options.build)
            throw new Error(
              `The build in dist/ is ${stamp}, not ${options.build}, the one staging was given.`,
            );
          // Every file, not only the page: the build staging uploaded.
          const sum = digest(sites.live.assets);
          if (options.digest && sum !== options.digest)
            throw new Error(
              `The files in dist/ aren't the ones the Staging job uploaded (digest ${sum}, not ${options.digest}).`,
            );
          return { version, stamp, digest: sum };
        },
        async stagingNow({ commit, version, stamp }) {
          say(`\nChecking that ${address("staging")} serves this build:\n`);
          const checked = await checkOnce(address("staging"), {
            commit,
            version,
            build: stamp,
            staging: true,
          });
          if (!checked.ok) return checked;
          // What staging serves, byte for byte, is what will be uploaded.
          const dist = sites.live.assets;
          const html = checkout.page(dist);
          const entry = /\/assets\/[\w.-]+\.js/.exec(html)?.[0];
          for (const file of [
            "/index.html",
            "/sw.js",
            "/manifest.webmanifest",
            entry,
          ]) {
            const served = file && (await fetchFile(address("staging") + file));
            let local = null;
            try {
              local = file && checkout.file(dist, file);
            } catch {}
            const same = served && local && served.equals(local);
            say(
              `${same ? "ok  " : "FAIL"} staging serves ${file ?? "the entry script"} as it is in the build`,
            );
            if (!same) return { ok: false };
          }
          return { ok: true };
        },
        livePage,
        formats: async (commit) => formats(commit),
        decide: ({ live, next }) =>
          formatDecision({
            live,
            next,
            acknowledged: options.formatChange,
          }),
        liveDeployment: async () =>
          liveDeployment(
            await (async () => {
              const body = await reader(account).get(
                `/accounts/${account.account}/workers/scripts/${sites.live.worker}/deployments`,
                "Account · Workers Scripts · Read",
                { missing: true },
              );
              if (body === null) return null;
              if (!Array.isArray(body.result?.deployments))
                throw new Error("Cloudflare: unexpected answer");
              return body.result.deployments;
            })(),
          ),
        async liveVerified({ live: page, versionId }) {
          // 1. The Cloudflare version itself: its tag and message, set when
          //    it was published, name a version, commit and build.
          const body = await reader(account).get(
            `/accounts/${account.account}/workers/scripts/${sites.live.worker}/versions/${versionId}`,
            "Account · Workers Scripts · Read",
          );
          const notes = body?.result?.annotations ?? {};
          const named =
            /^web-(\d+\.\d+\.\d+) ([0-9a-f]{40}) ([0-9a-f]{16})$/.exec(
              String(notes["workers/message"] ?? ""),
            );
          const reasons = [];
          if (!named || notes["workers/tag"] !== `web-${named[1]}`)
            reasons.push(
              `Cloudflare version ${versionId} doesn't name its version, commit and build`,
            );
          else if (
            named[1] !== page.version ||
            named[2] !== page.commit ||
            named[3] !== page.stamp
          )
            reasons.push(
              `Cloudflare version ${versionId} is web-${named[1]} (commit ${named[2]}, build ${named[3]}), but the live site serves web-${page.version} (commit ${page.commit}, build ${page.stamp ?? "not named"})`,
            );
          // 2. GitHub: that commit is the last deploy that ended verified,
          //    and its tag is on it.
          if (!reasons.length) {
            const verified = await lastVerified({
              repository: env.GITHUB_REPOSITORY,
              token: env.GITHUB_TOKEN,
              ...(github && { api: github.api, fetch: github.fetch }),
            });
            if (verified !== page.commit)
              reasons.push(
                `GitHub's last successful production deployment is ${verified ? `commit ${verified}` : "none"}, not ${page.commit}`,
              );
            let tagged = false;
            try {
              tagged =
                tags.state(page.version, undefined, {
                  commit: page.commit,
                }) === "already";
            } catch {}
            if (!tagged)
              reasons.push(
                `web-${page.version} isn't tagged on ${page.commit}`,
              );
          }
          if (!reasons.length)
            return {
              ok: true,
              text: `Cloudflare version ${versionId} is web-${page.version} (commit ${page.commit}, build ${page.stamp}), which ended a deploy as verified`,
            };
          return {
            ok: false,
            text: `What is live isn't shown to be a verified deploy: ${reasons.join("; ")}. It won't be the version to go back to. If you know it is good, start the workflow again with "accept live version" ticked (the run then names the exact version it accepts); otherwise go back by hand to a verified version first (see docs/maintainers/deploying-web.md).`,
          };
        },
        tag: async (version, commit) =>
          tags.release(version, undefined, { commit }),
        async publishing(record) {
          publishingStarted = true;
          const target = record.target ?? "";
          appendTo(
            env.GITHUB_OUTPUT,
            [
              `publish=${PUBLISH_STARTED}`,
              `version=${record.version}`,
              `target=${target}`,
              `target_version=${record.before?.version ?? ""}`,
              `target_commit=${record.before?.commit ?? ""}`,
              "",
            ].join("\n"),
          );
          appendTo(
            env.GITHUB_STEP_SUMMARY,
            target
              ? `Publishing web-${record.version} to the live site now. If this job stops before it ends, go back by hand: npx wrangler rollback ${target} --message "Rolled back by hand" (web-${record.before.version}).\n\n`
              : `Publishing web-${record.version} to the live site now (first deploy).\n\n`,
          );
        },
        rollback: async (versionId, message) =>
          (
            await run("live", [
              "rollback",
              versionId,
              "--message",
              message,
              "--yes",
            ])
          ).code,
        async confirmRollback({ versionId, commit, stamp }) {
          // Cloudflare runs that version alone, and the site serves it.
          const now = await live.liveDeployment();
          const alone = now.state === "one" && now.versionId === versionId;
          say(
            `${alone ? "ok  " : "FAIL"} Cloudflare runs version ${versionId} alone`,
          );
          if (!alone) return { ok: false };
          say(`\nChecking that ${address("live")} serves ${commit} again:\n`);
          return confirm(address("live"), { commit, stamp }, say);
        },
      };
      record = await liveStep(live, {
        firstDeploy: options.firstDeploy,
        workerIsOurs: options.workerIsOurs,
        acceptLive: options.acceptLive,
        log: say,
      });
    }

    // The approved commit is published even when main has moved since.
    if (site === "live" && record.commit) {
      const main = checkout.mainHead?.();
      if (main && main !== record.commit)
        record.notes.push(
          `main has moved on to ${main} since; this run publishes its own commit, ${record.commit}.`,
        );
    }
    const text = summary(record, { stagingAddress: address("staging") });
    say(`\n${text}`);
    appendTo(env.GITHUB_STEP_SUMMARY, redact(text));
    appendTo(
      env.GITHUB_OUTPUT,
      [
        `outcome=${record.outcome}`,
        ...(record.version ? [`version=${record.version}`] : []),
        ...(record.commit ? [`commit=${record.commit}`] : []),
        ...(record.stamp ? [`build=${record.stamp}`] : []),
        ...(record.digest ? [`digest=${record.digest}`] : []),
        "",
      ].join("\n"),
    );
    if (env.GITHUB_ACTIONS === "true" && !succeeded(record))
      say(
        `::error title=${record.step === "staging" ? "Staging" : "Live site"}: ${record.outcome}::${outcomeText(record).replace(/\n/g, " ")}`,
      );
    return succeeded(record) ? 0 : 1;
  } catch (e) {
    say(e.message);
    // Once publishing has started, never "stopped before live": the
    // Outcome job then says UNKNOWN.
    if (!publishingStarted)
      appendTo(env.GITHUB_OUTPUT, `outcome=${OUTCOME.stopped}\n`);
    return 1;
  } finally {
    written?.remove();
  }
}
