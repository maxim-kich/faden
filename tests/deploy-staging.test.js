// Staging's build and settings, the deploy's options, what Wrangler is
// given, the secrets filter, and waiting for a site after a deploy. Nothing
// here runs Wrangler or reaches Cloudflare (tests/wrangler-target.test.js
// runs Wrangler's dry run).
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseOurs, target } from "../scripts/deploy-preflight.mjs";
import { parseDeployArgs, refuseLocalLive } from "../scripts/deploy-run.mjs";
import { fileURLToPath } from "node:url";
import {
  addToCatchAll,
  committedHeaders,
  headersFor,
  parseRules,
} from "../scripts/headers.mjs";
import {
  publishArgs,
  refuseNpmFlags,
  SERVED,
  WAIT,
  waitForCheck,
  waitForServed,
} from "../scripts/release.mjs";
import { redact, secretValues } from "../scripts/secrets.mjs";
import {
  prepareStaging,
  STAGING_HEADERS,
  stagingHeaders,
} from "../scripts/staging.mjs";
import {
  checkEvent,
  confirmUpload,
  loadConfig,
  overrides,
  TARGETS,
  refuseOverrides,
  wranglerArgs,
  wranglerEnv,
  writeConfig,
} from "../scripts/wrangler.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

const config = JSON.parse(
  readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/,(\s*[}\]])/g, "$1"),
);

function folder(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "faden-staging-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
/** Every file under `dir`, with its bytes. */
const files = (dir) =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const file = path.join(entry.parentPath, entry.name);
        return [path.relative(dir, file), readFileSync(file).toString("hex")];
      }),
  );

test("the sites are read from wrangler.jsonc", () => {
  assert.deepEqual(target(), {
    site: "live",
    worker: "writer",
    host: "writer.fdn.md",
    zone: "fdn.md",
  });
  assert.deepEqual(target("staging"), {
    site: "staging",
    worker: "writer-staging",
    host: "staging.writer.fdn.md",
    zone: "fdn.md",
  });
  assert.throws(() => target("preview"), /no site/);
});

test("staging is served as the live site is, from its own copy of the build", () => {
  const staging = config.env.staging;
  assert.deepEqual(Object.keys(config.env), ["staging"]);
  assert.deepEqual({ ...staging.assets, directory: "dist" }, config.assets);
  assert.equal(staging.assets.directory, "dist-staging");
  assert.deepEqual(staging.routes, [
    { pattern: "staging.writer.fdn.md", custom_domain: true },
  ]);
  for (const key of ["workers_dev", "preview_urls", "observability"])
    assert.deepEqual(staging[key], config[key], key);
  // The waitlist's limit on requests, the same, with its own counter.
  assert.deepEqual(
    staging.ratelimits.map(({ namespace_id, ...rest }) => rest),
    config.ratelimits.map(({ namespace_id, ...rest }) => rest),
  );
  assert.notEqual(
    staging.ratelimits[0].namespace_id,
    config.ratelimits[0].namespace_id,
  );
  // The same confirmation email and daily clean-up of the waitlist.
  assert.deepEqual(staging.triggers, config.triggers);
  // Each site says which it is, for the waitlist's database check.
  assert.deepEqual(config.vars, { SITE: "live" });
  assert.deepEqual(staging.vars, { SITE: "staging" });
  // Main, compatibility date and everything else come from the top level.
  assert.deepEqual(Object.keys(staging).sort(), [
    "assets",
    "name",
    "observability",
    "preview_urls",
    "ratelimits",
    "routes",
    "triggers",
    "vars",
    "workers_dev",
  ]);
});

const PATHS = [
  "/",
  "/index.html",
  "/some/where",
  "/sw.js",
  "/assets/index-abc123.js",
];

test("staging's headers file gives every address all of the live site's headers, and two more", () => {
  const committed = committedHeaders();
  const live = parseRules(committed);
  const staging = parseRules(stagingHeaders(committed));
  // Still one rule per path: a second "/*" would replace the first.
  assert.deepEqual(
    staging.map((r) => r.path),
    live.map((r) => r.path),
  );
  const extra = Object.fromEntries(
    Object.entries(STAGING_HEADERS).map(([n, v]) => [n.toLowerCase(), v]),
  );
  for (const path of PATHS) {
    const want = headersFor(live, path);
    assert.ok(want["content-security-policy"], path);
    assert.ok(want["strict-transport-security"], path);
    assert.ok(want["cache-control"], path);
    assert.deepEqual(headersFor(staging, path), { ...want, ...extra }, path);
  }
  assert.equal(
    headersFor(live, "/assets/index-abc123.js")["cache-control"],
    "public, max-age=31536000, immutable",
  );
  assert.equal(headersFor(live, "/sw.js")["cache-control"], "no-cache");
  // The page's own rule, which replaces the Cache-Control of "/*", is kept
  // as it is on staging.
  assert.equal(
    headersFor(live, "/index.html")["cache-control"],
    "no-cache, no-transform",
  );
  assert.equal(
    headersFor(staging, "/index.html")["cache-control"],
    "no-cache, no-transform",
  );
  assert.equal(
    headersFor(staging, "/index.html")["x-robots-tag"],
    "noindex, nofollow",
  );
  // The rest of the file is as it was.
  const added = stagingHeaders(committed)
    .split("\n")
    .filter((line) => !committed.split("\n").includes(line));
  assert.deepEqual(added, [
    "  X-Robots-Tag: noindex, nofollow",
    "  X-Faden-Site: staging",
  ]);
});

test("reviewer's case: staging given the live Worker's name or address in the config is refused", (t) => {
  const { config } = loadConfig();
  const dir = folder(t);
  const write = (change) => {
    const copy = structuredClone(config);
    change(copy);
    const file = path.join(dir, "wrangler.jsonc");
    writeFileSync(file, JSON.stringify(copy));
    return () => loadConfig(file);
  };
  for (const [change, says] of [
    [
      (c) => {
        c.env.staging.name = "writer";
        c.env.staging.routes = [
          { pattern: "writer.fdn.md", custom_domain: true },
        ];
      },
      /gives staging the Worker "writer" at writer\.fdn\.md; it must be "writer-staging" at staging\.writer\.fdn\.md/,
    ],
    [
      (c) => (c.env.staging.name = "writer"),
      /gives staging the Worker "writer"/,
    ],
    [
      (c) =>
        (c.env.staging.routes = [
          { pattern: "writer.fdn.md", custom_domain: true },
        ]),
      /at writer\.fdn\.md; it must be/,
    ],
    [
      (c) => (c.name = "writer-staging"),
      /gives the live site the Worker "writer-staging"/,
    ],
    [
      (c) => (c.env.staging.assets.directory = c.assets.directory),
      /both sites the same build folder/,
    ],
  ])
    assert.throws(write(change), says);
  assert.deepEqual(TARGETS, {
    live: { worker: "writer", host: "writer.fdn.md" },
    staging: { worker: "writer-staging", host: "staging.writer.fdn.md" },
  });
  assert.ok(Object.isFrozen(TARGETS) && Object.isFrozen(TARGETS.staging));
});

test("headers are read as Wrangler's parser reads them", () => {
  // A second rule for the same path replaces the first: why staging's
  // headers go inside the "/*" rule.
  const twice = parseRules("/*\n  A: 1\n  B: 2\n/*\n  C: 3\n");
  assert.deepEqual(headersFor(twice, "/x"), { c: "3" });
  // A header named twice in a rule is joined; matching rules add up; "!"
  // removes what an earlier rule set.
  const rules = parseRules(
    "# note\n/*\n  A: 1\n  a: 2\n  B: x\n/assets/*\n  ! B\n  B: y\n/exact\n  C: z\n",
  );
  assert.deepEqual(headersFor(rules, "/"), { a: "1, 2", b: "x" });
  assert.deepEqual(headersFor(rules, "/assets/f.js"), { a: "1, 2", b: "y" });
  assert.deepEqual(headersFor(rules, "/exact"), { a: "1, 2", b: "x", c: "z" });
  assert.throws(() => parseRules("/a/*/b\n  A: 1\n"), /doesn't know/);
  assert.throws(() => parseRules("A: 1\n"), /before any path/);
  // Only one "/*" rule can take staging's headers.
  assert.throws(() => addToCatchAll("/x\n  A: 1\n", {}), /exactly one/);
  assert.throws(
    () => addToCatchAll("/*\n  A: 1\n/*\n  B: 2\n", {}),
    /exactly one "\/\*" rule, and has 2/,
  );
  assert.equal(
    addToCatchAll("/*\n  A: 1\n\n# later\n/b/*\n  B: 2\n", { X: "y" }),
    "/*\n  A: 1\n  X: y\n\n# later\n/b/*\n  B: 2\n",
  );
});

test("the staging build is the build, byte for byte, but for its headers file", (t) => {
  const dir = folder(t);
  const dist = path.join(dir, "dist");
  const out = path.join(dir, "dist-staging");
  mkdirSync(path.join(dist, "assets"), { recursive: true });
  writeFileSync(path.join(dist, "index.html"), "<p>page</p>");
  writeFileSync(path.join(dist, "assets", "a-1.js"), Buffer.from([0, 255, 7]));
  writeFileSync(path.join(dist, "_headers"), "/*\n  A: b\n");
  // Whatever was left from before goes.
  mkdirSync(out);
  writeFileSync(path.join(out, "old.js"), "old");
  prepareStaging(dist, out);
  const before = files(dist);
  const after = files(out);
  assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort());
  for (const file of Object.keys(before))
    if (file !== "_headers") assert.equal(after[file], before[file], file);
  assert.equal(
    readFileSync(path.join(out, "_headers"), "utf8"),
    "/*\n  A: b\n  X-Robots-Tag: noindex, nofollow\n  X-Faden-Site: staging\n",
  );
  // The build itself is unchanged.
  assert.equal(
    readFileSync(path.join(dist, "_headers"), "utf8"),
    "/*\n  A: b\n",
  );
  // Without _headers, or without one "/*" rule, there is no staging build.
  writeFileSync(path.join(dist, "_headers"), "/x\n  A: b\n");
  assert.throws(() => prepareStaging(dist, out), /exactly one/);
  rmSync(path.join(dist, "_headers"));
  assert.throws(() => prepareStaging(dist, out));
});

test("the deploy's step is always named, and its options taken only exactly as written", () => {
  const plain = {
    workerIsOurs: false,
    formatChange: false,
    firstDeploy: false,
    acceptLive: false,
    build: undefined,
    digest: undefined,
  };
  assert.deepEqual(parseDeployArgs(["staging"]), { site: "staging", ...plain });
  assert.deepEqual(parseDeployArgs(["staging", "--worker-is-ours"]), {
    site: "staging",
    ...plain,
    workerIsOurs: true,
  });
  assert.deepEqual(
    parseDeployArgs(["live", "--build=0123456789abcdef", "--format-change"]),
    { site: "live", ...plain, build: "0123456789abcdef", formatChange: true },
  );
  assert.deepEqual(parseDeployArgs(["live", "--first-deploy"]), {
    site: "live",
    ...plain,
    firstDeploy: true,
  });
  // No step, or not first: refused, never taken to mean live.
  for (const args of [[], ["--worker-is-ours"], ["Live"], ["preview"]])
    assert.throws(
      () => parseDeployArgs(args),
      /The first argument names the step/,
      args.join(" "),
    );
  for (const [args, says] of [
    [["live", "staging"], /Unknown option "staging"/],
    [["live", "--staging-only"], /Unknown option "--staging-only"/],
    [["live", "--worker-is-ours-typo"], /Unknown option/],
    [["live", "--worker-is-ours=live"], /Unknown option/],
    [["live", "--worker-is-ours", "--worker-is-ours"], /given twice/],
    [["live", "--name", "x"], /Unknown option "--name"/],
    // Live's options aren't staging's.
    [["staging", "--format-change"], /Unknown option "--format-change"/],
    [["staging", "--first-deploy"], /Unknown option/],
    [["staging", "--build=0123456789abcdef"], /Unknown option/],
    [["live", "--build"], /Unknown option "--build"/],
    [["live", "--build=junk"], /--build takes the 16-character build stamp/],
    [["live", "--digest=abc"], /--digest takes the 64-character build digest/],
    [["staging", "--accept-live-version"], /Unknown option/],
    [["live", "--build=0123456789ABCDEF"], /build stamp/],
    [
      ["live", "--build=0123456789abcdef", "--build=0123456789abcdef"],
      /given twice/,
    ],
  ])
    assert.throws(() => parseDeployArgs(args), says, args.join(" "));
});

test("the live site is published only in GitHub Actions, except a first deploy, which never is", () => {
  const actions = { GITHUB_ACTIONS: "true" };
  refuseLocalLive({ site: "live", firstDeploy: false }, actions);
  refuseLocalLive({ site: "live", firstDeploy: true }, {});
  refuseLocalLive({ site: "staging", firstDeploy: false }, {});
  refuseLocalLive({ site: "staging", firstDeploy: false }, actions);
  assert.throws(
    () => refuseLocalLive({ site: "live", firstDeploy: false }, {}),
    /published only by the Deploy web app workflow/,
  );
  assert.throws(
    () =>
      refuseLocalLive(
        { site: "live", firstDeploy: false },
        { GITHUB_ACTIONS: "1" },
      ),
    /only by the Deploy web app workflow/,
  );
  assert.throws(
    () => refuseLocalLive({ site: "live", firstDeploy: true }, actions),
    /first deploy runs from a maintainer's computer/,
  );
});

test("npm taking an option for itself stops a run, before anything else", () => {
  const options = ["--worker-is-ours", "--live", "--staging"];
  // npm run deploy --worker-is-ours: the script sees no argument at all.
  for (const name of [
    "npm_config_worker_is_ours",
    "npm_config_staging",
    "npm_config_live",
  ])
    assert.throws(
      () => refuseNpmFlags({ [name]: "" }, options),
      /as its own setting, so the script never saw it\. Put "--" before/,
      name,
    );
  // Carried over from the review: a name in capitals is caught too.
  assert.throws(
    () => refuseNpmFlags({ NPM_CONFIG_WORKER_IS_OURS: "" }, options),
    /npm took --worker-is-ours/,
  );
  assert.throws(
    () =>
      refuseNpmFlags(
        { Npm_Config_Staging_Only: "" },
        options,
        /^npm_config_.*staging/,
      ),
    /npm took --staging-only/,
  );
  // npm's own settings are not options of ours.
  refuseNpmFlags(
    { npm_config_cache: "/x", npm_config_user_agent: "npm/9" },
    options,
  );
});

test("the config is read once, with its paths made absolute; an account, a compliance region or any environment but staging (reviewer's case: env.live) is refused", (t) => {
  const { config, sites } = loadConfig();
  assert.ok(path.isAbsolute(config.main));
  assert.equal(config.$schema, undefined);
  assert.equal(sites.live.assets, path.join(root, "dist"));
  assert.equal(sites.staging.assets, path.join(root, "dist-staging"));
  assert.deepEqual(
    { ...sites.staging, assets: undefined },
    { ...target("staging"), assets: undefined },
  );
  // The file Wrangler gets is that content, outside the checkout.
  const written = writeConfig(config);
  t.after(written.remove);
  assert.ok(!written.file.startsWith(root));
  assert.deepEqual(JSON.parse(readFileSync(written.file, "utf8")), config);
  const dir = folder(t);
  const bad = (change) => {
    const copy = structuredClone(config);
    change(copy);
    const file = path.join(dir, "wrangler.jsonc");
    writeFileSync(file, JSON.stringify(copy));
    return () => loadConfig(file);
  };
  assert.throws(
    bad((c) => (c.account_id = "x")),
    /names account_id/,
  );
  assert.throws(
    bad((c) => (c.env.staging.account_id = "x")),
    /names account_id/,
  );
  assert.throws(
    bad((c) => c.env.staging.routes.push({ pattern: "x.fdn.md" })),
    /one custom-domain route/,
  );
  assert.throws(
    bad((c) => (c.routes = [{ pattern: "writer.fdn.md" }])),
    /one custom-domain route/,
  );
  // Reviewer's case: an env.live block, which the preflight would have
  // taken for the live site while Wrangler read the top level.
  assert.throws(
    bad(
      (c) =>
        (c.env.live = {
          ...structuredClone(c.env.staging),
          name: "writer-other",
          routes: [{ pattern: "other.fdn.md", custom_domain: true }],
        }),
    ),
    /exactly one environment, "staging", and has: staging, live/,
  );
  assert.throws(
    bad((c) => delete c.env.staging),
    /and has: none/,
  );
  assert.throws(
    bad((c) => (c.env.preview = c.env.staging)),
    /exactly one environment/,
  );
  // A compliance region sends Wrangler to another API.
  assert.throws(
    bad((c) => (c.compliance_region = "fedramp_high")),
    /names compliance_region/,
  );
  assert.throws(
    bad((c) => (c.env.staging.compliance_region = "fedramp_high")),
    /names compliance_region/,
  );
});

test("the preflight's options are taken only exactly as written", () => {
  assert.deepEqual(parseOurs([]), []);
  assert.deepEqual(parseOurs(["--worker-is-ours=staging"]), ["staging"]);
  assert.deepEqual(
    parseOurs(["--worker-is-ours=live", "--worker-is-ours=staging"]),
    ["live", "staging"],
  );
  for (const args of [
    ["--worker-is-ours"],
    ["--worker-is-ours=other"],
    ["--worker-is-ours-typo=live"],
    ["--worker-is-ours=live=extra"],
    ["--staging-only"],
  ])
    assert.throws(() => parseOurs(args), /Unknown option/, args.join(" "));
  assert.throws(
    () => parseOurs(["--worker-is-ours=live", "--worker-is-ours=live"]),
    /twice/,
  );
});

test("Wrangler is told the site's environment, the config and an empty .env file on every call", () => {
  const commit = "e".repeat(40);
  // The message names the commit and the build: what a later deploy reads
  // to know exactly which build a Cloudflare version is.
  assert.deepEqual(publishArgs("0.1.9", commit, "0123456789abcdef"), [
    "deploy",
    "--tag",
    "web-0.1.9",
    "--message",
    `web-0.1.9 ${commit} 0123456789abcdef`,
  ]);
  assert.deepEqual(wranglerArgs("live", ["deploy"], "/c/wrangler.jsonc"), [
    "deploy",
    "--config",
    "/c/wrangler.jsonc",
    "--env-file",
    os.devNull,
  ]);
  assert.deepEqual(wranglerArgs("staging", ["deploy"], "/c/wrangler.jsonc"), [
    "deploy",
    "--env",
    "staging",
    "--config",
    "/c/wrangler.jsonc",
    "--env-file",
    os.devNull,
  ]);
});

const TOKEN = "made-up-deploy-token-123";
const SETUP = "made-up-setup-token-456";
const ACCOUNT = "AbCdEf0123456789abcdef0123456789";
const GITHUB = "ghs_madeUpGitHubToken";

test("Wrangler gets only the deploy token, the account and PATH, and settings chosen here", () => {
  const hostile = {
    CLOUDFLARE_API_TOKEN: TOKEN,
    CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
    CLOUDFLARE_SETUP_TOKEN: SETUP,
    GITHUB_TOKEN: GITHUB,
    PATH: "/bin",
    HOME: "/nonexistent/home",
    CLOUDFLARE_ENV: "staging",
    WRANGLER_CI_OVERRIDE_NAME: "writer",
    NODE_OPTIONS: "--require /tmp/x.js",
    WRANGLER_OUTPUT_FILE_PATH: "/tmp/out",
  };
  assert.deepEqual(wranglerEnv(hostile, "/tmp/empty-home"), {
    CLOUDFLARE_API_TOKEN: TOKEN,
    CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
    PATH: "/bin",
    HOME: "/tmp/empty-home",
    XDG_CONFIG_HOME: "/tmp/empty-home",
    CI: "true",
    WRANGLER_WRITE_LOGS: "false",
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_SEND_ERROR_REPORTS: "false",
  });
});

test("a deploy refuses to start while a variable would change Wrangler's target", () => {
  for (const name of [
    "CLOUDFLARE_ENV",
    "WRANGLER_CI_OVERRIDE_NAME",
    "WRANGLER_CI_MATCH_TAG",
    "WRANGLER_CI_GENERATE_PREVIEW_ALIAS",
    "WORKERS_CI_BRANCH",
    "CLOUDFLARE_API_KEY",
    "CLOUDFLARE_EMAIL",
    "CLOUDFLARE_AUTH_PROFILE",
    "CLOUDFLARE_COMPLIANCE_REGION",
    "WRANGLER_API_ENVIRONMENT",
    "CLOUDFLARE_API_HEADERS",
    "WRANGLER_OUTPUT_FILE_PATH",
    "WRANGLER_LOG_PATH",
    "WRANGLER_SOMETHING_NEW",
    "CF_ANYTHING",
    "OPEN_NEXT_DEPLOY",
    "NODE_OPTIONS",
    // Carried over from the review: proxies between the checks and Cloudflare.
    "NODE_USE_ENV_PROXY",
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "ALL_PROXY",
  ]) {
    assert.deepEqual(overrides({ [name]: "x" }), [name]);
    assert.throws(
      () => refuseOverrides({ CLOUDFLARE_API_TOKEN: TOKEN, [name]: "x" }),
      new RegExp(`would change what Wrangler publishes, or where: ${name}\\.`),
    );
  }
  // These change nothing; an empty variable counts as unset.
  assert.deepEqual(
    overrides({
      CLOUDFLARE_API_TOKEN: TOKEN,
      CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
      CLOUDFLARE_SETUP_TOKEN: SETUP,
      WRANGLER_SEND_METRICS: "false",
      CLOUDFLARE_ENV: "",
      GITHUB_TOKEN: GITHUB,
      PATH: "/bin",
    }),
    [],
  );
  // Another API for the preflight than Wrangler's is refused, whatever it
  // is: the tests give the deploy its API as a parameter instead.
  for (const api of ["http://127.0.0.1:9999", "https://api.example.com"])
    assert.deepEqual(overrides({ CLOUDFLARE_API_BASE_URL: api }), [
      "CLOUDFLARE_API_BASE_URL",
    ]);
});

/**
 * The environment of a step on a GitHub-hosted ubuntu-24.04 runner, as
 * `npm run deploy` sees it: GitHub's default variables, what the runner
 * image sets, and what npm adds. Names from GitHub's documentation of
 * default environment variables and the runner image's list; values are
 * made up.
 */
const HOSTED_RUNNER = Object.fromEntries(
  [
    "CI",
    "GITHUB_ACTION",
    "GITHUB_ACTION_PATH",
    "GITHUB_ACTION_REPOSITORY",
    "GITHUB_ACTIONS",
    "GITHUB_ACTOR",
    "GITHUB_ACTOR_ID",
    "GITHUB_API_URL",
    "GITHUB_BASE_REF",
    "GITHUB_ENV",
    "GITHUB_EVENT_NAME",
    "GITHUB_EVENT_PATH",
    "GITHUB_GRAPHQL_URL",
    "GITHUB_HEAD_REF",
    "GITHUB_JOB",
    "GITHUB_OUTPUT",
    "GITHUB_PATH",
    "GITHUB_REF",
    "GITHUB_REF_NAME",
    "GITHUB_REF_PROTECTED",
    "GITHUB_REF_TYPE",
    "GITHUB_REPOSITORY",
    "GITHUB_REPOSITORY_ID",
    "GITHUB_REPOSITORY_OWNER",
    "GITHUB_REPOSITORY_OWNER_ID",
    "GITHUB_RETENTION_DAYS",
    "GITHUB_RUN_ATTEMPT",
    "GITHUB_RUN_ID",
    "GITHUB_RUN_NUMBER",
    "GITHUB_SERVER_URL",
    "GITHUB_SHA",
    "GITHUB_STEP_SUMMARY",
    "GITHUB_TRIGGERING_ACTOR",
    "GITHUB_WORKFLOW",
    "GITHUB_WORKFLOW_REF",
    "GITHUB_WORKFLOW_SHA",
    "GITHUB_WORKSPACE",
    "GITHUB_STATE",
    "GITHUB_TOKEN",
    "RUNNER_ARCH",
    "RUNNER_DEBUG",
    "RUNNER_ENVIRONMENT",
    "RUNNER_NAME",
    "RUNNER_OS",
    "RUNNER_TEMP",
    "RUNNER_TOOL_CACHE",
    "RUNNER_TRACKING_ID",
    "RUNNER_WORKSPACE",
    "ACTIONS_RUNTIME_TOKEN",
    "ACTIONS_RUNTIME_URL",
    "ACTIONS_CACHE_URL",
    "ACTIONS_RESULTS_URL",
    "ACTIONS_ORCHESTRATION_ID",
    "ACTIONS_ID_TOKEN_REQUEST_URL",
    "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
    "ImageOS",
    "ImageVersion",
    "AGENT_TOOLSDIRECTORY",
    "ACCEPT_EULA",
    "ANDROID_HOME",
    "ANDROID_NDK",
    "ANDROID_NDK_HOME",
    "ANDROID_NDK_LATEST_HOME",
    "ANDROID_NDK_ROOT",
    "ANDROID_SDK_ROOT",
    "ANT_HOME",
    "AZURE_EXTENSION_DIR",
    "BOOTSTRAP_HASKELL_NONINTERACTIVE",
    "CHROMEWEBDRIVER",
    "CHROME_BIN",
    "CONDA",
    "DEBIAN_FRONTEND",
    "DOTNET_MULTILEVEL_LOOKUP",
    "DOTNET_NOLOGO",
    "DOTNET_SKIP_FIRST_TIME_EXPERIENCE",
    "EDGEWEBDRIVER",
    "GECKOWEBDRIVER",
    "GHCUP_INSTALL_BASE_PREFIX",
    "GOROOT_1_22_X64",
    "GOROOT_1_23_X64",
    "GRADLE_HOME",
    "HOMEBREW_CLEANUP_PERIODIC_FULL_DAYS",
    "HOMEBREW_NO_AUTO_UPDATE",
    "INVOCATION_ID",
    "JAVA_HOME",
    "JAVA_HOME_8_X64",
    "JAVA_HOME_11_X64",
    "JAVA_HOME_17_X64",
    "JAVA_HOME_21_X64",
    "JOURNAL_STREAM",
    "LANG",
    "LEIN_HOME",
    "LEIN_JAR",
    "NVM_DIR",
    "PIPX_BIN_DIR",
    "PIPX_HOME",
    "POWERSHELL_DISTRIBUTION_CHANNEL",
    "SELENIUM_JAR_PATH",
    "SGX_AESM_ADDR",
    "SHELL",
    "SWIFT_PATH",
    "SYSTEMD_EXEC_PID",
    "USER",
    "VCPKG_INSTALLATION_ROOT",
    "HOME",
    "PATH",
    "PWD",
    "SHLVL",
    "XDG_CONFIG_HOME",
    "XDG_RUNTIME_DIR",
    // npm run adds these.
    "npm_command",
    "npm_config_cache",
    "npm_config_global_prefix",
    "npm_config_globalconfig",
    "npm_config_init_module",
    "npm_config_local_prefix",
    "npm_config_metrics_registry",
    "npm_config_node_gyp",
    "npm_config_noproxy",
    "npm_config_prefix",
    "npm_config_user_agent",
    "npm_config_userconfig",
    "npm_execpath",
    "npm_lifecycle_event",
    "npm_lifecycle_script",
    "npm_node_execpath",
    "npm_package_json",
    "npm_package_name",
    "npm_package_version",
    "INIT_CWD",
    "NODE",
    "COLOR",
    "EDITOR",
    // The deploy step's own secrets.
    "CLOUDFLARE_API_TOKEN",
    "CLOUDFLARE_ACCOUNT_ID",
  ].map((name) => [name, `value-of-${name}`]),
);

test("a GitHub-hosted runner's default environment doesn't stop the deploy", () => {
  assert.deepEqual(overrides(HOSTED_RUNNER), []);
  refuseOverrides(HOSTED_RUNNER);
  // Nor does the npm guard: none of npm's own settings is an option of ours.
  refuseNpmFlags(
    HOSTED_RUNNER,
    [
      "--worker-is-ours",
      "--format-change",
      "--first-deploy",
      "--accept-live-version",
      "--build",
      "--digest",
    ],
    /^npm_config_.*(staging|live|worker|format|first|build|digest|accept)/,
  );
  // And the live step runs there.
  refuseLocalLive(
    { site: "live", firstDeploy: false },
    { ...HOSTED_RUNNER, GITHUB_ACTIONS: "true" },
  );
  // The caller's home and config folders never reach Wrangler.
  for (const name of [
    "HOME",
    "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME",
    "XDG_DATA_HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
  ]) {
    assert.deepEqual(overrides({ [name]: "/somewhere" }), [], name);
    const given = wranglerEnv({ [name]: "/somewhere" }, "/tmp/empty-home");
    assert.ok(!Object.values(given).includes("/somewhere"), name);
  }
});

test("Wrangler's deploy event must name the Worker the preflight checked", () => {
  const event = (worker_name, wrangler_environment, overridden = false) => ({
    type: "deploy",
    worker_name,
    wrangler_environment,
    worker_name_overridden: overridden,
  });
  checkEvent(event("writer", undefined), "live", "writer");
  checkEvent(event("writer-staging", "staging"), "staging", "writer-staging");
  for (const [given, site, worker] of [
    [event("writer", undefined), "staging", "writer-staging"],
    [event("writer-staging", "staging"), "live", "writer"],
    [event("writer", "staging"), "staging", "writer-staging"],
    [event("writer", undefined, true), "live", "writer"],
    [null, "live", "writer"],
  ]) {
    assert.throws(
      () => checkEvent(given, site, worker),
      /Nothing was uploaded/,
      JSON.stringify(given),
    );
    // After a real upload, it can't say that.
    assert.throws(
      () => confirmUpload(given, site, worker),
      (e) =>
        /couldn't be confirmed: a publish may have happened/.test(e.message) &&
        !/Nothing was uploaded/.test(e.message),
    );
  }
  confirmUpload(event("writer", undefined), "live", "writer");
  // A Worker name that isn't one is never printed.
  assert.throws(
    () => checkEvent(event("x\nToken: abc", undefined), "live", "writer"),
    /names the Worker \(not said\)/,
  );
});

test("no token, account ID or other 32-character ID is printed, however it is split", () => {
  const env = {
    CLOUDFLARE_API_TOKEN: TOKEN,
    CLOUDFLARE_SETUP_TOKEN: SETUP,
    CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
    GITHUB_TOKEN: GITHUB,
  };
  const secrets = secretValues(env);
  assert.deepEqual(secrets.sort(), [ACCOUNT, GITHUB, SETUP, TOKEN].sort());
  const text = `account ${ACCOUNT.toLowerCase()} token ${TOKEN} setup ${SETUP} gh ${GITHUB} zone ${"f".repeat(32)} https://user:pw@example.com/x`;
  const out = redact(text, secrets);
  for (const secret of [
    ACCOUNT,
    ACCOUNT.toLowerCase(),
    TOKEN,
    SETUP,
    GITHUB,
    "f".repeat(32),
    "user:pw",
  ])
    assert.ok(!out.includes(secret), out);
  // Split across lines, wrapped with indentation, or coloured.
  for (const split of [
    `${TOKEN.slice(0, 9)}\n${TOKEN.slice(9)}`,
    `${TOKEN.slice(0, 5)}\r\n    ${TOKEN.slice(5)}`,
    `${TOKEN.slice(0, 3)}\x1b[33m${TOKEN.slice(3)}\x1b[0m`,
    `${ACCOUNT.slice(0, 16)}\n${ACCOUNT.slice(16)}`,
  ]) {
    const hidden = redact(`before ${split} after`, secrets);
    assert.match(hidden, /^before \[hidden\]/, JSON.stringify(split));
    assert.ok(!hidden.includes(TOKEN.slice(5)));
  }
  // An error, with its message and stack.
  const error = new Error(`Failed for account ${ACCOUNT} with ${TOKEN}`);
  const shown = redact(error, secrets);
  assert.match(shown, /^Error: Failed for account \[hidden\] with \[hidden\]/);
  assert.ok(!shown.includes(TOKEN) && !shown.includes(ACCOUNT));
  // Commits and Worker version IDs stay readable.
  const commit = "a".repeat(40);
  const id = "0123abcd-4567-89ab-cdef-0123456789ab";
  assert.equal(redact(`${commit} ${id}`, secrets), `${commit} ${id}`);
  assert.deepEqual(secretValues({ CLOUDFLARE_API_TOKEN: "" }), []);
});

test("reviewer's case: a secret split by an escaped line break, as in a JSON string, is taken out too", () => {
  const secrets = [TOKEN, ACCOUNT];
  // Real white space, which JSON.stringify writes as \n, \r, \t.
  for (const gap of ["\n", "\r\n", "\t", "\n  "]) {
    const json = JSON.stringify({
      message: `auth ${TOKEN.slice(0, 6)}${gap}${TOKEN.slice(6)} for ${ACCOUNT.slice(0, 10)}${gap}${ACCOUNT.slice(10)}`,
    });
    assert.ok(!/\s/.test(json.slice(1, -1).replace(/ /g, "")), "escaped");
    assert.equal(
      redact(json, secrets),
      JSON.stringify({ message: "auth [hidden] for [hidden]" }),
      JSON.stringify(gap),
    );
  }
  // Escaped by hand as \u000a.
  assert.equal(
    redact(`"${TOKEN.slice(0, 4)}\\u000a${TOKEN.slice(4)}"`, secrets),
    '"[hidden]"',
  );
  // A JSON.stringify'd split token (a real line break becomes \n).
  const quoted = JSON.stringify(`${TOKEN.slice(0, 9)}\n${TOKEN.slice(9)}`);
  assert.equal(redact(quoted, secrets), '"[hidden]"');
});

test("after a publish, the site is asked every few seconds until it serves the commit 3 reads in a row, for at most SERVED.limit, and the wait is said in one line", async () => {
  assert.deepEqual(SERVED, { limit: 90000, every: 3000, inARow: 3 });
  const NEW = "a".repeat(40);
  const OLD = "b".repeat(40);
  let clock = 0;
  let slept = [];
  let lines = [];
  const options = {
    now: () => clock,
    sleep: async (ms) => {
      slept.push(ms);
      clock += ms;
    },
    log: (line) => lines.push(line),
  };
  /** Answers in turn, then the last one again; each read takes 100 ms. */
  const pages = (list) => {
    const left = [...list];
    return async () => {
      clock += 100;
      return left.length > 1 ? left.shift() : left[0];
    };
  };
  const fresh = { commit: NEW, stamp: "1".repeat(16) };
  const stale = { commit: OLD, stamp: "2".repeat(16) };
  // Served at once: still read 3 times, 3 s apart.
  assert.deepEqual(
    await waitForServed(pages([fresh]), { commit: NEW }, options),
    { served: true, waited: 6 },
  );
  assert.deepEqual(slept, [3000, 3000]);
  assert.deepEqual(lines, [
    `The site serves commit ${NEW}, 3 reads in a row (waited 6 s).`,
  ]);
  // The edge serves the version before for a moment; no answer counts as
  // not yet too.
  clock = 0;
  slept = [];
  lines = [];
  const later = await waitForServed(
    pages([stale, null, stale, fresh]),
    { commit: NEW, stamp: fresh.stamp },
    options,
  );
  assert.deepEqual(later, { served: true, waited: 16 });
  assert.deepEqual(slept, Array(5).fill(3000));
  assert.deepEqual(lines, [
    `The site serves commit ${NEW}, 3 reads in a row (waited 16 s).`,
  ]);
  // The edge flips back to the version before: the count starts again.
  clock = 0;
  slept = [];
  lines = [];
  const flipping = await waitForServed(
    pages([fresh, stale, fresh, fresh, stale, fresh]),
    { commit: NEW },
    options,
  );
  assert.deepEqual(flipping, { served: true, waited: 22 });
  assert.equal(slept.length, 7);
  // The commit with another build isn't it.
  clock = 0;
  slept = [];
  lines = [];
  const otherBuild = await waitForServed(
    pages([{ commit: NEW, stamp: "3".repeat(16) }]),
    { commit: NEW, stamp: fresh.stamp },
    options,
  );
  assert.equal(otherBuild.served, false);
  // Never served: it gives up within the limit and says so.
  clock = 0;
  slept = [];
  lines = [];
  const never = await waitForServed(pages([stale]), { commit: NEW }, options);
  assert.equal(never.served, false);
  assert.ok(clock <= SERVED.limit);
  assert.ok(slept.length >= 25);
  assert.equal(lines.length, 1);
  assert.match(
    lines[0],
    /didn't serve commit a{40} 3 reads in a row within 90 s/,
  );
});

test("a site is checked again only while a deploy still spreads, for at most WAIT.limit, the checks' own time included", async () => {
  assert.deepEqual(WAIT, { limit: 300000, every: 30000 });
  let clock = 0;
  const slept = [];
  const options = {
    now: () => clock,
    sleep: async (ms) => {
      slept.push(ms);
      clock += ms;
    },
    log: () => {},
  };
  /** Answers in turn; each check takes `takes` ms of the clock. */
  const answers = (list, takes = 0) => {
    const left = [...list];
    return async () => {
      clock += takes;
      return left.shift();
    };
  };
  const spreading = { failed: 1, waiting: true };
  const broken = { failed: 1, waiting: false };
  const fine = { failed: 0, waiting: false };
  assert.equal((await waitForCheck(answers([fine]), options)).ok, true);
  assert.deepEqual(slept, []);
  const later = await waitForCheck(
    answers([spreading, spreading, fine]),
    options,
  );
  assert.equal(later.ok, true);
  assert.deepEqual(slept, [30000, 30000]);
  // A real failure ends it at once.
  slept.length = 0;
  assert.equal(
    (await waitForCheck(answers([spreading, broken, fine]), options)).ok,
    false,
  );
  assert.deepEqual(slept, [30000]);
  // Never done spreading: the limit counts the waits...
  clock = 0;
  slept.length = 0;
  const never = await waitForCheck(async () => spreading, options);
  assert.equal(never.ok, false);
  assert.equal(slept.length, 9);
  assert.ok(clock <= WAIT.limit);
  // ...and the checks' own time: 40 s checks leave room for fewer tries.
  clock = 0;
  slept.length = 0;
  const slow = await waitForCheck(
    answers(Array(20).fill(spreading), 40000),
    options,
  );
  assert.equal(slow.ok, false);
  assert.equal(slept.length, 4);
  // A check still running at the limit fails; it isn't waited for.
  const hung = await waitForCheck(() => new Promise(() => {}), {
    limit: 50,
    log: () => {},
  });
  assert.deepEqual([hung.ok, hung.late], [false, true]);
});
